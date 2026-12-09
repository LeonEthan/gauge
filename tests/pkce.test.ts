import { describe, expect, it, vi } from 'vitest';
import {
  base64UrlEncode,
  buildOpenRouterAuthUrl,
  computeCodeChallengeS256,
  exchangeOpenRouterCode,
  extractAuthCode,
  generateCodeVerifier,
} from '../src/core/transports/oauth-pkce';

describe('RFC 7636 PKCE S256 & OpenRouter OAuth', () => {
  it('matches the official RFC 7636 Appendix B test vector exactly', async () => {
    // RFC 7636 Appendix B:
    // code_verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    // expected S256 challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = await computeCodeChallengeS256(verifier);
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(challenge).not.toMatch(/[+/=]/);
  });

  it('generates RFC 7636 compliant code_verifier of valid length and unreserved charset', () => {
    const vDefault = generateCodeVerifier();
    expect(vDefault.length).toBe(64);
    expect(vDefault).toMatch(/^[A-Za-z0-9\-._~]+$/);

    expect(generateCodeVerifier(10).length).toBe(43); // Clamped to min 43
    expect(generateCodeVerifier(256).length).toBe(128); // Clamped to max 128
  });

  it('rejects out-of-range verifiers in computeCodeChallengeS256', async () => {
    await expect(computeCodeChallengeS256('too-short')).rejects.toThrow(RangeError);
  });

  it('encodes base64url without padding', () => {
    expect(base64UrlEncode(new Uint8Array([0xfb, 0xff, 0xfe]))).toBe('-__-');
  });

  it('builds OpenRouter authorization URL and extracts callback code', () => {
    const authUrl = buildOpenRouterAuthUrl(
      'https://abc.chromiumapp.org/openrouter',
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
    );
    const parsed = new URL(authUrl);
    expect(parsed.origin).toBe('https://openrouter.ai');
    expect(parsed.pathname).toBe('/auth');
    expect(parsed.searchParams.get('callback_url')).toBe('https://abc.chromiumapp.org/openrouter');
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');

    expect(extractAuthCode('https://abc.chromiumapp.org/openrouter?code=auth_123')).toBe('auth_123');
    expect(() =>
      extractAuthCode('https://abc.chromiumapp.org/openrouter?error=access_denied')
    ).toThrow(/access_denied/);
  });

  it('exchanges authorization code + verifier for OpenRouter API key', async () => {
    const mockFetch = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({ key: 'sk-or-v1-test-key' }),
    }));

    const result = await exchangeOpenRouterCode(
      'code_xyz',
      'verifier_123',
      mockFetch as unknown as typeof fetch
    );
    expect(result.key).toBe('sk-or-v1-test-key');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [, init] = mockFetch.mock.calls[0]!;
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      code: 'code_xyz',
      code_verifier: 'verifier_123',
      code_challenge_method: 'S256',
    });
  });
});
