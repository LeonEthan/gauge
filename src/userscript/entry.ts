/**
 * Gauge Universal Userscript Entry
 * Reuses the exact same PageTranslator DOM engine, inline markup codec,
 * adaptive pacer, batch queue, and IndexedDB cache for iOS (Stay / Userscripts)
 * and Android (Tampermonkey / Violentmonkey / Via).
 */
import { TranslationCache } from '../core/cache/idb-cache';
import { PageTranslator, type BatchTranslateDelegate } from '../core/engine/page-translator';
import { LANGUAGES } from '../core/languages';
import {
  DEFAULT_SETTINGS,
  GaugeSettingsSchema,
  SETTINGS_STORAGE_KEY,
  transitionOpenAIConfig,
} from '../core/settings';
import { ChromeBuiltinTransport } from '../core/transports/builtin-transport';
import { OpenAICompatibleTransport, type FetchLike } from '../core/transports/openai-transport';
import type { DisplayMode, GaugeSettings, TypographyPreset } from '../core/types';
import interlinearCss from '../styles/interlinear.css?raw';

declare const GM_xmlhttpRequest:
  | ((details: {
      method: string;
      url: string;
      headers?: Record<string, string>;
      data?: string;
      onload?: (res: { status: number; responseText: string; responseHeaders: string }) => void;
      onerror?: (err: unknown) => void;
      ontimeout?: () => void;
      timeout?: number;
    }) => { abort?: () => void })
  | undefined;

declare const GM_getValue: ((key: string, defaultValue?: string) => string) | undefined;
declare const GM_setValue: ((key: string, value: string) => void) | undefined;
declare const GM_registerMenuCommand: ((caption: string, onClick: () => void) => void) | undefined;

function createGmFetch(): FetchLike {
  if (typeof GM_xmlhttpRequest !== 'function') {
    return (url, init) => globalThis.fetch(url, init);
  }

  return (url, init) =>
    new Promise((resolve, reject) => {
      const handle = GM_xmlhttpRequest({
        method: init?.method ?? 'GET',
        url,
        headers: init?.headers,
        data: init?.body,
        timeout: 45000,
        onload: (res) => {
          const headerMap = new Map<string, string>();
          for (const line of (res.responseHeaders || '').split(/\r?\n/)) {
            const idx = line.indexOf(':');
            if (idx > 0) {
              headerMap.set(line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim());
            }
          }
          resolve({
            ok: res.status >= 200 && res.status < 300,
            status: res.status,
            headers: {
              get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
            },
            text: async () => res.responseText,
            json: async () => JSON.parse(res.responseText) as unknown,
          });
        },
        onerror: (err) => reject(err instanceof Error ? err : new Error('GM_xmlhttpRequest failed')),
        ontimeout: () => {
          const e = new Error('Request timed out');
          e.name = 'AbortError';
          reject(e);
        },
      });

      if (init?.signal) {
        init.signal.addEventListener(
          'abort',
          () => {
            handle?.abort?.();
            const e = new Error('Aborted');
            e.name = 'AbortError';
            reject(e);
          },
          { once: true }
        );
      }
    });
}

let privateStorageAvailable = true;

function loadUserscriptSettings(): GaugeSettings {
  if (typeof GM_getValue !== 'function') {
    privateStorageAvailable = false;
    return { ...DEFAULT_SETTINGS, activeTransport: 'openai' };
  }
  try {
    const raw = GM_getValue(SETTINGS_STORAGE_KEY, '');
    if (raw) {
      const parsed = GaugeSettingsSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    }
  } catch {
    privateStorageAvailable = false;
  }
  return { ...DEFAULT_SETTINGS, activeTransport: 'openai' };
}

/**
 * Fail-closed storage: ONLY persists credentials via userscript-manager private
 * GM_setValue storage, NEVER falling back to host-page localStorage.
 */
function saveUserscriptSettings(next: GaugeSettings): boolean {
  if (typeof GM_setValue !== 'function') {
    privateStorageAvailable = false;
    return false;
  }
  try {
    GM_setValue(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    privateStorageAvailable = true;
    return true;
  } catch {
    privateStorageAvailable = false;
    return false;
  }
}

function injectInterlinearStyles(): void {
  if (document.getElementById('gauge-interlinear-style')) return;
  const style = document.createElement('style');
  style.id = 'gauge-interlinear-style';
  style.textContent = interlinearCss;
  (document.head ?? document.documentElement).appendChild(style);
}

function isInputFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable;
}

function buildDelegate(settings: GaugeSettings, gmFetch: FetchLike): BatchTranslateDelegate {
  if (settings.activeTransport === 'builtin') {
    const builtin = new ChromeBuiltinTransport();
    return {
      serviceSignature: builtin.getServiceSignature(),
      translateBatch: async (segments, sourceLang, targetLang, customStylePrompt, signal) => {
        const res = await builtin.translateBatch(
          { segments, sourceLang, targetLang, customStylePrompt },
          signal
        );
        return res.translations;
      },
    };
  }

  const openai = new OpenAICompatibleTransport(settings.openai, { fetchImpl: gmFetch });
  return {
    serviceSignature: openai.getServiceSignature(),
    translateBatch: async (segments, sourceLang, targetLang, customStylePrompt, signal) => {
      const res = await openai.translateBatch(
        { segments, sourceLang, targetLang, customStylePrompt },
        signal
      );
      return res.translations;
    },
  };
}

function mountSettingsDrawer(
  shadow: ShadowRoot,
  getSettings: () => GaugeSettings,
  onSave: (next: GaugeSettings) => void,
  cache: TranslationCache
): () => void {
  let backdrop: HTMLDivElement | null = null;

  const open = () => {
    if (backdrop) return;
    const cfg = getSettings();
    backdrop = document.createElement('div');
    backdrop.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;';

    const card = document.createElement('div');
    card.style.cssText =
      'width:100%;max-width:360px;background:#faf7f2;color:#1c1917;border-radius:12px;border:1px solid #e4ddd0;padding:16px;box-shadow:0 16px 40px rgba(0,0,0,0.28);font-size:13px;';

    const title = document.createElement('div');
    title.textContent = 'Gauge · Userscript 设置';
    title.style.cssText = 'font-weight:600;font-size:15px;margin-bottom:12px;';
    card.appendChild(title);

    const makeField = (labelText: string, inputEl: HTMLElement) => {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'margin-bottom:10px;';
      const lbl = document.createElement('label');
      lbl.textContent = labelText;
      lbl.style.cssText = 'display:block;font-size:12px;color:#57534e;margin-bottom:4px;';
      wrap.appendChild(lbl);
      wrap.appendChild(inputEl);
      card.appendChild(wrap);
    };

    const inputStyle =
      'width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid #ddd6ca;border-radius:6px;background:#fff;color:#1c1917;font-size:12px;';

    const baseUrlInput = document.createElement('input');
    baseUrlInput.type = 'url';
    baseUrlInput.value = cfg.openai.baseUrl;
    baseUrlInput.style.cssText = inputStyle;
    makeField('API Base URL (OpenAI / DeepSeek / OpenRouter / Ollama)', baseUrlInput);

    const apiKeyInput = document.createElement('input');
    apiKeyInput.type = 'password';
    // Never prefill saved credentials into page DOM; leave empty to keep existing secret
    apiKeyInput.value = '';
    apiKeyInput.autocomplete = 'off';
    apiKeyInput.placeholder = cfg.openai.apiKey
      ? '已保存密钥（留空保持不变，输入新值可覆盖）'
      : 'sk-...';
    apiKeyInput.style.cssText = inputStyle;
    makeField('API Key', apiKeyInput);

    let clearExistingKey = false;
    if (cfg.openai.apiKey) {
      const clearRow = document.createElement('label');
      clearRow.style.cssText =
        'display:flex;align-items:center;gap:6px;font-size:11px;color:#78716c;margin:-6px 0 10px 0;cursor:pointer;';
      const clearCheck = document.createElement('input');
      clearCheck.type = 'checkbox';
      clearCheck.onchange = () => {
        clearExistingKey = clearCheck.checked;
      };
      clearRow.append(clearCheck, document.createTextNode('清除已保存的 API Key'));
      card.appendChild(clearRow);
    }

    if (!privateStorageAvailable) {
      const warn = document.createElement('div');
      warn.textContent =
        '提示：当前管理器未开放私密 GM 存储，密钥仅保留在本次页面内存中，不会写入网站 localStorage。';
      warn.style.cssText =
        'font-size:11px;color:#b45309;background:rgba(180,83,9,0.1);padding:6px 8px;border-radius:6px;margin-bottom:10px;';
      card.appendChild(warn);
    }

    const modelInput = document.createElement('input');
    modelInput.type = 'text';
    modelInput.value = cfg.openai.model;
    modelInput.style.cssText = inputStyle;
    makeField('Model', modelInput);

    const langSelect = document.createElement('select');
    langSelect.style.cssText = inputStyle;
    for (const lang of LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = lang.code;
      opt.textContent = `${lang.nativeName} (${lang.name})`;
      if (lang.code === cfg.targetLang) opt.selected = true;
      langSelect.appendChild(opt);
    }
    makeField('目标语言', langSelect);

    const presetSelect = document.createElement('select');
    presetSelect.style.cssText = inputStyle;
    for (const [val, label] of [
      ['hairline', '朱砂细线 (Hairline)'],
      ['muted', '淡墨批注 (Muted)'],
      ['tinted', '暖纸底色 (Tinted)'],
      ['underline', '微虚下线 (Underline)'],
    ] as Array<[TypographyPreset, string]>) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      if (val === cfg.preset) opt.selected = true;
      presetSelect.appendChild(opt);
    }
    makeField('排版风格', presetSelect);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;justify-content:space-between;gap:8px;margin-top:14px;';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.textContent = '清空缓存';
    clearBtn.style.cssText =
      'padding:7px 10px;border-radius:7px;border:1px solid #ddd6ca;background:#fff;color:#57534e;cursor:pointer;font-size:12px;';
    clearBtn.onclick = () => {
      void cache.clear().then(() => {
        clearBtn.textContent = '已清空';
      });
    };

    const rightBtns = document.createElement('div');
    rightBtns.style.cssText = 'display:flex;gap:8px;';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = '取消';
    cancelBtn.style.cssText =
      'padding:7px 12px;border-radius:7px;border:1px solid #ddd6ca;background:#fff;color:#1c1917;cursor:pointer;font-size:12px;';
    cancelBtn.onclick = () => {
      backdrop?.remove();
      backdrop = null;
    };

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.textContent = '保存';
    saveBtn.style.cssText =
      'padding:7px 14px;border-radius:7px;border:none;background:#c84426;color:#fff;cursor:pointer;font-weight:500;font-size:12px;';
    saveBtn.onclick = () => {
      const typedKey = apiKeyInput.value.trim();
      const nextOpenAI = transitionOpenAIConfig(cfg.openai, {
        baseUrl: baseUrlInput.value.trim() || cfg.openai.baseUrl,
        apiKey: clearExistingKey ? '' : typedKey ? typedKey : undefined,
        model: modelInput.value.trim() || cfg.openai.model,
      });
      const updated: GaugeSettings = {
        ...cfg,
        activeTransport: 'openai',
        targetLang: langSelect.value,
        preset: presetSelect.value as TypographyPreset,
        openai: nextOpenAI,
      };
      onSave(updated);
      backdrop?.remove();
      backdrop = null;
    };

    rightBtns.append(cancelBtn, saveBtn);
    actions.append(clearBtn, rightBtns);
    card.appendChild(actions);
    backdrop.appendChild(card);
    shadow.appendChild(backdrop);
  };

  return open;
}

function bootstrap(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if ((window as unknown as Record<string, boolean>).__GAUGE_USERSCRIPT_LOADED__) return;
  (window as unknown as Record<string, boolean>).__GAUGE_USERSCRIPT_LOADED__ = true;

  injectInterlinearStyles();

  let settings = loadUserscriptSettings();
  const gmFetch = createGmFetch();
  const cache = new TranslationCache();

  const translator = new PageTranslator({
    doc: document,
    settings,
    delegate: buildDelegate(settings, gmFetch),
    cache,
    useLocalCache: true,
  });

  // Closed Shadow DOM prevents host page scripts from inspecting UI inputs or controls
  const host = document.createElement('div');
  host.id = 'gauge-userscript-root';
  host.setAttribute('data-gauge-ignore', 'true');
  const shadow = host.attachShadow({ mode: 'closed' });
  (document.body ?? document.documentElement).appendChild(host);

  const openSettings = mountSettingsDrawer(
    shadow,
    () => settings,
    (next) => {
      settings = next;
      saveUserscriptSettings(next);
      translator.updateDelegate(buildDelegate(next, gmFetch));
      translator.updateSettings(next);
    },
    cache
  );

  // Register Userscript menu commands
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Gauge: 翻译此页 / 恢复原文 (Alt+T)', () => translator.toggle());
    GM_registerMenuCommand('Gauge: 切换 双语对照 / 仅译文', () => {
      const nextMode: DisplayMode =
        settings.displayMode === 'bilingual' ? 'translated-only' : 'bilingual';
      settings = { ...settings, displayMode: nextMode };
      saveUserscriptSettings(settings);
      translator.setDisplayMode(nextMode);
    });
    GM_registerMenuCommand('Gauge: 打开设置', openSettings);
  }

  // Alt+T keyboard shortcut (trusted user gesture only, input-safe)
  window.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyT') {
        if (isInputFocused()) return;
        e.preventDefault();
        translator.toggle();
      }
    },
    true
  );

  // Mobile coarse-pointer touchscreens ONLY: render dismissible translucent pill
  const isTouch =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  if (isTouch && settings.showMobilePill) {
    const pill = document.createElement('div');
    pill.style.cssText =
      'position:fixed;right:14px;bottom:max(18px,env(safe-area-inset-bottom,18px));z-index:2147483646;display:flex;align-items:center;gap:6px;padding:6px 10px;border-radius:9999px;background:rgba(28,25,23,0.86);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);color:#faf7f2;border:1px solid rgba(250,247,242,0.16);box-shadow:0 6px 24px rgba(0,0,0,0.22);font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:13px;touch-action:manipulation;';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.style.cssText =
      'border:none;background:transparent;color:#faf7f2;font-weight:500;font-size:13px;padding:4px 6px;cursor:pointer;';
    toggleBtn.onclick = () => {
      if (!settings.openai.apiKey && settings.activeTransport === 'openai' && !settings.openai.baseUrl.includes('localhost')) {
        openSettings();
        return;
      }
      translator.toggle();
    };

    const cfgBtn = document.createElement('button');
    cfgBtn.type = 'button';
    cfgBtn.textContent = '⚙';
    cfgBtn.setAttribute('aria-label', 'Settings');
    cfgBtn.style.cssText =
      'border:none;border-left:1px solid rgba(250,247,242,0.2);background:transparent;color:#d6d3d1;font-size:13px;padding:4px 6px 4px 8px;cursor:pointer;';
    cfgBtn.onclick = openSettings;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Hide');
    closeBtn.style.cssText =
      'border:none;background:transparent;color:#a8a29e;font-size:15px;padding:4px;cursor:pointer;';
    closeBtn.onclick = () => pill.remove();

    pill.append(toggleBtn, cfgBtn, closeBtn);
    shadow.appendChild(pill);

    translator.onStateChange((state) => {
      toggleBtn.textContent = state.translating
        ? `翻译中 ${state.completedBlocks}/${state.totalBlocks}`
        : state.active
          ? '● 复原'
          : '双语翻译';
    });
  }
}

bootstrap();
