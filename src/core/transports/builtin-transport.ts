import { normalizeBaseLang, SOURCE_AUTO, toBrowserTranslatorTag } from '../languages';
import type {
  BatchTranslateRequest,
  BatchTranslateResponse,
  BuiltinAvailability,
  ConnectionTestResult,
  TransportStatus,
} from '../types';
import { TransportError, type TranslationTransport } from './interface';

interface BrowserTranslatorInstance {
  translate(input: string): Promise<string>;
  destroy?: () => void;
}

interface BrowserTranslatorConstructor {
  availability(options: {
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<'available' | 'downloadable' | 'downloading' | 'unavailable' | 'readily' | 'after-download' | 'no'>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    signal?: AbortSignal;
  }): Promise<BrowserTranslatorInstance>;
}

interface BrowserLanguageDetectorConstructor {
  availability?(): Promise<string>;
  create(options?: { signal?: AbortSignal }): Promise<{
    detect(text: string): Promise<Array<{ detectedLanguage: string; confidence: number }>>;
    destroy?: () => void;
  }>;
}

function getTranslatorAPI(): BrowserTranslatorConstructor | null {
  const g = globalThis as Record<string, unknown>;
  if (g.Translator && typeof (g.Translator as BrowserTranslatorConstructor).create === 'function') {
    return g.Translator as BrowserTranslatorConstructor;
  }
  const ai = g.ai as Record<string, unknown> | undefined;
  if (ai?.translator && typeof (ai.translator as BrowserTranslatorConstructor).create === 'function') {
    return ai.translator as BrowserTranslatorConstructor;
  }
  return null;
}

function getLanguageDetectorAPI(): BrowserLanguageDetectorConstructor | null {
  const g = globalThis as Record<string, unknown>;
  if (
    g.LanguageDetector &&
    typeof (g.LanguageDetector as BrowserLanguageDetectorConstructor).create === 'function'
  ) {
    return g.LanguageDetector as BrowserLanguageDetectorConstructor;
  }
  const ai = g.ai as Record<string, unknown> | undefined;
  if (
    ai?.languageDetector &&
    typeof (ai.languageDetector as BrowserLanguageDetectorConstructor).create === 'function'
  ) {
    return ai.languageDetector as BrowserLanguageDetectorConstructor;
  }
  return null;
}

function mapAvailability(raw: string): BuiltinAvailability {
  if (raw === 'available' || raw === 'readily') return 'available';
  if (raw === 'downloadable' || raw === 'after-download') return 'downloadable';
  if (raw === 'downloading') return 'downloading';
  return 'unavailable';
}

const PLACEHOLDER_TOKEN_RE = /(<\/?t\d+>|<c\d+\/>)/g;

/**
 * Splits an inline-encoded segment around <tN>, </tN>, and <cN/> placeholders,
 * translates each non-empty text span via the plain-text on-device Translator,
 * and reassembles preserving exact placeholder tags and boundary spaces.
 */
export async function translateWithPlaceholderPreservation(
  encodedText: string,
  translatePlain: (text: string) => Promise<string>
): Promise<string> {
  if (!PLACEHOLDER_TOKEN_RE.test(encodedText)) {
    return translatePlain(encodedText);
  }
  PLACEHOLDER_TOKEN_RE.lastIndex = 0;

  const parts = encodedText.split(PLACEHOLDER_TOKEN_RE);
  const out: string[] = [];

  for (const part of parts) {
    if (!part) continue;
    if (/^(?:<\/?t\d+>|<c\d+\/>)$/.test(part)) {
      out.push(part);
      continue;
    }
    const leading = part.match(/^\s*/)?.[0] ?? '';
    const trailing = part.match(/\s*$/)?.[0] ?? '';
    const core = part.trim();
    if (!core) {
      out.push(part);
      continue;
    }
    const translated = await translatePlain(core);
    out.push(`${leading}${translated.trim()}${trailing}`);
  }

  return out.join('');
}

const SAMPLE_TEST_SENTENCE = 'Good typography makes complex reading effortless.';

export class ChromeBuiltinTransport implements TranslationTransport {
  readonly id = 'builtin' as const;
  private readonly translatorCache = new Map<string, BrowserTranslatorInstance>();

  getServiceSignature(): string {
    return 'builtin:chrome-translator-v1';
  }

  async detectSourceLanguage(sampleText: string): Promise<string | undefined> {
    const detectorApi = getLanguageDetectorAPI();
    if (!detectorApi) return undefined;
    try {
      const detector = await detectorApi.create();
      const results = await detector.detect(sampleText.slice(0, 600));
      detector.destroy?.();
      const top = results[0];
      if (top && top.detectedLanguage && top.detectedLanguage !== 'und' && top.confidence >= 0.35) {
        return toBrowserTranslatorTag(top.detectedLanguage);
      }
    } catch {
      // Fallback gracefully
    }
    return undefined;
  }

  async checkAvailability(sourceLang = 'en', targetLang = 'zh-CN'): Promise<BuiltinAvailability> {
    const api = getTranslatorAPI();
    if (!api) return 'unavailable';
    try {
      const src =
        sourceLang === SOURCE_AUTO ? 'en' : toBrowserTranslatorTag(sourceLang);
      const tgt = toBrowserTranslatorTag(targetLang);
      if (normalizeBaseLang(src) === normalizeBaseLang(tgt)) {
        return 'available';
      }
      const raw = await api.availability({
        sourceLanguage: src,
        targetLanguage: tgt,
      });
      return mapAvailability(raw);
    } catch {
      return 'unavailable';
    }
  }

  async checkStatus(sourceLang = 'en', targetLang = 'zh-CN'): Promise<TransportStatus> {
    const availability = await this.checkAvailability(sourceLang, targetLang);
    const ready = availability === 'available' || availability === 'downloadable';
    const detailMap: Record<BuiltinAvailability, string> = {
      available: 'On-device language pack ready (zero latency, zero quota)',
      downloadable: 'On-device model will download automatically on first use',
      downloading: 'Downloading on-device language pack...',
      unavailable: 'Chrome Built-in Translator API unavailable for this browser or language pair',
    };
    return {
      id: 'builtin',
      ready,
      label: 'On-Device Translator',
      detail: detailMap[availability],
      availability,
      supportedInRuntime: getTranslatorAPI() !== null,
    };
  }

  private async getTranslator(
    sourceLanguage: string,
    targetLanguage: string,
    signal?: AbortSignal
  ): Promise<BrowserTranslatorInstance> {
    const api = getTranslatorAPI();
    if (!api) {
      throw new TransportError(
        'Chrome Built-in Translator API is not supported in this browser.',
        'UNAVAILABLE'
      );
    }
    const key = `${sourceLanguage}->${targetLanguage}`;
    const existing = this.translatorCache.get(key);
    if (existing) return existing;

    const availability = mapAvailability(
      await api.availability({ sourceLanguage, targetLanguage })
    );
    if (availability === 'unavailable') {
      throw new TransportError(
        `On-device translation is unavailable for ${sourceLanguage} → ${targetLanguage}.`,
        'UNAVAILABLE'
      );
    }

    const instance = await api.create({
      sourceLanguage,
      targetLanguage,
      signal,
    });
    this.translatorCache.set(key, instance);
    return instance;
  }

  async translateBatch(
    req: BatchTranslateRequest,
    signal?: AbortSignal
  ): Promise<BatchTranslateResponse> {
    if (req.segments.length === 0) {
      return { translations: [] };
    }

    let sourceTag =
      req.sourceLang === SOURCE_AUTO
        ? await this.detectSourceLanguage(req.segments.join(' '))
        : toBrowserTranslatorTag(req.sourceLang);
    if (!sourceTag) {
      sourceTag = 'en';
    }

    const targetTag = toBrowserTranslatorTag(req.targetLang);
    if (normalizeBaseLang(sourceTag) === normalizeBaseLang(targetTag)) {
      return {
        translations: [...req.segments],
        detectedSourceLang: sourceTag,
      };
    }

    const translator = await this.getTranslator(sourceTag, targetTag, signal);
    const translations: string[] = [];

    for (const seg of req.segments) {
      if (signal?.aborted) {
        throw new TransportError('Translation aborted', 'ABORTED');
      }
      const translated = await translateWithPlaceholderPreservation(seg, (plain) =>
        translator.translate(plain)
      );
      translations.push(translated);
    }

    return {
      translations,
      detectedSourceLang: sourceTag,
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
