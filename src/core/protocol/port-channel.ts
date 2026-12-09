import { SegmentMismatchError, TransportError } from '../transports/interface';
import {
  TRANSLATE_PORT_NAME,
  type PortFromBackgroundMessage,
  type PortToBackgroundMessage,
} from './messages';

export interface PortTranslateResult {
  translations: string[];
  cacheHits: number;
}

interface PendingRequest {
  resolve: (result: PortTranslateResult) => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

/**
 * Long-lived MV3 Port client with periodic keepalive pings while requests are
 * in flight so Chromium/Firefox do not suspend the Service Worker mid-translation.
 */
export class BackgroundPortClient {
  private port: chrome.runtime.Port | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private seq = 0;

  private ensurePort(): chrome.runtime.Port {
    if (this.port) return this.port;

    const port = chrome.runtime.connect({ name: TRANSLATE_PORT_NAME });
    this.port = port;

    port.onMessage.addListener((msg: PortFromBackgroundMessage) => {
      if (msg.type === 'pong') return;
      if (msg.type === 'translate-result') {
        const entry = this.pending.get(msg.requestId);
        if (!entry) return;
        this.pending.delete(msg.requestId);
        if (entry.signal && entry.onAbort) {
          entry.signal.removeEventListener('abort', entry.onAbort);
        }
        this.maybeStopHeartbeat();

        if (msg.ok) {
          entry.resolve({
            translations: msg.translations,
            cacheHits: msg.cacheHits ?? 0,
          });
        } else {
          const code = (msg.code as TransportError['code']) ?? 'UNKNOWN';
          if (code === 'SEGMENT_MISMATCH') {
            entry.reject(new SegmentMismatchError(0, 0));
          } else {
            entry.reject(
              new TransportError(msg.error, code, {
                retryAfterMs: msg.retryAfterMs,
              })
            );
          }
        }
      }
    });

    port.onDisconnect.addListener(() => {
      this.port = null;
      this.stopHeartbeat();
      for (const [id, entry] of this.pending.entries()) {
        this.pending.delete(id);
        if (entry.signal && entry.onAbort) {
          entry.signal.removeEventListener('abort', entry.onAbort);
        }
        entry.reject(
          new TransportError('Background translation channel disconnected', 'NETWORK')
        );
      }
    });

    return port;
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.port && this.pending.size > 0) {
        try {
          const ping: PortToBackgroundMessage = { type: 'ping' };
          this.port.postMessage(ping);
        } catch {
          // Port closed
        }
      }
    }, 15_000);
  }

  private maybeStopHeartbeat(): void {
    if (this.pending.size === 0) {
      this.stopHeartbeat();
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  translateBatch(
    segments: string[],
    sourceLang: string,
    targetLang: string,
    customStylePrompt: string,
    signal?: AbortSignal
  ): Promise<PortTranslateResult> {
    if (signal?.aborted) {
      return Promise.reject(new TransportError('Translation aborted', 'ABORTED'));
    }

    const port = this.ensurePort();
    const requestId = `tr_${Date.now()}_${++this.seq}`;

    return new Promise<PortTranslateResult>((resolve, reject) => {
      const onAbort = () => {
        if (!this.pending.has(requestId)) return;
        this.pending.delete(requestId);
        this.maybeStopHeartbeat();
        try {
          const cancelMsg: PortToBackgroundMessage = { type: 'cancel', requestId };
          this.port?.postMessage(cancelMsg);
        } catch {
          // Ignore
        }
        reject(new TransportError('Translation aborted', 'ABORTED'));
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      this.pending.set(requestId, { resolve, reject, signal, onAbort });
      this.startHeartbeat();

      const msg: PortToBackgroundMessage = {
        type: 'translate-batch',
        requestId,
        segments,
        sourceLang,
        targetLang,
        customStylePrompt,
      };
      port.postMessage(msg);
    });
  }

  disconnect(): void {
    this.stopHeartbeat();
    if (this.port) {
      try {
        this.port.disconnect();
      } catch {
        // Ignore
      }
      this.port = null;
    }
  }
}
