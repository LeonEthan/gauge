import type { InklineSettings, TransportId } from '../types';
import { ChromeBuiltinTransport } from './builtin-transport';
import type { TranslationTransport } from './interface';
import { isNativeMessagingSupported, NativeBridgeTransport } from './native-transport';
import { isWebAuthFlowSupported } from './oauth-pkce';
import { OpenAICompatibleTransport, type FetchLike } from './openai-transport';
import { OpenRouterOAuthTransport } from './openrouter-transport';

export function isMobileRuntime(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    window.innerWidth <= 1024
  ) {
    return true;
  }
  return false;
}

export interface RuntimeCapabilities {
  isMobile: boolean;
  supportsOAuth: boolean;
  supportsNativeBridge: boolean;
  supportsBuiltinTranslator: boolean;
}

export function detectRuntimeCapabilities(): RuntimeCapabilities {
  const mobile = isMobileRuntime();
  const g = globalThis as Record<string, unknown>;
  const hasBuiltin =
    typeof g.Translator === 'function' ||
    typeof g.Translator === 'object' ||
    Boolean((g.ai as Record<string, unknown> | undefined)?.translator);

  return {
    isMobile: mobile,
    supportsOAuth: isWebAuthFlowSupported(),
    supportsNativeBridge: !mobile && isNativeMessagingSupported(),
    supportsBuiltinTranslator: hasBuiltin,
  };
}

export function createTransport(
  settings: InklineSettings,
  options?: {
    overrideId?: TransportId;
    fetchImpl?: FetchLike;
  }
): TranslationTransport {
  const id = options?.overrideId ?? settings.activeTransport;
  switch (id) {
    case 'oauth':
      return new OpenRouterOAuthTransport(settings.oauth, {
        fetchImpl: options?.fetchImpl,
      });
    case 'native':
      return new NativeBridgeTransport(settings.native);
    case 'builtin':
      return new ChromeBuiltinTransport();
    case 'openai':
      return new OpenAICompatibleTransport(settings.openai, {
        fetchImpl: options?.fetchImpl,
      });
  }
}
