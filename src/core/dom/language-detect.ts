import { normalizeBaseLang } from '../languages';

const HAN_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/g;
const KANA_RE = /[\u3040-\u309f\u30a0-\u30ff]/g;
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff]/g;
const CYRILLIC_RE = /[\u0400-\u04ff]/g;
const ARABIC_RE = /[\u0600-\u06ff]/g;
const LATIN_RE = /[A-Za-zÀ-ÖØ-öø-ÿ]/g;

// High-frequency Traditional-only vs Simplified-only characters for zh-TW vs zh-CN differentiation
const TRAD_CHARS = new Set([...'這為體國學時會對說發經開關點還進後過與從來機無書寫實長見現給應讓種當問題話動業頭義產問']);
const SIMP_CHARS = new Set([...'这为体国学时会对话发经开关点还进后过与从来机无书写实长见现给应让种当问题话动业头义产问']);

const LATIN_STOPWORDS: Record<string, Set<string>> = {
  en: new Set(['the', 'and', 'is', 'of', 'to', 'in', 'that', 'for', 'with', 'are', 'this', 'from', 'have', 'which', 'will', 'your']),
  fr: new Set(['le', 'la', 'les', 'des', 'une', 'est', 'dans', 'pour', 'que', 'qui', 'avec', 'sur', 'pas', 'plus', 'sont', 'vous']),
  de: new Set(['der', 'die', 'das', 'und', 'ist', 'ein', 'eine', 'nicht', 'mit', 'für', 'auf', 'von', 'den', 'sich', 'sind', 'werden']),
  es: new Set(['el', 'la', 'los', 'las', 'una', 'que', 'por', 'para', 'con', 'del', 'como', 'más', 'pero', 'son', 'está', 'este']),
  pt: new Set(['que', 'não', 'uma', 'para', 'com', 'dos', 'das', 'por', 'mais', 'como', 'mas', 'foi', 'são', 'está', 'isso', 'também']),
  it: new Set(['che', 'non', 'una', 'per', 'con', 'del', 'della', 'sono', 'come', 'più', 'anche', 'questo', 'dalla', 'degli', 'nella']),
};

export interface ScriptProfile {
  detectedLang: string | null;
  confidence: number;
}

export function detectTextLanguage(text: string): ScriptProfile {
  const cleaned = text.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  if (cleaned.length < 4) {
    return { detectedLang: null, confidence: 0 };
  }

  const han = cleaned.match(HAN_RE)?.length ?? 0;
  const kana = cleaned.match(KANA_RE)?.length ?? 0;
  const hangul = cleaned.match(HANGUL_RE)?.length ?? 0;
  const cyrillic = cleaned.match(CYRILLIC_RE)?.length ?? 0;
  const arabic = cleaned.match(ARABIC_RE)?.length ?? 0;
  const latin = cleaned.match(LATIN_RE)?.length ?? 0;

  const totalLetters = han + kana + hangul + cyrillic + arabic + latin;
  if (totalLetters < 3) {
    return { detectedLang: null, confidence: 0 };
  }

  if (kana >= 2 && (kana + han) / totalLetters >= 0.4) {
    return { detectedLang: 'ja', confidence: (kana + han) / totalLetters };
  }
  if (hangul / totalLetters >= 0.4) {
    return { detectedLang: 'ko', confidence: hangul / totalLetters };
  }
  if (han / totalLetters >= 0.45 && kana === 0) {
    let tradScore = 0;
    let simpScore = 0;
    for (const ch of cleaned) {
      if (TRAD_CHARS.has(ch)) tradScore++;
      if (SIMP_CHARS.has(ch)) simpScore++;
    }
    const lang = tradScore > simpScore ? 'zh-TW' : 'zh-CN';
    return { detectedLang: lang, confidence: han / totalLetters };
  }
  if (cyrillic / totalLetters >= 0.5) {
    return { detectedLang: 'ru', confidence: cyrillic / totalLetters };
  }
  if (arabic / totalLetters >= 0.5) {
    return { detectedLang: 'ar', confidence: arabic / totalLetters };
  }

  if (latin / totalLetters >= 0.65) {
    const words = cleaned.toLowerCase().match(/[a-zà-öø-ÿ]{2,}/g) ?? [];
    if (words.length < 3) {
      return { detectedLang: 'latin', confidence: 0.4 };
    }
    let bestLang = 'latin';
    let bestHits = 0;
    for (const [lang, stops] of Object.entries(LATIN_STOPWORDS)) {
      let hits = 0;
      for (const w of words) {
        if (stops.has(w)) hits++;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestLang = lang;
      }
    }
    if (bestHits >= 2 && bestHits / words.length >= 0.12) {
      return { detectedLang: bestLang, confidence: Math.min(0.95, 0.5 + bestHits / words.length) };
    }
    return { detectedLang: 'latin', confidence: 0.4 };
  }

  return { detectedLang: null, confidence: 0 };
}

/**
 * Returns true if the paragraph is already confidently written in the target language.
 */
export function isAlreadyTargetLanguage(text: string, targetLang: string): boolean {
  const normTarget = normalizeBaseLang(targetLang);
  const { detectedLang, confidence } = detectTextLanguage(text);
  if (!detectedLang || confidence < 0.55) return false;

  if (normTarget === 'zh-CN' || normTarget === 'zh-TW') {
    // Skip Simplified when targeting zh-CN, Traditional when targeting zh-TW
    return detectedLang === normTarget;
  }

  return normalizeBaseLang(detectedLang) === normTarget;
}
