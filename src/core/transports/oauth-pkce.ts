import { TransportError } from './interface';

export const OPENROUTER_AUTH_BASE = 'https://openrouter.ai/auth';
export const OPENROUTER_KEYS_ENDPOINT = 'https://openrouter.ai/api/v1/auth/keys';

const PKCE_UNRESERVED =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

/**
 * RFC 7636 / RFC 4648 Section 5 URL-safe base64 without '=' padding.
 */
export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Generates a cryptographically random RFC 7636 code_verifier (43-128 chars).
 */
export function generateCodeVerifier(length = 64): string {
  const clamped = Math.max(43, Math.min(128, Math.floor(length)));
  const random = new Uint8Array(clamped);
  globalThis.crypto.getRandomValues(random);
  let out = '';
  for (let i = 0; i < clamped; i++) {
    out += PKCE_UNRESERVED[random[i]! % PKCE_UNRESERVED.length]!;
  }
  return out;
}

/**
 * Computes RFC 7636 S256 code_challenge:
 * BASE64URL-ENCODE(SHA256(ASCII(code_verifier)))
 */
export async function computeCodeChallengeS256(verifier: string): Promise<string> {
  if (verifier.length < 43 || verifier.length > 128) {
    throw new RangeError('RFC 7636 code_verifier length must be between 43 and 128 characters');
  }
  const encoded = new TextEncoder().encode(verifier);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return base64UrlEncode(new Uint8Array(digest));
}

export function isWebAuthFlowSupported(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.identity?.launchWebAuthFlow === 'function' &&
    typeof chrome.identity?.getRedirectURL === 'function'
  );
}

export function buildOpenRouterAuthUrl(callbackUrl: string, codeChallenge: string): string {
  const url = new URL(OPENROUTER_AUTH_BASE);
  url.searchParams.set('callback_url', callbackUrl);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export function extractAuthCode(redirectedUrl: string): string {
  const parsed = new URL(redirectedUrl);
  const error = parsed.searchParams.get('error');
  if (error) {
    throw new TransportError(`OAuth authorization denied: ${error}`, 'AUTH');
  }
  const code = parsed.searchParams.get('code');
  if (!code) {
    throw new TransportError('OAuth callback did not contain an authorization code', 'AUTH');
  }
  return code;
}

export async function exchangeOpenRouterCode(
  code: string,
  codeVerifier: string,
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)
): Promise<{ key: string }> {
  const response = await fetchImpl(OPENROUTER_KEYS_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      code,
      code_verifier: codeVerifier,
      code_challenge_method: 'S256',
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new TransportError(
      `OpenRouter key exchange failed (HTTP ${response.status}): ${body.slice(0, 200)}`,
      response.status === 401 || response.status === 403 ? 'AUTH' : 'NETWORK',
      { statusCode: response.status }
    );
  }

  const data = (await response.json()) as { key?: string };
  if (!data.key || typeof data.key !== 'string') {
    throw new TransportError('OpenRouter key exchange response missing API key', 'AUTH');
  }
  return { key: data.key };
}

export async function launchOpenRouterPkceLogin(
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)
): Promise<{ apiKey: string; connectedAt: number }> {
  if (!isWebAuthFlowSupported()) {
    throw new TransportError(
      'This browser runtime does not support chrome.identity.launchWebAuthFlow. Use OpenAI-Compatible BYOK or Chrome Built-in Translator instead.',
      'UNAVAILABLE'
    );
  }

  const verifier = generateCodeVerifier(64);
  const challenge = await computeCodeChallengeS256(verifier);
  const callbackUrl = chrome.identity.getRedirectURL('openrouter');
  const authUrl = buildOpenRouterAuthUrl(callbackUrl, challenge);

  const redirectedUrl = await new Promise<string>((resolve, reject) => {
    chrome.identity.launchWebAuthFlow(
      { url: authUrl, interactive: true },
      (responseUrl) => {
        const runtimeErr = chrome.runtime?.lastError;
        if (runtimeErr) {
          reject(new TransportError(runtimeErr.message || 'OAuth flow cancelled', 'AUTH'));
          return;
        }
        if (!responseUrl) {
          reject(new TransportError('OAuth flow was cancelled before completing', 'AUTH'));
          return;
        }
        resolve(responseUrl);
      }
    );
  });

  const code = extractAuthCode(redirectedUrl);
  const { key } = await exchangeOpenRouterCode(code, verifier, fetchImpl);
  return {
    apiKey: key,
    connectedAt: Date.now(),
  };
}
