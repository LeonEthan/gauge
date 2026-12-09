import { describe, expect, it, vi } from 'vitest';
import { AdaptivePacer, type PacerStorage } from '../src/core/engine/adaptive-pacer';
import { TransportError } from '../src/core/transports/interface';
import type { PacerSnapshot } from '../src/core/types';

class MemoryPacerStorage implements PacerStorage {
  readonly data = new Map<string, PacerSnapshot>();
  async get(key: string) {
    return this.data.get(key) ?? null;
  }
  async set(key: string, value: PacerSnapshot) {
    this.data.set(key, value);
  }
}

describe('AdaptivePacer (TCP-like Congestion Control)', () => {
  it('ramps up during slow start, slows to AIMD above ssthresh, and halves cwnd on HTTP 429', async () => {
    const storage = new MemoryPacerStorage();
    const sleeps: number[] = [];
    const pacer = new AdaptivePacer({
      serviceSignature: 'openai:https://api.example.com/v1:gpt-4o-mini',
      initialCwnd: 2,
      initialSsthresh: 4,
      maxCwnd: 6,
      baseBackoffMs: 500,
      storage,
      randomFn: () => 0.5, // Deterministic jitter = 1.0
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    // Slow start: 2 -> 3 -> 4
    expect(pacer.getConcurrencyLimit()).toBe(2);
    pacer.onSuccess();
    expect(pacer.getConcurrencyLimit()).toBe(3);
    pacer.onSuccess();
    expect(pacer.getConcurrencyLimit()).toBe(4);

    // Congestion avoidance (AIMD): requires 4 consecutive successes to go 4 -> 5
    pacer.onSuccess();
    pacer.onSuccess();
    pacer.onSuccess();
    expect(pacer.getConcurrencyLimit()).toBe(4);
    pacer.onSuccess();
    expect(pacer.getConcurrencyLimit()).toBe(5);

    // Simulate HTTP 429 inside schedule() with retry recovery
    let attempts = 0;
    const result = await pacer.schedule(async () => {
      attempts++;
      if (attempts === 1) {
        throw new TransportError('Rate limited', 'RATE_LIMIT', {
          statusCode: 429,
          retryAfterMs: 1200,
        });
      }
      return 'translated-ok';
    });

    expect(result).toBe('translated-ok');
    expect(attempts).toBe(2);
    expect(sleeps.some((ms) => ms >= 1200)).toBe(true);

    // Ceiling was recorded as 5, halved to 2, then +1 on recovery success -> 2 (since ssthresh=2)
    const snap = pacer.getSnapshot();
    expect(snap.lastCeiling).toBe(5);
    expect(snap.ssthresh).toBe(2);
    expect(snap.cwnd).toBe(2);

    // Persisted under serviceSignature and restored by a fresh pacer instance
    const pacer2 = new AdaptivePacer({
      serviceSignature: 'openai:https://api.example.com/v1:gpt-4o-mini',
      storage,
    });
    await pacer2.load();
    expect(pacer2.getSnapshot().lastCeiling).toBe(5);
    expect(pacer2.getSnapshot().ssthresh).toBe(2);
  });

  it('reduces concurrency on TIMEOUT congestion events as well', async () => {
    const storage = new MemoryPacerStorage();
    const pacer = new AdaptivePacer({
      serviceSignature: 'native:claude:default',
      initialCwnd: 4,
      initialSsthresh: 6,
      storage,
      sleepFn: vi.fn(async () => {}),
    });

    let calls = 0;
    const out = await pacer.schedule(async () => {
      calls++;
      if (calls === 1) throw new TransportError('Timed out', 'TIMEOUT');
      return 'done';
    });

    expect(out).toBe('done');
    expect(pacer.getSnapshot().lastCeiling).toBe(4);
    expect(pacer.getSnapshot().ssthresh).toBe(2);
  });

  it('shares a single load promise so concurrent cold-start tasks never exceed persisted cwnd limit', async () => {
    let resolveLoad!: (snap: PacerSnapshot) => void;
    const delayedStorage: PacerStorage = {
      get: () =>
        new Promise<PacerSnapshot | null>((resolve) => {
          resolveLoad = resolve;
        }),
      set: async () => {},
    };

    const pacer = new AdaptivePacer({
      serviceSignature: 'openai:slow-persisted',
      initialCwnd: 4,
      storage: delayedStorage,
      sleepFn: async () => {},
    });

    let active = 0;
    let peakDuringInitialWave = 0;
    let firstCompleted = false;
    const runTask = () =>
      pacer.schedule(async () => {
        active++;
        if (!firstCompleted) {
          peakDuringInitialWave = Math.max(peakDuringInitialWave, active);
        }
        await new Promise((r) => setTimeout(r, 20));
        active--;
        firstCompleted = true;
        return true;
      });

    // Fire 3 concurrent tasks before storage.get resolves
    const tasks = Promise.all([runTask(), runTask(), runTask()]);
    resolveLoad({
      cwnd: 1,
      ssthresh: 1,
      lastCeiling: 2,
      successStreak: 0,
      updatedAt: Date.now(),
    });

    await tasks;
    expect(peakDuringInitialWave).toBe(1);
  });
});
