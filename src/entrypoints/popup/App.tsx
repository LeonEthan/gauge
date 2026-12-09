import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Database,
  FileText,
  Languages,
  RotateCcw,
  Settings,
  ShieldAlert,
} from 'lucide-react';
import { BrandMark } from '../../components/BrandMark';
import { LANGUAGES, SOURCE_AUTO } from '../../core/languages';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../../core/settings';
import type { RuntimeMessage, RuntimeResponse } from '../../core/protocol/messages';
import type {
  DisplayMode,
  InklineSettings,
  PageTranslationState,
  TransportStatus,
  TypographyPreset,
} from '../../core/types';
import { ChromeBuiltinTransport } from '../../core/transports/builtin-transport';

const PROTECTED_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'about:',
  'moz-extension://',
  'safari-web-extension://',
  'view-source:',
  'https://chrome.google.com/webstore',
  'https://chromewebstore.google.com',
  'https://addons.mozilla.org',
];

function isProtectedUrl(url?: string): boolean {
  if (!url) return true;
  if (!url.startsWith('http://') && !url.startsWith('https://')) return true;
  return PROTECTED_PREFIXES.some((prefix) => url.startsWith(prefix));
}

const PRESETS: Array<{ id: TypographyPreset; label: string }> = [
  { id: 'hairline', label: '朱砂细线' },
  { id: 'muted', label: '淡墨批注' },
  { id: 'tinted', label: '暖纸底色' },
  { id: 'underline', label: '微虚下线' },
];

export const PopupApp: React.FC = () => {
  const [settings, setSettings] = useState<InklineSettings>(DEFAULT_SETTINGS);
  const [pageState, setPageState] = useState<PageTranslationState | null>(null);
  const [transportStatus, setTransportStatus] = useState<TransportStatus | null>(null);
  const [tabId, setTabId] = useState<number | null>(null);
  const [protectedPage, setProtectedPage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const sendToTab = useCallback(
    async (id: number, msg: RuntimeMessage): Promise<PageTranslationState | null> => {
      try {
        const res = (await chrome.tabs.sendMessage(id, msg)) as RuntimeResponse;
        if (res && res.ok && 'state' in res && res.state) {
          return res.state;
        }
      } catch {
        return null;
      }
      return null;
    },
    []
  );

  const refreshTransportStatus = useCallback(async (cfg: InklineSettings) => {
    if (cfg.activeTransport === 'builtin') {
      const builtin = new ChromeBuiltinTransport();
      const status = await builtin.checkStatus(cfg.sourceLang, cfg.targetLang);
      setTransportStatus(status);
      return;
    }
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'GET_TRANSPORT_STATUS',
      } satisfies RuntimeMessage)) as RuntimeResponse;
      if (res && res.ok && 'status' in res) {
        setTransportStatus(res.status);
      }
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const init = async () => {
      const loaded = await loadSettings();
      if (!mounted) return;
      setSettings(loaded);
      void refreshTransportStatus(loaded);

      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!mounted) return;
        if (!tab?.id || isProtectedUrl(tab.url)) {
          setProtectedPage(true);
          return;
        }
        setTabId(tab.id);
        const state = await sendToTab(tab.id, { type: 'GET_PAGE_STATE' });
        if (!mounted) return;
        if (!state) {
          setProtectedPage(true);
        } else {
          setPageState(state);
        }
      } catch {
        if (mounted) setProtectedPage(true);
      }
    };
    void init();
    return () => {
      mounted = false;
    };
  }, [refreshTransportStatus, sendToTab]);

  // Live progress polling while translating
  useEffect(() => {
    if (!tabId || !pageState?.active) return;
    const timer = setInterval(async () => {
      const state = await sendToTab(tabId, { type: 'GET_PAGE_STATE' });
      if (state) setPageState(state);
    }, 500);
    return () => clearInterval(timer);
  }, [tabId, pageState?.active, sendToTab]);

  const handleToggleTranslate = async () => {
    if (!tabId || protectedPage) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = await sendToTab(tabId, { type: 'TOGGLE_TRANSLATION' });
      if (next) setPageState(next);
      else setErrorMsg('无法连接到当前页面，请刷新页面后重试。');
    } finally {
      setBusy(false);
    }
  };

  const handleLanguageChange = async (sourceLang: string, targetLang: string) => {
    const updated = await saveSettings({ sourceLang, targetLang });
    setSettings(updated);
    void refreshTransportStatus(updated);
    if (tabId && !protectedPage) {
      const next = await sendToTab(tabId, {
        type: 'SET_LANGUAGES',
        sourceLang,
        targetLang,
      });
      if (next) setPageState(next);
    }
  };

  const handleDisplayMode = async (mode: DisplayMode) => {
    const updated = await saveSettings({ displayMode: mode });
    setSettings(updated);
    if (tabId && !protectedPage) {
      const next = await sendToTab(tabId, { type: 'SET_DISPLAY_MODE', mode });
      if (next) setPageState(next);
    }
  };

  const handlePreset = async (preset: TypographyPreset) => {
    const updated = await saveSettings({ preset });
    setSettings(updated);
    if (tabId && !protectedPage) {
      const next = await sendToTab(tabId, { type: 'SET_PRESET', preset });
      if (next) setPageState(next);
    }
  };

  const handleMainContentOnly = async (value: boolean) => {
    const updated = await saveSettings({ mainContentOnly: value });
    setSettings(updated);
    if (tabId && !protectedPage) {
      const next = await sendToTab(tabId, { type: 'SET_MAIN_CONTENT_ONLY', value });
      if (next) setPageState(next);
    }
  };

  const openOptions = () => {
    if (chrome.runtime.openOptionsPage) {
      void chrome.runtime.openOptionsPage();
    } else {
      window.open(chrome.runtime.getURL('options.html'), '_blank');
    }
  };

  const isActive = pageState?.active ?? false;
  const total = pageState?.totalBlocks ?? 0;
  const completed = pageState?.completedBlocks ?? 0;
  const cacheHits = pageState?.cacheHits ?? 0;
  const progressPct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;

  return (
    <div
      className="w-[320px] p-3.5 select-none space-y-3"
      style={{ backgroundColor: 'var(--paper)', color: 'var(--ink)' }}
    >
      {/* Header: Brand mark + Engine status badge + Settings */}
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <BrandMark size={24} className="shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-editorial font-semibold text-[15px] tracking-tight">
                Inkline
              </span>
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                墨线
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={openOptions}
            title={transportStatus?.detail ?? '点击配置翻译引擎'}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[11px] border max-w-[148px] truncate cursor-pointer"
            style={{
              backgroundColor: 'var(--paper-elevated)',
              borderColor: 'var(--hairline)',
              color: 'var(--ink-secondary)',
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: transportStatus?.ready ? 'var(--ok)' : 'var(--warn)',
              }}
            />
            <span className="truncate">
              {transportStatus?.label ?? settings.activeTransport}
            </span>
          </button>

          <button
            type="button"
            onClick={openOptions}
            aria-label="打开设置"
            className="p-1.5 rounded-md border cursor-pointer transition-colors"
            style={{
              backgroundColor: 'var(--paper-elevated)',
              borderColor: 'var(--hairline)',
              color: 'var(--ink-secondary)',
            }}
          >
            <Settings size={14} />
          </button>
        </div>
      </header>

      {/* Protected Page Notice */}
      {protectedPage ? (
        <div
          className="ink-card p-3.5 text-xs space-y-2"
          style={{ color: 'var(--ink-secondary)' }}
        >
          <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--ink)' }}>
            <ShieldAlert size={15} style={{ color: 'var(--vermilion)' }} />
            <span>当前页面受浏览器保护</span>
          </div>
          <p className="m-0 leading-relaxed opacity-85">
            浏览器内置页（如 chrome://、about:、扩展商店或空白页）不允许注入翻译脚本。请切换到普通网页后使用。
          </p>
          <button
            type="button"
            onClick={openOptions}
            className="ink-btn-secondary w-full py-1.5 text-xs"
          >
            打开引擎与排版设置
          </button>
        </div>
      ) : (
        <>
          {/* Language Pair Bar */}
          <div className="ink-card p-2 flex items-center gap-1.5">
            <select
              aria-label="源语言"
              value={settings.sourceLang}
              onChange={(e) => void handleLanguageChange(e.target.value, settings.targetLang)}
              className="ink-input flex-1 text-xs py-1.5 px-2 min-w-0"
            >
              <option value={SOURCE_AUTO}>自动检测</option>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.nativeName}
                </option>
              ))}
            </select>

            <ArrowRight size={13} className="shrink-0" style={{ color: 'var(--ink-muted)' }} />

            <select
              aria-label="目标语言"
              value={settings.targetLang}
              onChange={(e) => void handleLanguageChange(settings.sourceLang, e.target.value)}
              className="ink-input flex-1 text-xs py-1.5 px-2 min-w-0"
            >
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.nativeName}
                </option>
              ))}
            </select>
          </div>

          {/* Primary Action Button + Live Progress & Cache Hits */}
          <div className="space-y-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleToggleTranslate()}
              className={
                isActive
                  ? 'ink-btn-secondary w-full py-2.5 px-3 flex items-center justify-between text-[13px]'
                  : 'ink-btn-primary w-full py-2.5 px-3 flex items-center justify-between text-[13px]'
              }
            >
              <span className="inline-flex items-center gap-2">
                {isActive ? <RotateCcw size={15} /> : <Languages size={15} />}
                <span>{isActive ? '恢复原文' : '翻译此页'}</span>
              </span>
              <kbd
                className="text-[10px] px-1.5 py-0.5 rounded font-mono"
                style={{
                  backgroundColor: isActive
                    ? 'var(--paper-subtle)'
                    : 'rgba(255,255,255,0.18)',
                  color: isActive ? 'var(--ink-muted)' : '#ffffff',
                }}
              >
                Alt+T
              </kbd>
            </button>

            {isActive && (
              <div className="ink-card px-2.5 py-2 space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    {pageState?.translating
                      ? `正在翻译 ${completed}/${total} 段`
                      : `已完成 ${completed}/${total} 段`}
                  </span>
                  <span
                    className="inline-flex items-center gap-1"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    <Database size={11} />
                    缓存命中 {cacheHits}
                  </span>
                </div>
                <div
                  className="h-1 rounded-full overflow-hidden"
                  style={{ backgroundColor: 'var(--paper-subtle)' }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-200"
                    style={{
                      width: `${progressPct}%`,
                      backgroundColor: 'var(--vermilion)',
                    }}
                  />
                </div>
                {pageState?.lastError && (
                  <p className="m-0 text-[11px] leading-snug" style={{ color: 'var(--danger)' }}>
                    {pageState.lastError}
                  </p>
                )}
              </div>
            )}

            {errorMsg && (
              <p className="m-0 text-[11px]" style={{ color: 'var(--danger)' }}>
                {errorMsg}
              </p>
            )}
          </div>

          {/* Display Mode Segmented Control */}
          <div
            className="grid grid-cols-2 p-1 rounded-lg border text-xs"
            style={{
              backgroundColor: 'var(--paper-subtle)',
              borderColor: 'var(--hairline)',
            }}
          >
            {(
              [
                { id: 'bilingual', label: '双语对照' },
                { id: 'translated-only', label: '仅译文' },
              ] as const
            ).map((opt) => {
              const selected = settings.displayMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => void handleDisplayMode(opt.id)}
                  className="py-1.5 rounded-md cursor-pointer transition-all"
                  style={{
                    backgroundColor: selected ? 'var(--paper-elevated)' : 'transparent',
                    color: selected ? 'var(--ink)' : 'var(--ink-muted)',
                    fontWeight: selected ? 600 : 400,
                    boxShadow: selected ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* 4 Typography Preset Quick Switchers */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              译文排版风格
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {PRESETS.map((p) => {
                const active = settings.preset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void handlePreset(p.id)}
                    className="px-2.5 py-1.5 rounded-md border text-xs text-left flex items-center gap-2 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: active
                        ? 'var(--vermilion-soft)'
                        : 'var(--paper-elevated)',
                      borderColor: active ? 'var(--vermilion)' : 'var(--hairline)',
                      color: active ? 'var(--vermilion)' : 'var(--ink-secondary)',
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    <span
                      className="w-1.5 h-3 rounded-full shrink-0"
                      style={{
                        backgroundColor: active ? 'var(--vermilion)' : 'var(--hairline)',
                      }}
                    />
                    <span>{p.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Main Content Only Toggle */}
          <label
            className="ink-card px-3 py-2 flex items-center justify-between cursor-pointer"
          >
            <span className="inline-flex items-center gap-2 text-xs">
              <FileText size={14} style={{ color: 'var(--ink-muted)' }} />
              <span>仅翻译正文区域</span>
            </span>
            <input
              type="checkbox"
              checked={settings.mainContentOnly}
              onChange={(e) => void handleMainContentOnly(e.target.checked)}
              className="accent-[#c84426] w-3.5 h-3.5 cursor-pointer"
            />
          </label>
        </>
      )}
    </div>
  );
};
