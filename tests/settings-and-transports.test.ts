import { describe, expect, it, vi } from 'vitest';
import { parseOpenAIJsonImport } from '../src/core/settings';
import {
  ChromeBuiltinTransport,
  translateWithPlaceholderPreservation,
} from '../src/core/transports/builtin-transport';
import { OpenAICompatibleTransport } from '../src/core/transports/openai-transport';
import { TransportError } from '../src/core/transports/interface';

describe('Settings Zod JSON Import & Transports', () => {
  it('validates OpenAI JSON paste import including snake_case aliases and rejects invalid URLs/keys', () => {
    const ok = parseOpenAIJsonImport(
      JSON.stringify({
        base_url: 'https://api.deepseek.com/v1',
        api_key: 'sk-ds-12345',
        model: 'deepseek-chat',
      })
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.config.baseUrl).toBe('https://api.deepseek.com/v1');
      expect(ok.config.apiKey).toBe('sk-ds-12345');
      expect(ok.config.model).toBe('deepseek-chat');
    }

    const badUrl = parseOpenAIJsonImport(
      JSON.stringify({ baseUrl: 'ftp://evil.example/v1', model: 'm' })
    );
    expect(badUrl.ok).toBe(false);

    const badJson = parseOpenAIJsonImport('{not valid json');
    expect(badJson.ok).toBe(false);

    const unknownField = parseOpenAIJsonImport(JSON.stringify({ unexpectedField: 123 }));
    expect(unknownField.ok).toBe(false);
  });

  it('splits and reassembles inline markup placeholders for Chrome Built-in On-Device Translator', async () => {
    const translated = await translateWithPlaceholderPreservation(
      'Click <t0>the <c0/> link</t0> now.',
      async (plain) => `[ZH:${plain}]`
    );
    expect(translated).toBe('[ZH:Click] <t0>[ZH:the] <c0/> [ZH:link]</t0> [ZH:now.]');
  });

  it('reports Chrome Built-in Translator availability states (available / downloadable / unavailable)', async () => {
    const g = globalThis as Record<string, unknown>;
    const prev = g.Translator;

    try {
      delete g.Translator;
      const t = new ChromeBuiltinTransport();
      expect(await t.checkAvailability('en', 'zh-CN')).toBe('unavailable');

      g.Translator = {
        availability: vi.fn(async () => 'downloadable'),
        create: vi.fn(async () => ({
          translate: async (txt: string) => `译:${txt}`,
        })),
      };
      expect(await t.checkAvailability('en', 'zh-CN')).toBe('downloadable');

      (g.Translator as { availability: ReturnType<typeof vi.fn> }).availability.mockResolvedValueOnce('available');
      expect(await t.checkAvailability('en', 'zh-CN')).toBe('available');

      const res = await t.translateBatch({
        segments: ['Hello <t0>world</t0>'],
        sourceLang: 'en',
        targetLang: 'zh-CN',
      });
      expect(res.translations).toEqual(['译:Hello <t0>译:world</t0>']);
    } finally {
      if (prev === undefined) delete g.Translator;
      else g.Translator = prev;
    }
  });

  it('OpenAICompatibleTransport maps HTTP 429 Retry-After to RATE_LIMIT TransportError', async () => {
    const transport = new OpenAICompatibleTransport(
      {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        headers: {},
        temperature: 0.2,
      },
      {
        fetchImpl: async () => ({
          ok: false,
          status: 429,
          headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? '3' : null) },
          text: async () => 'Too many requests',
          json: async () => ({}),
        }),
      }
    );

    try {
      await transport.translateBatch({
        segments: ['Hello'],
        sourceLang: 'en',
        targetLang: 'zh-CN',
      });
      expect.fail('Expected RATE_LIMIT error');
    } catch (err) {
      expect(err).toBeInstanceOf(TransportError);
      expect((err as TransportError).code).toBe('RATE_LIMIT');
      expect((err as TransportError).retryAfterMs).toBe(3000);
    }
  });
});
