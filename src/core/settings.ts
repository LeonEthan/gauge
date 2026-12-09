import { z } from 'zod';
import type { GaugeSettings, OpenAICompatConfig } from './types';

export const SETTINGS_STORAGE_KEY = 'gauge:settings:v1';

export const OAuthConfigSchema = z.object({
  provider: z.literal('openrouter').default('openrouter'),
  apiKey: z.string().default(''),
  model: z.string().min(1).default('google/gemini-2.5-flash'),
  connectedAt: z.number().optional(),
  label: z.string().optional(),
});

export const NativeCliConfigSchema = z.object({
  preset: z.enum(['claude', 'codex', 'gemini', 'custom']).default('claude'),
  customBinaryPath: z.string().default(''),
  customArgs: z.array(z.string()).default([]),
  model: z.string().default(''),
  timeoutMs: z.number().int().min(5000).max(180000).default(60000),
});

export const BuiltinConfigSchema = z.object({
  fallbackToAutoDetect: z.boolean().default(true),
});

export const OpenAICompatConfigSchema = z.object({
  baseUrl: z
    .string()
    .trim()
    .url('Base URL must be a valid http(s) URL')
    .refine((val) => val.startsWith('http://') || val.startsWith('https://'), {
      message: 'Base URL must use http:// or https://',
    })
    .default('https://api.openai.com/v1'),
  apiKey: z.string().default(''),
  model: z.string().trim().min(1, 'Model name is required').default('gpt-4o-mini'),
  headers: z.record(z.string(), z.string()).default({}),
  temperature: z.number().min(0).max(1.5).default(0.2),
});

export const GaugeSettingsSchema = z.object({
  activeTransport: z.enum(['oauth', 'native', 'builtin', 'openai']).default('builtin'),
  sourceLang: z.string().default('auto'),
  targetLang: z.string().default('zh-CN'),
  displayMode: z.enum(['bilingual', 'translated-only']).default('bilingual'),
  preset: z.enum(['hairline', 'muted', 'tinted', 'underline']).default('hairline'),
  mainContentOnly: z.boolean().default(true),
  showMobilePill: z.boolean().default(true),
  remoteDataConsent: z.boolean().default(false),
  customStylePrompt: z.string().max(1000).default(''),
  oauth: OAuthConfigSchema.default({}),
  native: NativeCliConfigSchema.default({}),
  builtin: BuiltinConfigSchema.default({}),
  openai: OpenAICompatConfigSchema.default({}),
});

export const DEFAULT_SETTINGS: GaugeSettings = GaugeSettingsSchema.parse({});

/**
 * Flexible Zod schema for pasting JSON configuration into the OpenAI-Compatible panel.
 * Supports canonical camelCase and common snake_case aliases.
 */
const RawOpenAIImportSchema = z
  .object({
    baseUrl: z.string().optional(),
    base_url: z.string().optional(),
    endpoint: z.string().optional(),
    apiBase: z.string().optional(),
    apiKey: z.string().optional(),
    api_key: z.string().optional(),
    key: z.string().optional(),
    model: z.string().optional(),
    model_id: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    temperature: z.number().min(0).max(1.5).optional(),
  })
  .strict();

export function getUrlOrigin(url: string): string | null {
  try {
    return new URL(url.trim()).origin.toLowerCase();
  } catch {
    return null;
  }
}

export function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

export function isRemoteTranslationActive(settings: GaugeSettings): boolean {
  if (settings.activeTransport === 'oauth') return true;
  if (settings.activeTransport === 'openai') {
    return !isLocalUrl(settings.openai.baseUrl);
  }
  return false;
}

/**
 * Prevents forwarding a previous provider's API key or custom headers to a new
 * origin when the user switches presets or edits the OpenAI-compatible Base URL.
 */
export function transitionOpenAIConfig(
  current: OpenAICompatConfig,
  patch: Partial<OpenAICompatConfig>
): OpenAICompatConfig {
  const nextBaseUrl = (patch.baseUrl ?? current.baseUrl).trim();
  const prevOrigin = getUrlOrigin(current.baseUrl);
  const nextOrigin = getUrlOrigin(nextBaseUrl);
  const originChanged = Boolean(prevOrigin && nextOrigin && prevOrigin !== nextOrigin);

  return {
    baseUrl: nextBaseUrl,
    apiKey:
      patch.apiKey !== undefined
        ? patch.apiKey
        : originChanged
          ? ''
          : current.apiKey,
    model: patch.model !== undefined ? patch.model : current.model,
    headers:
      patch.headers !== undefined
        ? patch.headers
        : originChanged
          ? {}
          : current.headers,
    temperature: patch.temperature !== undefined ? patch.temperature : current.temperature,
  };
}

export function parseOpenAIJsonImport(
  rawJson: string,
  current: OpenAICompatConfig = DEFAULT_SETTINGS.openai
): { ok: true; config: OpenAICompatConfig; originChanged: boolean } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const rawResult = RawOpenAIImportSchema.safeParse(parsed);
  if (!rawResult.success) {
    const issue = rawResult.error.issues[0];
    return {
      ok: false,
      error: issue ? `${issue.path.join('.') || 'root'}: ${issue.message}` : 'Invalid configuration shape',
    };
  }

  const d = rawResult.data;
  const importedBaseUrl = (d.baseUrl ?? d.base_url ?? d.endpoint ?? d.apiBase)?.trim();
  const nextBaseUrl = importedBaseUrl ?? current.baseUrl;
  const prevOrigin = getUrlOrigin(current.baseUrl);
  const nextOrigin = getUrlOrigin(nextBaseUrl);
  const originChanged = Boolean(prevOrigin && nextOrigin && prevOrigin !== nextOrigin);

  const explicitApiKey = d.apiKey ?? d.api_key ?? d.key;
  const candidate = {
    baseUrl: nextBaseUrl,
    apiKey: explicitApiKey !== undefined ? explicitApiKey : originChanged ? '' : current.apiKey,
    model: (d.model ?? d.model_id ?? current.model).trim(),
    headers: d.headers !== undefined ? d.headers : originChanged ? {} : current.headers,
    temperature: d.temperature ?? current.temperature,
  };

  const validated = OpenAICompatConfigSchema.safeParse(candidate);
  if (!validated.success) {
    const issue = validated.error.issues[0];
    return {
      ok: false,
      error: issue ? `${issue.path.join('.') || 'config'}: ${issue.message}` : 'Validation failed',
    };
  }

  return { ok: true, config: validated.data, originChanged };
}

export const OPENAI_PRESETS: Array<{
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  requiresKey: boolean;
}> = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    requiresKey: true,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    requiresKey: true,
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b',
    requiresKey: false,
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (Local)',
    baseUrl: 'http://localhost:1234/v1',
    model: 'local-model',
    requiresKey: false,
  },
];

export const OPENROUTER_MODELS = [
  { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash (Fast & Balanced)' },
  { id: 'openai/gpt-4o-mini', label: 'GPT-4o Mini' },
  { id: 'anthropic/claude-3.5-haiku', label: 'Claude 3.5 Haiku' },
  { id: 'deepseek/deepseek-chat-v3-0324', label: 'DeepSeek V3' },
];

export async function loadSettings(): Promise<GaugeSettings> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const result = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
      const raw = result[SETTINGS_STORAGE_KEY];
      if (raw && typeof raw === 'object') {
        const parsed = GaugeSettingsSchema.safeParse(raw);
        if (parsed.success) return parsed.data;
      }
      return DEFAULT_SETTINGS;
    }
  } catch {
    // Fall through to localStorage
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const text = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (text) {
        const parsed = GaugeSettingsSchema.safeParse(JSON.parse(text));
        if (parsed.success) return parsed.data;
      }
    }
  } catch {
    // Ignore storage errors
  }

  return DEFAULT_SETTINGS;
}

export async function saveSettings(partial: Partial<GaugeSettings>): Promise<GaugeSettings> {
  const current = await loadSettings();
  const merged = GaugeSettingsSchema.parse({
    ...current,
    ...partial,
    oauth: { ...current.oauth, ...(partial.oauth ?? {}) },
    native: { ...current.native, ...(partial.native ?? {}) },
    builtin: { ...current.builtin, ...(partial.builtin ?? {}) },
    openai: { ...current.openai, ...(partial.openai ?? {}) },
  });

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: merged });
  } else if (typeof localStorage !== 'undefined') {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(merged));
  }

  return merged;
}

export function subscribeSettings(listener: (settings: GaugeSettings) => void): () => void {
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return;
      const change = changes[SETTINGS_STORAGE_KEY];
      if (!change?.newValue) return;
      const parsed = GaugeSettingsSchema.safeParse(change.newValue);
      if (parsed.success) listener(parsed.data);
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }
  return () => {};
}
