export interface LanguageOption {
  code: string;
  name: string;
  nativeName: string;
  bcp47: string;
}

export const SOURCE_AUTO = 'auto';

export const LANGUAGES: LanguageOption[] = [
  { code: 'zh-CN', name: 'Chinese (Simplified)', nativeName: '简体中文', bcp47: 'zh-Hans' },
  { code: 'zh-TW', name: 'Chinese (Traditional)', nativeName: '繁體中文', bcp47: 'zh-Hant' },
  { code: 'en', name: 'English', nativeName: 'English', bcp47: 'en' },
  { code: 'ja', name: 'Japanese', nativeName: '日本語', bcp47: 'ja' },
  { code: 'ko', name: 'Korean', nativeName: '한국어', bcp47: 'ko' },
  { code: 'fr', name: 'French', nativeName: 'Français', bcp47: 'fr' },
  { code: 'de', name: 'German', nativeName: 'Deutsch', bcp47: 'de' },
  { code: 'es', name: 'Spanish', nativeName: 'Español', bcp47: 'es' },
  { code: 'pt', name: 'Portuguese', nativeName: 'Português', bcp47: 'pt' },
  { code: 'ru', name: 'Russian', nativeName: 'Русский', bcp47: 'ru' },
  { code: 'it', name: 'Italian', nativeName: 'Italiano', bcp47: 'it' },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية', bcp47: 'ar' },
];

export function getLanguageName(code: string): string {
  if (code === SOURCE_AUTO) return 'Auto Detect';
  const found = LANGUAGES.find((l) => l.code.toLowerCase() === code.toLowerCase());
  return found ? `${found.name} (${found.nativeName})` : code;
}

export function normalizeBaseLang(code: string): string {
  const lower = code.trim().toLowerCase().replace(/_/g, '-');
  if (lower.startsWith('zh-hant') || lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-mo') {
    return 'zh-TW';
  }
  if (lower.startsWith('zh')) {
    return 'zh-CN';
  }
  const primary = lower.split('-')[0] ?? lower;
  return primary;
}

export function toBrowserTranslatorTag(code: string): string {
  if (code === 'zh-CN') return 'zh-Hans';
  if (code === 'zh-TW') return 'zh-Hant';
  return normalizeBaseLang(code);
}
