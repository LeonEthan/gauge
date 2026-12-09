export type TransportId = 'oauth' | 'native' | 'builtin' | 'openai';

export type DisplayMode = 'bilingual' | 'translated-only';

export type TypographyPreset = 'hairline' | 'muted' | 'tinted' | 'underline';

export type LocalCliPreset = 'claude' | 'codex' | 'gemini' | 'custom';

export type BuiltinAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export interface OAuthConfig {
  provider: 'openrouter';
  apiKey: string;
  model: string;
  connectedAt?: number;
  label?: string;
}

export interface NativeCliConfig {
  preset: LocalCliPreset;
  customBinaryPath: string;
  customArgs: string[];
  model: string;
  timeoutMs: number;
}

export interface BuiltinConfig {
  fallbackToAutoDetect: boolean;
}

export interface OpenAICompatConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  headers: Record<string, string>;
  temperature: number;
}

export interface GaugeSettings {
  activeTransport: TransportId;
  sourceLang: string; // 'auto' or BCP-47
  targetLang: string; // BCP-47 e.g. 'zh-CN', 'en'
  displayMode: DisplayMode;
  preset: TypographyPreset;
  mainContentOnly: boolean;
  showMobilePill: boolean;
  remoteDataConsent: boolean;
  customStylePrompt: string;
  oauth: OAuthConfig;
  native: NativeCliConfig;
  builtin: BuiltinConfig;
  openai: OpenAICompatConfig;
}

export interface BatchTranslateRequest {
  segments: string[];
  sourceLang: string;
  targetLang: string;
  customStylePrompt?: string;
  pageContext?: {
    title?: string;
    url?: string;
  };
}

export interface BatchTranslateResponse {
  translations: string[];
  detectedSourceLang?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
}

export interface TransportStatus {
  id: TransportId;
  ready: boolean;
  label: string;
  detail: string;
  availability?: BuiltinAvailability;
  supportedInRuntime: boolean;
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  sampleOriginal: string;
  sampleTranslation?: string;
  error?: string;
  serviceSignature: string;
}

export interface PageTranslationState {
  active: boolean;
  translating: boolean;
  displayMode: DisplayMode;
  preset: TypographyPreset;
  mainContentOnly: boolean;
  sourceLang: string;
  targetLang: string;
  totalBlocks: number;
  completedBlocks: number;
  cacheHits: number;
  failedBlocks: number;
  lastError?: string;
}

export interface CacheStats {
  entryCount: number;
  totalBytes: number;
  oldestEntryAt: number | null;
}

export interface PacerSnapshot {
  cwnd: number;
  ssthresh: number;
  lastCeiling: number | null;
  successStreak: number;
  updatedAt: number;
}
