import type {
  BatchTranslateRequest,
  BatchTranslateResponse,
  ConnectionTestResult,
  NativeCliConfig,
  TransportStatus,
} from '../types';
import { TransportError, type TranslationTransport } from './interface';

export const NATIVE_HOST_NAME = 'dev.inkline.agent';

export interface NativeHostRequest {
  id: string;
  type: 'ping' | 'translate';
  preset?: NativeCliConfig['preset'];
  customBinaryPath?: string;
  customArgs?: string[];
  model?: string;
  timeoutMs?: number;
  segments?: string[];
  sourceLang?: string;
  targetLang?: string;
  customStylePrompt?: string;
}

export interface NativeHostResponse {
  id: string;
  ok: boolean;
  version?: string;
  availableClis?: Record<string, boolean>;
  translations?: string[];
  error?: string;
  code?: 'TIMEOUT' | 'AUTH' | 'UNAVAILABLE' | 'SEGMENT_MISMATCH' | 'UNKNOWN';
}

export interface NativePortLike {
  postMessage(msg: NativeHostRequest): void;
  disconnect(): void;
  onMessage: {
    addListener(cb: (msg: NativeHostResponse) => void): void;
    removeListener(cb: (msg: NativeHostResponse) => void): void;
  };
  onDisconnect: {
    addListener(cb: () => void): void;
    removeListener(cb: () => void): void;
  };
}

export function isNativeMessagingSupported(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.runtime?.connectNative === 'function'
  );
}

const SAMPLE_TEST_SENTENCE = 'Good typography makes complex reading effortless.';

export class NativeBridgeTransport implements TranslationTransport {
  readonly id = 'native' as const;
  private readonly config: NativeCliConfig;
  private readonly connectNativeFn: (hostName: string) => NativePortLike;

  constructor(
    config: NativeCliConfig,
    connectNativeFn?: (hostName: string) => NativePortLike
  ) {
    this.config = config;
    this.connectNativeFn =
      connectNativeFn ??
      ((name) => chrome.runtime.connectNative(name) as unknown as NativePortLike);
  }

  getServiceSignature(): string {
    const bin =
      this.config.preset === 'custom'
        ? this.config.customBinaryPath || 'custom'
        : this.config.preset;
    return `native:${bin}:${this.config.model || 'default'}`;
  }

  private sendRequest(
    payload: Omit<NativeHostRequest, 'id'>,
    signal?: AbortSignal
  ): Promise<NativeHostResponse> {
    if (!this.connectNativeFn && !isNativeMessagingSupported()) {
      return Promise.reject(
        new TransportError(
          'Native Messaging is unavailable in this browser runtime.',
          'UNAVAILABLE'
        )
      );
    }

    const id = `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const timeoutMs = payload.timeoutMs ?? this.config.timeoutMs ?? 60000;

    return new Promise<NativeHostResponse>((resolve, reject) => {
      let port: NativePortLike;
      try {
        port = this.connectNativeFn(NATIVE_HOST_NAME);
      } catch (err) {
        reject(
          new TransportError(
            `Failed to connect to local agent bridge (${NATIVE_HOST_NAME}). Run the installer script first.`,
            'UNAVAILABLE',
            { cause: err }
          )
        );
        return;
      }

      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        try {
          port.onMessage.removeListener(onMessage);
          port.onDisconnect.removeListener(onDisconnect);
          port.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      };

      const finishResolve = (res: NativeHostResponse) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      };

      const finishReject = (err: TransportError) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onMessage = (msg: NativeHostResponse) => {
        if (msg && msg.id === id) {
          finishResolve(msg);
        }
      };

      const onDisconnect = () => {
        const lastErr =
          typeof chrome !== 'undefined' ? chrome.runtime?.lastError?.message : undefined;
        finishReject(
          new TransportError(
            lastErr
              ? `Local agent bridge disconnected: ${lastErr}`
              : 'Local agent bridge disconnected unexpectedly. Ensure the native host manifest is installed.',
            'UNAVAILABLE'
          )
        );
      };

      const onAbort = () => {
        finishReject(new TransportError('Local agent translation aborted', 'ABORTED'));
      };

      const timer = setTimeout(() => {
        finishReject(
          new TransportError(
            `Local CLI agent timed out after ${Math.round(timeoutMs / 1000)}s`,
            'TIMEOUT'
          )
        );
      }, timeoutMs);

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      port.onMessage.addListener(onMessage);
      port.onDisconnect.addListener(onDisconnect);
      port.postMessage({ id, ...payload });
    });
  }

  async ping(): Promise<NativeHostResponse> {
    return this.sendRequest({
      type: 'ping',
      preset: this.config.preset,
      customBinaryPath: this.config.customBinaryPath,
      timeoutMs: 8000,
    });
  }

  async checkStatus(): Promise<TransportStatus> {
    if (!isNativeMessagingSupported()) {
      return {
        id: 'native',
        ready: false,
        label: 'Local CLI Agent',
        detail: 'Available on desktop browsers only',
        supportedInRuntime: false,
      };
    }

    try {
      const pong = await this.ping();
      const cliReady =
        this.config.preset === 'custom'
          ? Boolean(this.config.customBinaryPath.trim())
          : Boolean(pong.availableClis?.[this.config.preset]);
      return {
        id: 'native',
        ready: Boolean(pong.ok && cliReady),
        label: `Local · ${this.config.preset}`,
        detail: pong.ok
          ? cliReady
            ? `Bridge v${pong.version ?? '1.0'} connected · ${this.config.preset} ready`
            : `Bridge connected, but '${this.config.preset}' CLI was not found on PATH`
          : pong.error || 'Bridge returned an error',
        supportedInRuntime: true,
      };
    } catch (err) {
      return {
        id: 'native',
        ready: false,
        label: `Local · ${this.config.preset}`,
        detail: err instanceof Error ? err.message : 'Local agent bridge not installed',
        supportedInRuntime: true,
      };
    }
  }

  async translateBatch(
    req: BatchTranslateRequest,
    signal?: AbortSignal
  ): Promise<BatchTranslateResponse> {
    if (req.segments.length === 0) {
      return { translations: [] };
    }

    const res = await this.sendRequest(
      {
        type: 'translate',
        preset: this.config.preset,
        customBinaryPath: this.config.customBinaryPath,
        customArgs: this.config.customArgs,
        model: this.config.model,
        timeoutMs: this.config.timeoutMs,
        segments: req.segments,
        sourceLang: req.sourceLang,
        targetLang: req.targetLang,
        customStylePrompt: req.customStylePrompt,
      },
      signal
    );

    if (!res.ok || !Array.isArray(res.translations)) {
      throw new TransportError(
        res.error || 'Local CLI agent translation failed',
        res.code ?? 'UNKNOWN'
      );
    }

    return {
      translations: res.translations,
    };
  }

  async testConnection(targetLang = 'zh-CN'): Promise<ConnectionTestResult> {
    const start = Date.now();
    try {
      const res = await this.translateBatch({
        segments: [SAMPLE_TEST_SENTENCE],
        sourceLang: 'en',
        targetLang,
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
        sampleOriginal: SAMPLE_TEST_SENTENCE,
        sampleTranslation: res.translations[0] ?? '',
        serviceSignature: this.getServiceSignature(),
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        sampleOriginal: SAMPLE_TEST_SENTENCE,
        error: err instanceof Error ? err.message : String(err),
        serviceSignature: this.getServiceSignature(),
      };
    }
  }
}
