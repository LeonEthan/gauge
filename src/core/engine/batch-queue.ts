import { SegmentMismatchError, TransportError } from '../transports/interface';
import type { AdaptivePacer } from './adaptive-pacer';

export interface BatchQueueOptions {
  maxChars?: number;
  maxItems?: number;
  maxSingleItemChars?: number;
  flushDelayMs?: number;
  pacer?: AdaptivePacer;
  translateSegments: (segments: string[], signal?: AbortSignal) => Promise<string[]>;
}

/**
 * Splits an oversized plain-text segment (without paired inline tags) cleanly
 * on sentence or whitespace boundaries so no single batch item bypasses maxChars.
 */
export function splitOversizedText(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  // Do not split across paired <tN>...</tN> markup tags (would corrupt inline tag pairs)
  if (/<\/?t\d+>/.test(text)) {
    return [text];
  }

  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    if (text.length - cursor <= maxChars) {
      chunks.push(text.slice(cursor));
      break;
    }

    const windowEnd = cursor + maxChars;
    const slice = text.slice(cursor, windowEnd);

    // Avoid splitting inside an atomic <cN/> token
    const openAtomic = slice.lastIndexOf('<c');
    let splitAt = -1;
    if (openAtomic >= 0 && slice.indexOf('/>', openAtomic) === -1) {
      splitAt = cursor + openAtomic;
    }

    if (splitAt <= cursor) {
      // Prefer sentence boundary, then whitespace
      const sentenceEnd = Math.max(
        slice.lastIndexOf('. '),
        slice.lastIndexOf('! '),
        slice.lastIndexOf('? '),
        slice.lastIndexOf('。'),
        slice.lastIndexOf('\n')
      );
      if (sentenceEnd >= Math.floor(maxChars * 0.4)) {
        splitAt = cursor + sentenceEnd + 1;
      } else {
        const ws = slice.lastIndexOf(' ');
        splitAt = ws >= Math.floor(maxChars * 0.4) ? cursor + ws + 1 : windowEnd;
      }
    }

    if (splitAt <= cursor) splitAt = windowEnd;
    chunks.push(text.slice(cursor, splitAt));
    cursor = splitAt;
  }

  return chunks;
}

interface PendingItem {
  text: string;
  resolve: (translated: string) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
}

/**
 * Batches translation items under character & item count budgets.
 * When the upstream model returns a mismatched segment count (SegmentMismatchError
 * or wrong array length), automatically binary-splits the batch in half and retries
 * recursively down to individual items.
 */
export class BatchQueue {
  private readonly maxChars: number;
  private readonly maxItems: number;
  private readonly maxSingleItemChars: number;
  private readonly flushDelayMs: number;
  private readonly pacer?: AdaptivePacer;
  private readonly translateSegments: (segments: string[], signal?: AbortSignal) => Promise<string[]>;

  private queue: PendingItem[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private activeSignal?: AbortSignal;

  constructor(options: BatchQueueOptions) {
    this.maxChars = options.maxChars ?? 2400;
    this.maxItems = options.maxItems ?? 12;
    this.maxSingleItemChars = options.maxSingleItemChars ?? 120_000;
    this.flushDelayMs = options.flushDelayMs ?? 50;
    this.pacer = options.pacer;
    this.translateSegments = options.translateSegments;
  }

  enqueue(text: string, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }

    if (text.length > this.maxSingleItemChars) {
      return Promise.reject(
        new TransportError(
          `Segment exceeds maximum allowed length (${text.length} > ${this.maxSingleItemChars} chars)`,
          'UNKNOWN'
        )
      );
    }

    if (text.length > this.maxChars) {
      const parts = splitOversizedText(text, this.maxChars);
      if (parts.length > 1) {
        return Promise.all(parts.map((part) => this.enqueue(part, signal))).then((translated) =>
          translated.join(' ')
        );
      }
    }

    return new Promise<string>((resolve, reject) => {
      this.queue.push({ text, resolve, reject, signal });
      if (signal) this.activeSignal = signal;

      const totalChars = this.queue.reduce((sum, item) => sum + item.text.length, 0);
      if (this.queue.length >= this.maxItems || totalChars >= this.maxChars) {
        this.flushFullBatches();
      }
      if (this.queue.length > 0 && !this.flushTimer) {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null;
          this.flushNow();
        }, this.flushDelayMs);
      }
    });
  }

  private popBatch(): PendingItem[] {
    const batch: PendingItem[] = [];
    let chars = 0;

    while (this.queue.length > 0) {
      const next = this.queue[0]!;
      if (next.signal?.aborted) {
        this.queue.shift();
        next.reject(new DOMException('Aborted', 'AbortError'));
        continue;
      }
      if (
        batch.length > 0 &&
        (batch.length >= this.maxItems || chars + next.text.length > this.maxChars)
      ) {
        break;
      }
      this.queue.shift();
      batch.push(next);
      chars += next.text.length;
    }

    return batch;
  }

  private flushFullBatches(): void {
    while (this.queue.length > 0) {
      const totalChars = this.queue.reduce((sum, item) => sum + item.text.length, 0);
      if (this.queue.length < this.maxItems && totalChars < this.maxChars) {
        break;
      }
      const batch = this.popBatch();
      if (batch.length > 0) {
        void this.dispatchBatch(batch);
      }
    }
  }

  flushNow(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    while (this.queue.length > 0) {
      const batch = this.popBatch();
      if (batch.length > 0) {
        void this.dispatchBatch(batch);
      }
    }
  }

  clear(reason: Error = new DOMException('Aborted', 'AbortError')): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const dropped = this.queue.splice(0, this.queue.length);
    for (const item of dropped) {
      item.reject(reason);
    }
  }

  private async runWithPacer(segments: string[], signal?: AbortSignal): Promise<string[]> {
    const exec = async () => {
      const result = await this.translateSegments(segments, signal);
      if (result.length !== segments.length) {
        throw new SegmentMismatchError(segments.length, result.length);
      }
      return result;
    };

    if (this.pacer) {
      return this.pacer.schedule(exec, { signal });
    }
    return exec();
  }

  private async dispatchBatch(batch: PendingItem[]): Promise<void> {
    const active = batch.filter((item) => {
      if (item.signal?.aborted) {
        item.reject(new DOMException('Aborted', 'AbortError'));
        return false;
      }
      return true;
    });
    if (active.length === 0) return;

    const batchSignal = active[0]?.signal ?? this.activeSignal;
    const segments = active.map((item) => item.text);

    try {
      const translations = await this.runWithPacer(segments, batchSignal);
      for (let i = 0; i < active.length; i++) {
        active[i]!.resolve(translations[i]!);
      }
    } catch (err) {
      const isSegmentMismatch =
        err instanceof SegmentMismatchError ||
        (err instanceof TransportError && err.code === 'SEGMENT_MISMATCH');
      // Automatic binary-split retry on segment count mismatch (including serialized Port errors)
      if (isSegmentMismatch && active.length > 1) {
        const mid = Math.ceil(active.length / 2);
        const left = active.slice(0, mid);
        const right = active.slice(mid);
        await Promise.all([this.dispatchBatch(left), this.dispatchBatch(right)]);
        return;
      }

      for (const item of active) {
        item.reject(err);
      }
    }
  }
}
