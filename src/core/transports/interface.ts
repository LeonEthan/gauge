import type {
  BatchTranslateRequest,
  BatchTranslateResponse,
  ConnectionTestResult,
  TransportId,
  TransportStatus,
} from '../types';

export class TransportError extends Error {
  readonly code:
    | 'RATE_LIMIT'
    | 'TIMEOUT'
    | 'AUTH'
    | 'NETWORK'
    | 'UNAVAILABLE'
    | 'SEGMENT_MISMATCH'
    | 'ABORTED'
    | 'UNKNOWN';
  readonly statusCode?: number;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    code: TransportError['code'] = 'UNKNOWN',
    options?: { statusCode?: number; retryAfterMs?: number; cause?: unknown }
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = 'TransportError';
    this.code = code;
    this.statusCode = options?.statusCode;
    this.retryAfterMs = options?.retryAfterMs;
  }
}

export class SegmentMismatchError extends TransportError {
  readonly expected: number;
  readonly actual: number;

  constructor(expected: number, actual: number) {
    super(`Expected ${expected} translated segments, received ${actual}`, 'SEGMENT_MISMATCH');
    this.name = 'SegmentMismatchError';
    this.expected = expected;
    this.actual = actual;
  }
}

export function isRateLimitOrTimeout(err: unknown): {
  isCongestion: boolean;
  retryAfterMs?: number;
} {
  if (err instanceof TransportError) {
    if (err.code === 'RATE_LIMIT' || err.code === 'TIMEOUT') {
      return { isCongestion: true, retryAfterMs: err.retryAfterMs };
    }
  }
  if (err instanceof Error && err.name === 'TimeoutError') {
    return { isCongestion: true };
  }
  return { isCongestion: false };
}

export function parseRetryAfterHeader(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(value);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? delta : undefined;
  }
  return undefined;
}

export interface TranslationTransport {
  readonly id: TransportId;
  getServiceSignature(): string;
  checkStatus(sourceLang?: string, targetLang?: string): Promise<TransportStatus>;
  translateBatch(req: BatchTranslateRequest, signal?: AbortSignal): Promise<BatchTranslateResponse>;
  testConnection(targetLang?: string): Promise<ConnectionTestResult>;
}
