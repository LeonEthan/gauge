import { defineBackground } from 'wxt/utils/define-background';
import { TranslationCache } from '../core/cache/idb-cache';
import { loadSettings, saveSettings } from '../core/settings';
import {
  TRANSLATE_PORT_NAME,
  type PortFromBackgroundMessage,
  type PortToBackgroundMessage,
  type RuntimeMessage,
  type RuntimeResponse,
} from '../core/protocol/messages';
import { createTransport } from '../core/transports/factory';
import { TransportError } from '../core/transports/interface';
import { launchOpenRouterPkceLogin } from '../core/transports/oauth-pkce';
import { buildPromptVersionKey } from '../core/transports/prompt';

export default defineBackground(() => {
  const cache = new TranslationCache();

  // Handle Alt+T browser command shortcut
  if (typeof chrome !== 'undefined' && chrome.commands?.onCommand) {
    chrome.commands.onCommand.addListener(async (command) => {
      if (command !== 'toggle-translation') return;
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id) {
          await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_TRANSLATION' });
        }
      } catch {
        // Ignore protected pages without content script
      }
    });
  }

  // Long-lived Port channel to keep MV3 Service Worker alive during long translations
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== TRANSLATE_PORT_NAME) return;

    const controllers = new Map<string, AbortController>();

    port.onDisconnect.addListener(() => {
      for (const ctrl of controllers.values()) {
        ctrl.abort();
      }
      controllers.clear();
    });

    port.onMessage.addListener(async (msg: PortToBackgroundMessage) => {
      if (msg.type === 'ping') {
        const pong: PortFromBackgroundMessage = { type: 'pong', ts: Date.now() };
        try {
          port.postMessage(pong);
        } catch {
          // Port closed
        }
        return;
      }

      if (msg.type === 'cancel') {
        const ctrl = controllers.get(msg.requestId);
        if (ctrl) {
          ctrl.abort();
          controllers.delete(msg.requestId);
        }
        return;
      }

      if (msg.type === 'translate-batch') {
        const ctrl = new AbortController();
        controllers.set(msg.requestId, ctrl);

        try {
          const settings = await loadSettings();
          const transport = createTransport(settings);
          const signature = transport.getServiceSignature();
          const promptVersion = buildPromptVersionKey(msg.customStylePrompt);

          // Check content-addressed IndexedDB cache per segment first
          const results: Array<string | null> = new Array(msg.segments.length).fill(null);
          const missIndices: number[] = [];
          const missSegments: string[] = [];
          let cacheHits = 0;

          await Promise.all(
            msg.segments.map(async (seg, idx) => {
              const cached = await cache.get({
                sourceText: seg,
                targetLang: msg.targetLang,
                serviceSignature: signature,
                promptVersion,
              });
              if (cached !== null) {
                results[idx] = cached;
                cacheHits++;
              } else {
                missIndices.push(idx);
              }
            })
          );

          missIndices.sort((a, b) => a - b);
          for (const idx of missIndices) {
            missSegments.push(msg.segments[idx]!);
          }

          if (missSegments.length > 0) {
            const response = await transport.translateBatch(
              {
                segments: missSegments,
                sourceLang: msg.sourceLang,
                targetLang: msg.targetLang,
                customStylePrompt: msg.customStylePrompt,
              },
              ctrl.signal
            );

            for (let i = 0; i < missIndices.length; i++) {
              const origIdx = missIndices[i]!;
              const translated = response.translations[i] ?? '';
              results[origIdx] = translated;
              void cache.set(
                {
                  sourceText: missSegments[i]!,
                  targetLang: msg.targetLang,
                  serviceSignature: signature,
                  promptVersion,
                },
                translated
              );
            }
          }

          const reply: PortFromBackgroundMessage = {
            type: 'translate-result',
            requestId: msg.requestId,
            ok: true,
            translations: results.map((r) => r ?? ''),
            cacheHits,
          };
          port.postMessage(reply);
        } catch (err) {
          const reply: PortFromBackgroundMessage = {
            type: 'translate-result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            code: err instanceof TransportError ? err.code : 'UNKNOWN',
            retryAfterMs: err instanceof TransportError ? err.retryAfterMs : undefined,
          };
          try {
            port.postMessage(reply);
          } catch {
            // Port disconnected
          }
        } finally {
          controllers.delete(msg.requestId);
        }
      }
    });
  });

  // One-shot runtime RPCs from Popup & Options
  chrome.runtime.onMessage.addListener(
    (message: RuntimeMessage, _sender, sendResponse: (res: RuntimeResponse) => void) => {
      const handle = async (): Promise<RuntimeResponse> => {
        switch (message.type) {
          case 'GET_TRANSPORT_STATUS': {
            const settings = await loadSettings();
            const transport = createTransport(settings, {
              overrideId: message.transportId,
            });
            const status = await transport.checkStatus(
              settings.sourceLang,
              settings.targetLang
            );
            return { ok: true, status };
          }

          case 'TEST_CONNECTION': {
            const settings = await loadSettings();
            const transport = createTransport(settings, {
              overrideId: message.transportId,
            });
            const testResult = await transport.testConnection(
              message.targetLang ?? settings.targetLang
            );
            return { ok: true, testResult };
          }

          case 'OAUTH_LOGIN_OPENROUTER': {
            const { apiKey, connectedAt } = await launchOpenRouterPkceLogin();
            const settings = await loadSettings();
            await saveSettings({
              activeTransport: 'oauth',
              oauth: {
                ...settings.oauth,
                apiKey,
                connectedAt,
              },
            });
            return { ok: true, oauth: { connectedAt } };
          }

          case 'OAUTH_LOGOUT_OPENROUTER': {
            const settings = await loadSettings();
            await saveSettings({
              oauth: {
                ...settings.oauth,
                apiKey: '',
                connectedAt: undefined,
              },
            });
            return { ok: true };
          }

          case 'GET_CACHE_STATS': {
            await cache.pruneExpired();
            const cacheStats = await cache.getStats();
            return { ok: true, cacheStats };
          }

          case 'CLEAR_CACHE': {
            await cache.clear();
            const cacheStats = await cache.getStats();
            return { ok: true, cacheStats };
          }

          default:
            return { ok: false, error: `Unhandled background message: ${message.type}` };
        }
      };

      // Only handle background-scoped messages; let tab-scoped messages pass through
      const backgroundTypes = new Set<RuntimeMessage['type']>([
        'GET_TRANSPORT_STATUS',
        'TEST_CONNECTION',
        'OAUTH_LOGIN_OPENROUTER',
        'OAUTH_LOGOUT_OPENROUTER',
        'GET_CACHE_STATS',
        'CLEAR_CACHE',
      ]);
      if (!backgroundTypes.has(message.type)) {
        return false;
      }

      void handle()
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }
  );
});
