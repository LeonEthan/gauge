import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { computeCacheKey, TranslationCache } from '../src/core/cache/idb-cache';

describe('Content-Addressed IndexedDB TranslationCache', () => {
  it('computes deterministic SHA-256 keys normalized for whitespace and isolated by targetLang/service/promptVersion', async () => {
    const k1 = await computeCacheKey({
      sourceText: '  Hello   world  ',
      targetLang: 'zh-CN',
      serviceSignature: 'openai:https://api.openai.com/v1:gpt-4o-mini',
      promptVersion: 'v1',
    });
    const k2 = await computeCacheKey({
      sourceText: 'Hello world',
      targetLang: 'zh-cn',
      serviceSignature: 'openai:https://api.openai.com/v1:gpt-4o-mini',
      promptVersion: 'v1',
    });
    const kDiffPrompt = await computeCacheKey({
      sourceText: 'Hello world',
      targetLang: 'zh-CN',
      serviceSignature: 'openai:https://api.openai.com/v1:gpt-4o-mini',
      promptVersion: 'v1:literary',
    });
    const kDiffService = await computeCacheKey({
      sourceText: 'Hello world',
      sourceLang: 'auto',
      targetLang: 'zh-CN',
      serviceSignature: 'builtin:chrome-translator-v1',
      promptVersion: 'v1',
    });
    const kDiffSourceLang = await computeCacheKey({
      sourceText: 'Hello world',
      sourceLang: 'fr',
      targetLang: 'zh-CN',
      serviceSignature: 'openai:https://api.openai.com/v1:gpt-4o-mini',
      promptVersion: 'v1',
    });

    expect(k1).toHaveLength(64);
    expect(k1).toBe(k2);
    expect(k1).not.toBe(kDiffPrompt);
    expect(k1).not.toBe(kDiffService);
    expect(k1).not.toBe(kDiffSourceLang);
  });

  it('stores, retrieves, expires, reports stats, and clears entries', async () => {
    const cache = new TranslationCache({
      dbName: `gauge_test_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      ttlMs: 1000,
    });

    const baseInput = {
      sourceText: 'Clean-room design',
      targetLang: 'zh-CN',
      serviceSignature: 'test:svc',
      promptVersion: 'v1',
    };

    const t0 = 1_700_000_000_000;
    await cache.set(baseInput, '净室设计', t0);
    expect(await cache.get(baseInput, t0 + 500)).toBe('净室设计');

    const stats = await cache.getStats();
    expect(stats.entryCount).toBe(1);
    expect(stats.totalBytes).toBeGreaterThan(0);

    // Past TTL returns null and pruneExpired removes it
    expect(await cache.get(baseInput, t0 + 2000)).toBeNull();
    await cache.set({ ...baseInput, sourceText: 'Another line' }, '另一行', t0, 500);
    const pruned = await cache.pruneExpired(t0 + 2000);
    expect(pruned).toBeGreaterThanOrEqual(1);

    await cache.set(baseInput, '净室设计', t0 + 3000, 10_000);
    await cache.clear();
    expect((await cache.getStats()).entryCount).toBe(0);
    cache.close();
  });
});
