import type { CacheStats } from '../types';

const DB_NAME = 'gauge_translation_cache';
const DB_VERSION = 1;
const STORE_NAME = 'entries';
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_ENTRIES = 10000;

export interface CacheKeyInput {
  sourceText: string;
  sourceLang?: string;
  targetLang: string;
  serviceSignature: string;
  promptVersion: string;
}

export interface TranslationCacheStore {
  get(input: CacheKeyInput, now?: number): Promise<string | null>;
  set(input: CacheKeyInput, translation: string, now?: number, ttlOverrideMs?: number): Promise<void>;
  pruneExpired?(now?: number): Promise<number>;
}

interface StoredCacheRecord {
  key: string;
  translation: string;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt: number;
  byteSize: number;
}

export function normalizeForCacheKey(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export async function computeCacheKey(input: CacheKeyInput): Promise<string> {
  const canonical = [
    normalizeForCacheKey(input.sourceText),
    (input.sourceLang ?? 'auto').trim().toLowerCase(),
    input.targetLang.trim().toLowerCase(),
    input.serviceSignature.trim(),
    input.promptVersion.trim(),
  ].join('\0');

  const bytes = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export class TranslationCache implements TranslationCacheStore {
  private readonly dbName: string;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(options?: { dbName?: string; ttlMs?: number; maxEntries?: number }) {
    this.dbName = options?.dbName ?? DB_NAME;
    this.ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = options?.maxEntries ?? MAX_ENTRIES;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB unavailable'));
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('expiresAt', 'expiresAt', { unique: false });
          store.createIndex('lastAccessedAt', 'lastAccessedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('Failed to open IndexedDB'));
      };
    });
    return this.dbPromise;
  }

  async get(input: CacheKeyInput, now = Date.now()): Promise<string | null> {
    try {
      const key = await computeCacheKey(input);
      const db = await this.openDb();
      const record = await new Promise<StoredCacheRecord | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result as StoredCacheRecord | undefined);
        req.onerror = () => reject(req.error);
      });

      if (!record) return null;
      if (record.expiresAt <= now) {
        // Expired: delete asynchronously
        void this.deleteByKey(key);
        return null;
      }

      // Touch lastAccessedAt asynchronously if stale (>1h)
      if (now - record.lastAccessedAt > 3600_000) {
        void this.touchRecord(record, now);
      }

      return record.translation;
    } catch {
      return null;
    }
  }

  async set(
    input: CacheKeyInput,
    translation: string,
    now = Date.now(),
    ttlOverrideMs?: number
  ): Promise<void> {
    try {
      const key = await computeCacheKey(input);
      const db = await this.openDb();
      const ttl = ttlOverrideMs ?? this.ttlMs;
      const byteSize = new TextEncoder().encode(key + translation).byteLength;
      const record: StoredCacheRecord = {
        key,
        translation,
        createdAt: now,
        lastAccessedAt: now,
        expiresAt: now + ttl,
        byteSize,
      };

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Cache failures must never break translation
    }
  }

  private async touchRecord(record: StoredCacheRecord, now: number): Promise<void> {
    try {
      const db = await this.openDb();
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ ...record, lastAccessedAt: now });
    } catch {
      // Ignore
    }
  }

  private async deleteByKey(key: string): Promise<void> {
    try {
      const db = await this.openDb();
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
    } catch {
      // Ignore
    }
  }

  async pruneExpired(now = Date.now()): Promise<number> {
    try {
      const db = await this.openDb();
      let deleted = 0;

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const index = store.index('expiresAt');
        const range = IDBKeyRange.upperBound(now);
        const req = index.openCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            cursor.delete();
            deleted++;
            cursor.continue();
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });

      // Enforce LRU entry cap if exceeded
      const stats = await this.getStats();
      if (stats.entryCount > this.maxEntries) {
        const overflow = stats.entryCount - this.maxEntries;
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          const index = store.index('lastAccessedAt');
          let removed = 0;
          const req = index.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor && removed < overflow) {
              cursor.delete();
              removed++;
              deleted++;
              cursor.continue();
            }
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }

      return deleted;
    } catch {
      return 0;
    }
  }

  async getStats(): Promise<CacheStats> {
    try {
      const db = await this.openDb();
      return await new Promise<CacheStats>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        let entryCount = 0;
        let totalBytes = 0;
        let oldestEntryAt: number | null = null;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const rec = cursor.value as StoredCacheRecord;
            entryCount++;
            totalBytes += rec.byteSize || 0;
            if (oldestEntryAt === null || rec.createdAt < oldestEntryAt) {
              oldestEntryAt = rec.createdAt;
            }
            cursor.continue();
          } else {
            resolve({ entryCount, totalBytes, oldestEntryAt });
          }
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      return { entryCount: 0, totalBytes: 0, oldestEntryAt: null };
    }
  }

  async clear(): Promise<void> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore
    }
  }

  close(): void {
    if (this.dbPromise) {
      void this.dbPromise.then((db) => db.close()).catch(() => {});
      this.dbPromise = null;
    }
  }
}
