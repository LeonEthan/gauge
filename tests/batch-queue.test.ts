import { describe, expect, it, vi } from 'vitest';
import { BatchQueue } from '../src/core/engine/batch-queue';
import { SegmentMismatchError } from '../src/core/transports/interface';
import { formatSegmentsPayload, parseSegmentsResponse } from '../src/core/transports/prompt';

describe('BatchQueue Budgeting & Binary-Split Mismatch Recovery', () => {
  it('batches items within maxItems and maxChars budgets', async () => {
    const calls: string[][] = [];
    const queue = new BatchQueue({
      maxItems: 3,
      maxChars: 25,
      flushDelayMs: 5,
      translateSegments: async (segments) => {
        calls.push(segments);
        return segments.map((s) => `ZH:${s}`);
      },
    });

    const results = await Promise.all([
      queue.enqueue('aaaaaaaaaa'), // 10
      queue.enqueue('bbbbbbbbbb'), // 10 -> total 20
      queue.enqueue('cccccccccc'), // +10 > 25 -> next batch
      queue.enqueue('dd'),
    ]);

    expect(results).toEqual(['ZH:aaaaaaaaaa', 'ZH:bbbbbbbbbb', 'ZH:cccccccccc', 'ZH:dd']);
    expect(calls).toEqual([
      ['aaaaaaaaaa', 'bbbbbbbbbb'],
      ['cccccccccc', 'dd'],
    ]);
  });

  it('automatically binary-splits and retries recursively when upstream returns mismatched segment count', async () => {
    const callSizes: number[] = [];
    const translateSegments = vi.fn(async (segments: string[]) => {
      callSizes.push(segments.length);
      // Simulate flaky model that merges segments whenever batch size > 1
      if (segments.length > 1) {
        throw new SegmentMismatchError(segments.length, 1);
      }
      return segments.map((s) => `OK:${s}`);
    });

    const queue = new BatchQueue({
      maxItems: 4,
      maxChars: 1000,
      flushDelayMs: 5,
      translateSegments,
    });

    const results = await Promise.all([
      queue.enqueue('one'),
      queue.enqueue('two'),
      queue.enqueue('three'),
      queue.enqueue('four'),
    ]);

    expect(results).toEqual(['OK:one', 'OK:two', 'OK:three', 'OK:four']);
    // 4 -> split into (2, 2) -> each split into (1, 1)
    expect(callSizes[0]).toBe(4);
    expect(callSizes.filter((n) => n === 2)).toHaveLength(2);
    expect(callSizes.filter((n) => n === 1)).toHaveLength(4);
  });

  it('parses canonical numbered segments and throws SegmentMismatchError when count mismatches', () => {
    const payload = formatSegmentsPayload(['Alpha', 'Beta']);
    expect(payload).toContain('<<<SEG:0>>>');
    expect(payload).toContain('<<<END:1>>>');

    const parsed = parseSegmentsResponse(
      '<<<SEG:0>>>\n甲\n<<<END:0>>>\n\n<<<SEG:1>>>\n乙\n<<<END:1>>>',
      2
    );
    expect(parsed).toEqual(['甲', '乙']);

    expect(() => parseSegmentsResponse('<<<SEG:0>>>\n仅一条\n<<<END:0>>>', 2)).toThrow(
      SegmentMismatchError
    );
  });
});
