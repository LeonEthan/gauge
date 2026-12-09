import type {
  CacheStats,
  ConnectionTestResult,
  DisplayMode,
  InklineSettings,
  PageTranslationState,
  TransportId,
  TransportStatus,
  TypographyPreset,
} from '../types';

export const TRANSLATE_PORT_NAME = 'inkline-translate-port';

// Content -> Background Port messages
export type PortToBackgroundMessage =
  | { type: 'ping' }
  | {
      type: 'translate-batch';
      requestId: string;
      segments: string[];
      sourceLang: string;
      targetLang: string;
      customStylePrompt: string;
    }
  | {
      type: 'cancel';
      requestId: string;
    };

// Background -> Content Port messages
export type PortFromBackgroundMessage =
  | { type: 'pong'; ts: number }
  | {
      type: 'translate-result';
      requestId: string;
      ok: true;
      translations: string[];
      cacheHits?: number;
    }
  | {
      type: 'translate-result';
      requestId: string;
      ok: false;
      error: string;
      code?: string;
      retryAfterMs?: number;
    };

// One-shot runtime messages (Popup/Options <-> Background/Content)
export type RuntimeMessage =
  | { type: 'GET_PAGE_STATE' }
  | { type: 'TOGGLE_TRANSLATION' }
  | { type: 'START_TRANSLATION' }
  | { type: 'STOP_TRANSLATION' }
  | { type: 'SET_DISPLAY_MODE'; mode: DisplayMode }
  | { type: 'SET_PRESET'; preset: TypographyPreset }
  | { type: 'SET_MAIN_CONTENT_ONLY'; value: boolean }
  | { type: 'SET_LANGUAGES'; sourceLang: string; targetLang: string }
  | { type: 'GET_TRANSPORT_STATUS'; transportId?: TransportId }
  | { type: 'TEST_CONNECTION'; transportId?: TransportId; targetLang?: string }
  | { type: 'OAUTH_LOGIN_OPENROUTER' }
  | { type: 'OAUTH_LOGOUT_OPENROUTER' }
  | { type: 'GET_CACHE_STATS' }
  | { type: 'CLEAR_CACHE' }
  | { type: 'SETTINGS_UPDATED'; settings: InklineSettings };

export type RuntimeResponse =
  | { ok: true; state?: PageTranslationState }
  | { ok: true; status: TransportStatus }
  | { ok: true; testResult: ConnectionTestResult }
  | { ok: true; cacheStats: CacheStats }
  | { ok: true; oauth?: { connectedAt: number } }
  | { ok: false; error: string };
