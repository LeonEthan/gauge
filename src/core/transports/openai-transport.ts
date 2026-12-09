import type {
  BatchTranslateRequest,
  BatchTranslateResponse,
  ConnectionTestResult,
  OpenAICompatConfig,
  TransportId,
  TransportStatus,
} from '../types';
import {
  parseRetryAfterHeader,
  TransportError,
  type TranslationTransport,
} from './interface';
import {
  buildSystemPrompt,
  formatSegmentsPayload,
  parseSegmentsResponse,
} from './prompt';

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}>;

const SAMPLE_TEST_SENTENCE = 'Good typography makes complex reading effortless.';

export class OpenAICompatibleTransport implements TranslationTransport {
  readonly id: TransportId;
  protected readonly config: OpenAICompatConfig;
  protected readonly fetchImpl: FetchLike;
  protected readonly timeoutMs: number;

  constructor(
    config: OpenAICompatConfig,
    options?: {
      id?: TransportId;
      fetchImpl?: FetchLike;
      timeoutMs?: number;
    }
  ) {
    this.id = options?.id ?? 'openai';
    this.config = config;
    this.fetchImpl =
      options?.fetchImpl ??
      ((url, init) => globalThis.fetch(url, init));
    this.timeoutMs = options?.timeoutMs ?? 45000;
  }

  getServiceSignature(): string {
    const cleanBase = this.config.baseUrl.replace(/\/+$/, '').toLowerCase();
    return `${this.id}:${cleanBase}:${this.config.model}`;
  }

  protected isLocalEndpoint(): boolean {
    try {
      const host = new URL(this.config.baseUrl).hostname;
      return host === 'localhost' || host === '127.0.0.1' || host === '::1';
    } catch {
      return false;
    }
  }

  async checkStatus(): Promise<TransportStatus> {
    const local = this.isLocalEndpoint();
    const hasKey = this.config.apiKey.trim().length > 0;
    const hasModel = this.config.model.trim().length > 0;
    const ready = hasModel && (local || hasKey);
    return {
      id: this.id,
      ready,
      label: local ? `Local · ${this.config.model}` : this.config.model || 'OpenAI-Compat',
      detail: ready
        ? `${this.config.baseUrl}`
        : !hasKey
          ? 'API key required for remote endpoint'
          : 'Model name required',
      supportedInRuntime: true,
    };
  }

  protected buildEndpointUrl(): string {
    const trimmed = this.config.baseUrl.replace(/\/+$/, '');
    if (trimmed.endsWith('/chat/completions')) {
      return trimmed;
    }
    return `${trimmed}/chat/completions`;
  }

  async translateBatch(
    req: BatchTranslateRequest,
    signal?: AbortSignal
  ): Promise<BatchTranslateResponse> {
    if (req.segments.length === 0) {
      return { translations: [] };
    }

    const endpoint = this.buildEndpointUrl();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.config.headers,
    };
    if (this.config.apiKey.trim()) {
      headers['Authorization'] = `Bearer ${this.config.apiKey.trim()}`;
    }

    const systemPrompt = buildSystemPrompt(
      req.sourceLang,
      req.targetLang,
      req.customStylePrompt
    );
    const userPayload = formatSegmentsPayload(req.segments);

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), this.timeoutMs);

    const onExternalAbort = () => timeoutController.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw new TransportError('Translation aborted', 'ABORTED');
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.config.model,
          temperature: this.config.temperature,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPayload },
          ],
        }),
        signal: timeoutController.signal,
      });

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        const retryAfterMs = parseRetryAfterHeader(response.headers.get('retry-after'));
        if (response.status === 429) {
          throw new TransportError(
            `Rate limited (HTTP 429): ${bodyText.slice(0, 180)}`,
            'RATE_LIMIT',
            { statusCode: 429, retryAfterMs }
          );
        }
        if (response.status === 401 || response.status === 403) {
          throw new TransportError(
            `Authentication failed (HTTP ${response.status}). Check your API key.`,
            'AUTH',
            { statusCode: response.status }
          );
        }
        if (response.status === 408 || response.status === 504) {
          throw new TransportError(
            `Upstream timeout (HTTP ${response.status})`,
            'TIMEOUT',
            { statusCode: response.status }
          );
        }
        throw new TransportError(
          `Request failed (HTTP ${response.status}): ${bodyText.slice(0, 200)}`,
          'NETWORK',
          { statusCode: response.status }
        );
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.trim().length === 0) {
        throw new TransportError('Model returned an empty response', 'UNKNOWN');
      }

      const translations = parseSegmentsResponse(content, req.segments.length);
      return {
        translations,
        usage: data.usage
          ? {
              inputTokens: data.usage.prompt_tokens,
              outputTokens: data.usage.completion_tokens,
            }
          : undefined,
      };
    } catch (err) {
      if (err instanceof TransportError) throw err;
      if (signal?.aborted) {
        throw new TransportError('Translation aborted', 'ABORTED', { cause: err });
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new TransportError(
          `Request timed out after ${Math.round(this.timeoutMs / 1000)}s`,
          'TIMEOUT',
          { cause: err }
        );
      }
      throw new TransportError(
        err instanceof Error ? err.message : String(err),
        'NETWORK',
        { cause: err }
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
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
