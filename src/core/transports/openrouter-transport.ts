import type { OAuthConfig, TransportStatus } from '../types';
import { isWebAuthFlowSupported } from './oauth-pkce';
import { OpenAICompatibleTransport, type FetchLike } from './openai-transport';

const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';

export class OpenRouterOAuthTransport extends OpenAICompatibleTransport {
  private readonly oauthConfig: OAuthConfig;

  constructor(oauthConfig: OAuthConfig, options?: { fetchImpl?: FetchLike; timeoutMs?: number }) {
    super(
      {
        baseUrl: OPENROUTER_API_BASE,
        apiKey: oauthConfig.apiKey,
        model: oauthConfig.model,
        headers: {
          'HTTP-Referer': 'https://inkline.open-translator.dev',
          'X-Title': 'Inkline Bilingual Translator',
        },
        temperature: 0.2,
      },
      {
        id: 'oauth',
        fetchImpl: options?.fetchImpl,
        timeoutMs: options?.timeoutMs,
      }
    );
    this.oauthConfig = oauthConfig;
  }

  override getServiceSignature(): string {
    return `oauth:openrouter:${this.oauthConfig.model}`;
  }

  override async checkStatus(): Promise<TransportStatus> {
    const supported = isWebAuthFlowSupported();
    const connected = this.oauthConfig.apiKey.trim().length > 0;
    return {
      id: 'oauth',
      ready: connected,
      label: connected ? `OpenRouter · ${this.oauthConfig.model.split('/').pop()}` : 'OpenRouter OAuth',
      detail: connected
        ? 'Connected via OAuth 2.0 PKCE (credentials stored locally)'
        : supported
          ? 'Sign in with OpenRouter in one click'
          : 'chrome.identity unavailable in this runtime; use BYOK or On-Device Translator',
      supportedInRuntime: supported || connected,
    };
  }
}
