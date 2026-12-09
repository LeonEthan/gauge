import React from 'react';
import ReactDOM from 'react-dom/client';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import type { CacheKeyInput, TranslationCacheStore } from '../core/cache/idb-cache';
import { PageTranslator, type BatchTranslateDelegate } from '../core/engine/page-translator';
import { loadSettings, saveSettings, subscribeSettings } from '../core/settings';
import { BackgroundPortClient } from '../core/protocol/port-channel';
import type { RuntimeMessage, RuntimeResponse } from '../core/protocol/messages';
import { ChromeBuiltinTransport } from '../core/transports/builtin-transport';
import type { GaugeSettings, PageTranslationState } from '../core/types';
import { MobilePill } from '../components/MobilePill';
import '../styles/interlinear.css';

function isInputFocused(): boolean {
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if ((active as HTMLElement).isContentEditable) return true;
  return false;
}

function isCoarsePointerMobile(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
}

function buildServiceSignature(settings: GaugeSettings): string {
  switch (settings.activeTransport) {
    case 'oauth':
      return `oauth:openrouter:${settings.oauth.model}`;
    case 'native':
      return `native:${settings.native.preset}:${settings.native.model || 'default'}`;
    case 'builtin':
      return 'builtin:chrome-translator-v1';
    case 'openai':
      return `openai:${settings.openai.baseUrl.replace(/\/+$/, '').toLowerCase()}:${settings.openai.model}`;
  }
}

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',

  async main(ctx) {
    let settings = await loadSettings();
    const portClient = new BackgroundPortClient();
    const builtinTransport = new ChromeBuiltinTransport();

    let translator: PageTranslator;

    const createDelegate = (cfg: GaugeSettings): BatchTranslateDelegate => {
      const signature = buildServiceSignature(cfg);

      // Run Chrome Built-in On-Device Translator directly in page window context when available
      if (cfg.activeTransport === 'builtin') {
        return {
          serviceSignature: signature,
          translateBatch: async (segments, sourceLang, targetLang, customStylePrompt, signal) => {
            const res = await builtinTransport.translateBatch(
              { segments, sourceLang, targetLang, customStylePrompt },
              signal
            );
            return res.translations;
          },
        };
      }

      // All network / OAuth / Native Messaging transports run over keepalive Port in Background SW
      return {
        serviceSignature: signature,
        translateBatch: async (segments, sourceLang, targetLang, customStylePrompt, signal) => {
          const res = await portClient.translateBatch(
            segments,
            sourceLang,
            targetLang,
            customStylePrompt,
            signal
          );
          if (res.cacheHits > 0) {
            translator.recordExternalCacheHits(res.cacheHits);
          }
          return res.translations;
        },
      };
    };

    // Extension-origin IndexedDB cache proxy so Chrome Built-in Translator shares
    // the exact same cache counted and cleared by the Options page.
    const backgroundCacheProxy: TranslationCacheStore = {
      get: async (keyInput: CacheKeyInput) => {
        try {
          const res = (await chrome.runtime.sendMessage({
            type: 'CACHE_GET',
            keyInput,
          } satisfies RuntimeMessage)) as RuntimeResponse;
          if (res && res.ok && 'cached' in res) return res.cached;
        } catch {
          // Ignore RPC failures
        }
        return null;
      },
      set: async (keyInput: CacheKeyInput, translation: string) => {
        try {
          await chrome.runtime.sendMessage({
            type: 'CACHE_SET',
            keyInput,
            translation,
          } satisfies RuntimeMessage);
        } catch {
          // Ignore RPC failures
        }
      },
    };

    translator = new PageTranslator({
      doc: document,
      settings,
      delegate: createDelegate(settings),
      cache: backgroundCacheProxy,
      useLocalCache: settings.activeTransport === 'builtin',
    });

    // React to settings updates from Popup or Options
    const unsubscribeSettings = subscribeSettings((next) => {
      settings = next;
      translator.setUseLocalCache(next.activeTransport === 'builtin');
      translator.updateDelegate(createDelegate(next));
      translator.updateSettings(next);
    });

    // Alt+T shortcut (trusted user gesture ONLY; strictly suppressed when typing in inputs)
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.isTrusted) return;
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.code === 'KeyT' || e.key.toLowerCase() === 't')
      ) {
        if (isInputFocused()) return;
        e.preventDefault();
        translator.toggle();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    // Runtime messages from Popup / Background
    const onRuntimeMessage = (
      message: RuntimeMessage,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (res: RuntimeResponse) => void
    ) => {
      switch (message.type) {
        case 'GET_PAGE_STATE':
          sendResponse({ ok: true, state: translator.getState() });
          return false;

        case 'TOGGLE_TRANSLATION':
          if (message.fromCommand && isInputFocused()) {
            sendResponse({ ok: true, state: translator.getState() });
            return false;
          }
          translator.toggle();
          sendResponse({ ok: true, state: translator.getState() });
          return false;

        case 'START_TRANSLATION':
          translator.start();
          sendResponse({ ok: true, state: translator.getState() });
          return false;

        case 'STOP_TRANSLATION':
          translator.stop();
          sendResponse({ ok: true, state: translator.getState() });
          return false;

        case 'SET_DISPLAY_MODE':
          translator.setDisplayMode(message.mode);
          void saveSettings({ displayMode: message.mode });
          sendResponse({ ok: true, state: translator.getState() });
          return false;

        case 'SET_PRESET':
          translator.setPreset(message.preset);
          void saveSettings({ preset: message.preset });
          sendResponse({ ok: true, state: translator.getState() });
          return false;

        case 'SET_MAIN_CONTENT_ONLY':
          void saveSettings({ mainContentOnly: message.value }).then((updated) => {
            settings = updated;
            translator.updateSettings(updated);
            sendResponse({ ok: true, state: translator.getState() });
          });
          return true;

        case 'SET_LANGUAGES':
          void saveSettings({
            sourceLang: message.sourceLang,
            targetLang: message.targetLang,
          }).then((updated) => {
            settings = updated;
            translator.updateSettings(updated);
            sendResponse({ ok: true, state: translator.getState() });
          });
          return true;

        default:
          return false;
      }
    };
    chrome.runtime.onMessage.addListener(onRuntimeMessage);

    // Mobile touchscreen ONLY: mount dismissible translucent thumb pill in Shadow Root
    // Desktop screens render ZERO floating elements on the page.
    let pillUi: Awaited<ReturnType<typeof createShadowRootUi>> | null = null;
    if (isCoarsePointerMobile() && settings.showMobilePill) {
      let dismissed = false;
      pillUi = await createShadowRootUi(ctx, {
        name: 'gauge-mobile-pill',
        position: 'inline',
        anchor: 'body',
        onMount: (container) => {
          const root = ReactDOM.createRoot(container);
          const renderPill = (state: PageTranslationState) => {
            if (dismissed) {
              root.render(null);
              return;
            }
            root.render(
              React.createElement(MobilePill, {
                active: state.active,
                translating: state.translating,
                displayMode: state.displayMode,
                onToggleTranslate: () => translator.toggle(),
                onToggleMode: () => {
                  const nextMode =
                    state.displayMode === 'bilingual' ? 'translated-only' : 'bilingual';
                  translator.setDisplayMode(nextMode);
                  void saveSettings({ displayMode: nextMode });
                },
                onDismiss: () => {
                  dismissed = true;
                  root.render(null);
                },
              })
            );
          };
          const unsub = translator.onStateChange(renderPill);
          return { root, unsub };
        },
        onRemove: (mounted) => {
          if (mounted && typeof mounted === 'object' && 'unsub' in mounted) {
            (mounted as { unsub: () => void; root: ReactDOM.Root }).unsub();
            (mounted as { unsub: () => void; root: ReactDOM.Root }).root.unmount();
          }
        },
      });
      pillUi.mount();
    }

    ctx.onInvalidated(() => {
      window.removeEventListener('keydown', onKeyDown, true);
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      unsubscribeSettings();
      translator.stop();
      portClient.disconnect();
      pillUi?.remove();
    });
  },
});
