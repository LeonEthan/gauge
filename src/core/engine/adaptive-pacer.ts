import type { PacerSnapshot } from '../types';
import { isRateLimitOrTimeout } from '../transports/interface';

const PACER_STORAGE_PREFIX = 'gauge:pacer:v1:';

export interface PacerStorage {
  get(key: string): Promise<PacerSnapshot | null>;
  set(key: string, value: PacerSnapshot): Promise<void>;
}

export class DefaultPacerStorage implements PacerStorage {
  async get(key: string): Promise<PacerSnapshot | null> {
    const fullKey = PACER_STORAGE_PREFIX + key;
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const res = await chrome.storage.local.get(fullKey);
        return (res[fullKey] as PacerSnapshot | undefined) ?? null;
      }
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(fullKey);
        return raw ? (JSON.parse(raw) as PacerSnapshot) : null;
      }
    } catch {
      // Ignore
    }
    return null;
  }

  async set(key: string, value: PacerSnapshot): Promise<void> {
    const fullKey = PACER_STORAGE_PREFIX + key;
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ [fullKey]: value });
      } else if (typeof localStorage !== 'undefined') {
        localStorage.setItem(fullKey, JSON.stringify(value));
      }
    } catch {
      // Ignore
    }
  }
}

export interface AdaptivePacerOptions {
  serviceSignature: string;
  initialCwnd?: number;
  initialSsthresh?: number;
  minCwnd?: number;
  maxCwnd?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  storage?: PacerStorage;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  randomFn?: () => number;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * TCP-inspired adaptive concurrency & rate controller:
 * - Slow start: doubles/ramps cwnd quickly up to ssthresh
 * - Congestion avoidance: linear +1 per full window of successes up to maxCwnd
 * - Multiplicative decrease: on HTTP 429 or timeout, records ceiling, halves cwnd & ssthresh,
 *   and applies jittered exponential backoff (respecting Retry-After)
 * - Persists learned state keyed by serviceSignature
 */
export class AdaptivePacer {
  private readonly serviceSignature: string;
  private readonly minCwnd: number;
  private readonly maxCwnd: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly storage: PacerStorage;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly randomFn: () => number;

  private cwnd: number;
  private ssthresh: number;
  private lastCeiling: number | null = null;
  private successStreak = 0;
  private congestionStreak = 0;
  private inFlight = 0;
  private cooldownUntil = 0;
  private waiters: Array<() => void> = [];
  private loadPromise: Promise<void> | null = null;

  constructor(options: AdaptivePacerOptions) {
    this.serviceSignature = options.serviceSignature;
    this.minCwnd = options.minCwnd ?? 1;
    this.maxCwnd = options.maxCwnd ?? 8;
    this.cwnd = Math.max(this.minCwnd, Math.min(this.maxCwnd, options.initialCwnd ?? 2));
    this.ssthresh = Math.max(this.minCwnd, Math.min(this.maxCwnd, options.initialSsthresh ?? 6));
    this.baseBackoffMs = options.baseBackoffMs ?? 800;
    this.maxBackoffMs = options.maxBackoffMs ?? 15000;
    this.storage = options.storage ?? new DefaultPacerStorage();
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.randomFn = options.randomFn ?? Math.random;
  }

  async load(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const snap = await this.storage.get(this.serviceSignature);
        if (!snap) return;
        // Expire stale ceiling after 24h
        const stale = Date.now() - snap.updatedAt > 24 * 3600_000;
        if (stale) return;
        this.cwnd = Math.max(this.minCwnd, Math.min(this.maxCwnd, snap.cwnd));
        this.ssthresh = Math.max(this.minCwnd, Math.min(this.maxCwnd, snap.ssthresh));
        this.lastCeiling = snap.lastCeiling;
        this.successStreak = snap.successStreak;
      })();
    }
    return this.loadPromise;
  }

  private persist(): void {
    void this.storage.set(this.serviceSignature, this.getSnapshot());
  }

  getSnapshot(): PacerSnapshot {
    return {
      cwnd: this.cwnd,
      ssthresh: this.ssthresh,
      lastCeiling: this.lastCeiling,
      successStreak: this.successStreak,
      updatedAt: Date.now(),
    };
  }

  getConcurrencyLimit(): number {
    return Math.max(this.minCwnd, Math.floor(this.cwnd));
  }

  onSuccess(): void {
    this.congestionStreak = 0;
    this.successStreak++;

    if (this.cwnd < this.ssthresh) {
      // Slow start phase: grow rapidly by 1 per successful batch up to ssthresh
      this.cwnd = Math.min(this.ssthresh, this.cwnd + 1);
      this.successStreak = 0;
    } else if (this.cwnd < this.maxCwnd) {
      // Congestion avoidance (AIMD): +1 after completing cwnd consecutive successes
      if (this.successStreak >= Math.floor(this.cwnd)) {
        this.cwnd = Math.min(this.maxCwnd, this.cwnd + 1);
        this.successStreak = 0;
      }
    }

    this.persist();
    this.drainWaiters();
  }

  onCongestion(retryAfterMs?: number): number {
    this.congestionStreak++;
    this.successStreak = 0;
    this.lastCeiling = this.cwnd;
    this.ssthresh = Math.max(this.minCwnd, Math.floor(this.cwnd / 2));
    this.cwnd = Math.max(this.minCwnd, Math.floor(this.cwnd / 2));

    const expDelay = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * Math.pow(2, this.congestionStreak - 1)
    );
    const jitter = 0.75 + this.randomFn() * 0.5;
    const delayMs = Math.max(retryAfterMs ?? 0, Math.round(expDelay * jitter));
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + delayMs);

    this.persist();
    return delayMs;
  }

  private drainWaiters(): void {
    while (this.inFlight < this.getConcurrencyLimit() && this.waiters.length > 0) {
      const next = this.waiters.shift();
      next?.();
    }
  }

  private async acquire(signal?: AbortSignal): Promise<void> {
    await this.load();

    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const waitCooldown = this.cooldownUntil - Date.now();
      if (waitCooldown > 0) {
        await this.sleepFn(waitCooldown, signal);
        continue;
      }
      if (this.inFlight < this.getConcurrencyLimit()) {
        this.inFlight++;
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const onWake = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          const idx = this.waiters.indexOf(onWake);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        this.waiters.push(onWake);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }

  private release(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.drainWaiters();
  }

  /**
   * Executes an async operation under adaptive concurrency + congestion backoff.
   * Retries up to `maxRetries` times on HTTP 429 / timeout errors.
   */
  async schedule<T>(
    task: () => Promise<T>,
    options?: { signal?: AbortSignal; maxRetries?: number }
  ): Promise<T> {
    const maxRetries = options?.maxRetries ?? 3;
    let attempt = 0;

    while (true) {
      await this.acquire(options?.signal);
      let released = false;
      const releaseOnce = () => {
        if (!released) {
          released = true;
          this.release();
        }
      };

      try {
        const result = await task();
        this.onSuccess();
        releaseOnce();
        return result;
      } catch (err) {
        const { isCongestion, retryAfterMs } = isRateLimitOrTimeout(err);
        if (isCongestion) {
          const delayMs = this.onCongestion(retryAfterMs);
          if (attempt < maxRetries) {
            attempt++;
            releaseOnce();
            await this.sleepFn(delayMs, options?.signal);
            continue;
          }
        }
        releaseOnce();
        throw err;
      }
    }
  }
}
