import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardCopy,
  Cpu,
  Database,
  Eye,
  EyeOff,
  FileJson,
  KeyRound,
  LogIn,
  LogOut,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { BrandMark } from '../../components/BrandMark';
import { PresetPreview } from '../../components/PresetPreview';
import { LANGUAGES, SOURCE_AUTO } from '../../core/languages';
import {
  DEFAULT_SETTINGS,
  getUrlOrigin,
  isRemoteTranslationActive,
  loadSettings,
  OPENAI_PRESETS,
  OPENROUTER_MODELS,
  parseOpenAIJsonImport,
  saveSettings,
  transitionOpenAIConfig,
} from '../../core/settings';
import type { RuntimeMessage, RuntimeResponse } from '../../core/protocol/messages';
import { ChromeBuiltinTransport } from '../../core/transports/builtin-transport';
import { detectRuntimeCapabilities } from '../../core/transports/factory';
import type {
  BuiltinAvailability,
  CacheStats,
  ConnectionTestResult,
  GaugeSettings,
  LocalCliPreset,
  TransportId,
} from '../../core/types';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const AVAILABILITY_META: Record<
  BuiltinAvailability,
  { label: string; color: string; bg: string }
> = {
  available: { label: 'available · 立即可用', color: 'var(--ok)', bg: 'rgba(46,125,82,0.12)' },
  downloadable: {
    label: 'downloadable · 首次自动下载',
    color: 'var(--warn)',
    bg: 'rgba(180,83,9,0.12)',
  },
  downloading: {
    label: 'downloading · 下载中',
    color: 'var(--warn)',
    bg: 'rgba(180,83,9,0.12)',
  },
  unavailable: {
    label: 'unavailable · 当前不可用',
    color: 'var(--ink-muted)',
    bg: 'var(--paper-subtle)',
  },
};

export const OptionsApp: React.FC = () => {
  const [settings, setSettings] = useState<GaugeSettings>(DEFAULT_SETTINGS);
  const [savedNotice, setSavedNotice] = useState(false);
  const [builtinAvailability, setBuiltinAvailability] =
    useState<BuiltinAvailability>('unavailable');
  const [cacheStats, setCacheStats] = useState<CacheStats>({
    entryCount: 0,
    totalBytes: 0,
    oldestEntryAt: null,
  });
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [showJsonImport, setShowJsonImport] = useState(false);
  const [jsonInput, setJsonInput] = useState('');
  const [jsonFeedback, setJsonFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [installOs, setInstallOs] = useState<'unix' | 'windows'>('unix');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [savedOrigin, setSavedOrigin] = useState<string | null>(null);
  const [originClearedNotice, setOriginClearedNotice] = useState(false);

  const caps = useMemo(() => detectRuntimeCapabilities(), []);
  const isFirefox = useMemo(
    () => typeof navigator !== 'undefined' && /Firefox/i.test(navigator.userAgent || ''),
    []
  );

  const refreshBuiltin = useCallback(async (src: string, tgt: string) => {
    const t = new ChromeBuiltinTransport();
    const avail = await t.checkAvailability(src, tgt);
    setBuiltinAvailability(avail);
  }, []);

  const refreshCacheStats = useCallback(async () => {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'GET_CACHE_STATS',
      } satisfies RuntimeMessage)) as RuntimeResponse;
      if (res && res.ok && 'cacheStats' in res) {
        setCacheStats(res.cacheStats);
      }
    } catch {
      // Fallback when opened outside extension background
    }
  }, []);

  useEffect(() => {
    const refreshVisibleCacheStats = () => {
      if (document.visibilityState === 'visible') {
        void refreshCacheStats();
      }
    };

    void (async () => {
      const loaded = await loadSettings();
      setSettings(loaded);
      setSavedOrigin(getUrlOrigin(loaded.openai.baseUrl));
      void refreshBuiltin(loaded.sourceLang, loaded.targetLang);
    })();
    void refreshCacheStats();
    document.addEventListener('visibilitychange', refreshVisibleCacheStats);
    return () => document.removeEventListener('visibilitychange', refreshVisibleCacheStats);
  }, [refreshBuiltin, refreshCacheStats]);

  const persist = async (patch: Partial<GaugeSettings>) => {
    const updated = await saveSettings(patch);
    setSettings(updated);
    setSavedOrigin(getUrlOrigin(updated.openai.baseUrl));
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1400);
    if (patch.sourceLang || patch.targetLang) {
      void refreshBuiltin(updated.sourceLang, updated.targetLang);
    }
  };

  const handleGrantFirefoxConsent = async () => {
    const perms = chrome.permissions as unknown as {
      request?: (p: Record<string, unknown>) => Promise<boolean>;
    };
    if (typeof perms?.request === 'function') {
      try {
        const ok = await perms.request({ data_collection: ['websiteContent'] });
        if (!ok) return;
      } catch {
        // Firefox 128-139 without built-in data_collection API: fall back to explicit setting consent
      }
    }
    await persist({ remoteDataConsent: true });
  };

  const handleOAuthLogin = async () => {
    setOauthBusy(true);
    setOauthError(null);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'OAUTH_LOGIN_OPENROUTER',
      } satisfies RuntimeMessage)) as RuntimeResponse;
      if (res && res.ok) {
        const reloaded = await loadSettings();
        setSettings(reloaded);
      } else {
        setOauthError(!res.ok ? res.error : 'OAuth 登录失败');
      }
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : String(err));
    } finally {
      setOauthBusy(false);
    }
  };

  const handleOAuthLogout = async () => {
    await chrome.runtime.sendMessage({
      type: 'OAUTH_LOGOUT_OPENROUTER',
    } satisfies RuntimeMessage);
    const reloaded = await loadSettings();
    setSettings(reloaded);
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      if (settings.activeTransport === 'builtin') {
        const t = new ChromeBuiltinTransport();
        const res = await t.testConnection(settings.targetLang);
        setTestResult(res);
      } else {
        const res = (await chrome.runtime.sendMessage({
          type: 'TEST_CONNECTION',
          transportId: settings.activeTransport,
          targetLang: settings.targetLang,
        } satisfies RuntimeMessage)) as RuntimeResponse;
        if (res && res.ok && 'testResult' in res) {
          setTestResult(res.testResult);
        } else if (!res.ok) {
          setTestResult({
            ok: false,
            latencyMs: 0,
            sampleOriginal: '',
            error: res.error,
            serviceSignature: settings.activeTransport,
          });
        }
      }
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        sampleOriginal: '',
        error: err instanceof Error ? err.message : String(err),
        serviceSignature: settings.activeTransport,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleJsonImport = async () => {
    const parsed = parseOpenAIJsonImport(jsonInput, settings.openai);
    if (!parsed.ok) {
      setJsonFeedback({ ok: false, msg: parsed.error });
      return;
    }
    await persist({ openai: parsed.config });
    setJsonFeedback({ ok: true, msg: 'JSON 配置校验通过并已导入。' });
    setJsonInput('');
  };

  const handleClearCache = async () => {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'CLEAR_CACHE',
      } satisfies RuntimeMessage)) as RuntimeResponse;
      if (res && res.ok && 'cacheStats' in res) {
        setCacheStats(res.cacheStats);
      }
    } catch {
      // Ignore
    }
  };

  const extensionId =
    typeof chrome !== 'undefined' && chrome.runtime?.id
      ? chrome.runtime.id
      : '<YOUR_EXTENSION_ID>';

  const installCommand =
    installOs === 'unix'
      ? `bash scripts/install-native-host.sh --extension-id ${extensionId}`
      : `powershell -ExecutionPolicy Bypass -File scripts\\install-native-host.ps1 -ExtensionId ${extensionId}`;

  const copyInstallCommand = async () => {
    await navigator.clipboard.writeText(installCommand);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1600);
  };

  const engineCards: Array<{
    id: TransportId;
    title: string;
    subtitle: string;
    icon: React.ReactNode;
    hidden?: boolean;
  }> = [
    {
      id: 'oauth',
      title: 'OAuth 2.0 PKCE',
      subtitle: 'OpenRouter 一键登录',
      icon: <KeyRound size={16} />,
    },
    {
      id: 'native',
      title: 'Local CLI Agent',
      subtitle: '复用本机 claude / codex / gemini',
      icon: <Terminal size={16} />,
      hidden: caps.isMobile, // Mobile auto-hides Local CLI Agent option
    },
    {
      id: 'builtin',
      title: 'Chrome 端侧翻译',
      subtitle: '零配置免费兜底',
      icon: <Cpu size={16} />,
    },
    {
      id: 'openai',
      title: 'OpenAI-Compatible',
      subtitle: 'BYOK / DeepSeek / Ollama / LM Studio',
      icon: <Server size={16} />,
    },
  ];

  const availMeta = AVAILABILITY_META[builtinAvailability];

  return (
    <div
      className="min-h-screen py-10 px-4"
      style={{ backgroundColor: 'var(--paper)', color: 'var(--ink)' }}
    >
      <div className="max-w-[740px] mx-auto space-y-8">
        {/* Editorial Header */}
        <header
          className="flex items-center justify-between pb-5 border-b"
          style={{ borderColor: 'var(--hairline)' }}
        >
          <div className="flex items-center gap-3">
            <BrandMark size={36} />
            <div>
              <h1 className="font-editorial text-xl font-semibold m-0 tracking-tight">
                Gauge · 双语网页翻译
              </h1>
              <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                Apache-2.0 净室实现 · 零遥测 · 无中转服务器 · 浏览器直连所选服务
              </p>
            </div>
          </div>

          {savedNotice && (
            <span
              className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full"
              style={{
                backgroundColor: 'rgba(46,125,82,0.12)',
                color: 'var(--ok)',
              }}
            >
              <Check size={13} /> 已保存
            </span>
          )}
        </header>

        {/* Section 1: Pluggable Translation Engine */}
        <section className="space-y-4">
          <div>
            <h2 className="font-editorial text-base font-semibold m-0">
              1. 翻译引擎与鉴权（TranslationTransport）
            </h2>
            <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
              所有网页文本仅从浏览器直连你所选的服务或本机进程，绝不经过第三方中转。
            </p>
          </div>

          <div
            className={`grid gap-2.5 ${
              caps.isMobile ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2'
            }`}
          >
            {engineCards
              .filter((c) => !c.hidden)
              .map((card) => {
                const active = settings.activeTransport === card.id;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => {
                      setTestResult(null);
                      void persist({ activeTransport: card.id });
                    }}
                    className="p-3.5 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-3"
                    style={{
                      backgroundColor: active
                        ? 'var(--vermilion-soft)'
                        : 'var(--paper-elevated)',
                      borderColor: active ? 'var(--vermilion)' : 'var(--hairline)',
                    }}
                  >
                    <div
                      className="p-2 rounded-lg shrink-0"
                      style={{
                        backgroundColor: active ? 'var(--vermilion)' : 'var(--paper-subtle)',
                        color: active ? '#ffffff' : 'var(--ink-secondary)',
                      }}
                    >
                      {card.icon}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold">{card.title}</div>
                      <div
                        className="text-xs mt-0.5 truncate"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {card.subtitle}
                      </div>
                    </div>
                  </button>
                );
              })}
          </div>

          {/* Active Engine Detail Panel */}
          <div className="ink-card p-5 space-y-4">
            {/* Engine A: OAuth 2.0 PKCE */}
            {settings.activeTransport === 'oauth' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold">OpenRouter OAuth 2.0 PKCE (S256)</div>
                    <div className="text-xs mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                      RFC 7636 浏览器内授权，凭证仅保存在本地 chrome.storage.local。
                    </div>
                  </div>
                  {settings.oauth.apiKey ? (
                    <button
                      type="button"
                      onClick={() => void handleOAuthLogout()}
                      className="ink-btn-secondary px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
                    >
                      <LogOut size={14} /> 断开连接
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={oauthBusy || !caps.supportsOAuth}
                      onClick={() => void handleOAuthLogin()}
                      className="ink-btn-primary px-4 py-2 text-xs inline-flex items-center gap-1.5"
                    >
                      <LogIn size={14} />
                      {oauthBusy ? '授权中…' : '一键登录 OpenRouter'}
                    </button>
                  )}
                </div>

                {!caps.supportsOAuth && (
                  <div
                    className="p-3 rounded-lg text-xs border"
                    style={{
                      backgroundColor: 'var(--paper-subtle)',
                      borderColor: 'var(--hairline)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    当前浏览器运行时未开放 <code>chrome.identity.launchWebAuthFlow</code>。你可以切换至 OpenAI-Compatible（手动填入 OpenRouter API Key）或 Chrome 端侧翻译。
                  </div>
                )}

                {settings.oauth.apiKey && (
                  <div
                    className="p-3 rounded-lg text-xs flex items-center justify-between"
                    style={{ backgroundColor: 'rgba(46,125,82,0.1)', color: 'var(--ok)' }}
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <CheckCircle2 size={14} /> 已连接 OpenRouter（Key 尾号 …
                      {settings.oauth.apiKey.slice(-6)}）
                    </span>
                    {settings.oauth.connectedAt && (
                      <span className="opacity-75">
                        {new Date(settings.oauth.connectedAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                )}

                {oauthError && (
                  <p className="m-0 text-xs" style={{ color: 'var(--danger)' }}>
                    {oauthError}
                  </p>
                )}

                <div className="space-y-1.5">
                  <label className="text-xs font-medium block">翻译模型</label>
                  <select
                    value={settings.oauth.model}
                    onChange={(e) =>
                      void persist({
                        oauth: { ...settings.oauth, model: e.target.value },
                      })
                    }
                    className="ink-input w-full px-3 py-2 text-xs"
                  >
                    {OPENROUTER_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({m.id})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Engine B: Local CLI Agent Bridge */}
            {settings.activeTransport === 'native' && !caps.isMobile && (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold">桌面 Local CLI Agent Bridge</div>
                    <div className="text-xs mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                      通过 Native Messaging 复用本机已登录的 CLI 工具，无需额外 API 账单。
                    </div>
                  </div>
                  <span
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] shrink-0"
                    style={{
                      backgroundColor: 'rgba(46,125,82,0.1)',
                      color: 'var(--ok)',
                    }}
                  >
                    <ShieldCheck size={13} /> 无工具只读隔离
                  </span>
                </div>

                {/* Preset Selector */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'claude', label: 'Claude Code', flag: '--tools ""' },
                      { id: 'codex', label: 'Codex CLI', flag: '--sandbox read-only' },
                      { id: 'gemini', label: 'Gemini CLI', flag: '--sandbox plan' },
                      { id: 'custom', label: '自定义可执行文件', flag: 'stdin-only' },
                    ] as Array<{ id: LocalCliPreset; label: string; flag: string }>
                  ).map((item) => {
                    const active = settings.native.preset === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() =>
                          void persist({
                            native: { ...settings.native, preset: item.id },
                          })
                        }
                        className="p-2.5 rounded-lg border text-left cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--vermilion-soft)' : 'var(--paper)',
                          borderColor: active ? 'var(--vermilion)' : 'var(--hairline)',
                        }}
                      >
                        <div className="text-xs font-semibold">{item.label}</div>
                        <div
                          className="text-[10px] font-mono mt-0.5 truncate"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {item.flag}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {settings.native.preset === 'custom' && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium block">
                      可执行文件绝对路径（禁止 shell 包装器）
                    </label>
                    <input
                      type="text"
                      placeholder="/usr/local/bin/my-translator-cli"
                      value={settings.native.customBinaryPath}
                      onChange={(e) =>
                        void persist({
                          native: { ...settings.native, customBinaryPath: e.target.value },
                        })
                      }
                      className="ink-input w-full px-3 py-2 text-xs font-mono"
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-xs font-medium block">
                    可选模型覆盖（留空使用 CLI 默认模型）
                  </label>
                  <input
                    type="text"
                    placeholder="例如 claude-3-5-haiku-latest / o4-mini / gemini-2.5-flash"
                    value={settings.native.model}
                    onChange={(e) =>
                      void persist({
                        native: { ...settings.native, model: e.target.value },
                      })
                    }
                    className="ink-input w-full px-3 py-2 text-xs font-mono"
                  />
                </div>

                {/* One-Click Copy Bridge Installer */}
                <div
                  className="p-3.5 rounded-lg border space-y-2.5"
                  style={{
                    backgroundColor: 'var(--paper)',
                    borderColor: 'var(--hairline)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">一键注册 Native Messaging Host</span>
                    <div className="inline-flex rounded border text-[11px] overflow-hidden" style={{ borderColor: 'var(--hairline)' }}>
                      <button
                        type="button"
                        onClick={() => setInstallOs('unix')}
                        className="px-2 py-0.5 cursor-pointer"
                        style={{
                          backgroundColor:
                            installOs === 'unix' ? 'var(--paper-elevated)' : 'transparent',
                        }}
                      >
                        macOS / Linux
                      </button>
                      <button
                        type="button"
                        onClick={() => setInstallOs('windows')}
                        className="px-2 py-0.5 cursor-pointer"
                        style={{
                          backgroundColor:
                            installOs === 'windows' ? 'var(--paper-elevated)' : 'transparent',
                        }}
                      >
                        Windows
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <code
                      className="flex-1 text-[11px] font-mono px-2.5 py-2 rounded overflow-x-auto whitespace-nowrap"
                      style={{ backgroundColor: 'var(--paper-subtle)' }}
                    >
                      {installCommand}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyInstallCommand()}
                      className="ink-btn-secondary px-2.5 py-2 text-xs inline-flex items-center gap-1 shrink-0"
                    >
                      {copiedCmd ? <Check size={13} /> : <ClipboardCopy size={13} />}
                      {copiedCmd ? '已复制' : '复制'}
                    </button>
                  </div>
                  <p className="m-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    安全保障：强制 <code>shell: false</code>、独立空临时工作目录、最小化环境变量白名单、网页文本仅经 <code>stdin</code> + 随机 Nonce 围栏传入，且对 Claude Code 启用 <code>--tools "" --strict-mcp-config --disable-slash-commands</code>、对 Codex 启用 <code>--sandbox read-only --ephemeral --ignore-user-config</code>。自定义可执行文件由用户自行承担信任边界。
                  </p>
                </div>
              </div>
            )}

            {/* Engine C: Chrome Built-in On-Device Translator */}
            {settings.activeTransport === 'builtin' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold">
                      Chrome Built-in On-Device Translator API
                    </div>
                    <div className="text-xs mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                      完全离线端侧推理，零 API 费用；内置行内占位符切分与回拼以保真排版。
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className="text-xs px-2.5 py-1 rounded-full font-medium"
                      style={{ color: availMeta.color, backgroundColor: availMeta.bg }}
                    >
                      {availMeta.label}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void refreshBuiltin(settings.sourceLang, settings.targetLang)
                      }
                      className="ink-btn-secondary p-1.5"
                      title="刷新端侧可用性"
                    >
                      <RefreshCw size={13} />
                    </button>
                  </div>
                </div>
                <p className="m-0 text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  需使用支持 W3C <code>Translator</code> 与 <code>LanguageDetector</code> API 的桌面 Chrome（138+）。若显示 <code>unavailable</code>，建议切换至 OpenRouter OAuth、Local CLI Agent 或 OpenAI-Compatible。
                </p>
              </div>
            )}

            {/* Engine D: OpenAI-Compatible BYOK / Local Models */}
            {settings.activeTransport === 'openai' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {OPENAI_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          const prevOrigin = getUrlOrigin(settings.openai.baseUrl);
                          const nextConfig = transitionOpenAIConfig(settings.openai, {
                            baseUrl: preset.baseUrl,
                            model: preset.model,
                          });
                          const nextOrigin = getUrlOrigin(nextConfig.baseUrl);
                          if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin && settings.openai.apiKey) {
                            setOriginClearedNotice(true);
                            setTimeout(() => setOriginClearedNotice(false), 3500);
                          }
                          void persist({ openai: nextConfig });
                        }}
                        className="ink-btn-secondary px-2.5 py-1 text-xs"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowJsonImport(!showJsonImport);
                      setJsonFeedback(null);
                    }}
                    className="ink-btn-secondary px-2.5 py-1 text-xs inline-flex items-center gap-1.5"
                  >
                    <FileJson size={13} /> JSON 粘贴导入
                  </button>
                </div>

                {showJsonImport && (
                  <div
                    className="p-3 rounded-lg border space-y-2"
                    style={{
                      backgroundColor: 'var(--paper)',
                      borderColor: 'var(--hairline)',
                    }}
                  >
                    <textarea
                      rows={4}
                      value={jsonInput}
                      onChange={(e) => setJsonInput(e.target.value)}
                      placeholder='{"baseUrl": "https://api.deepseek.com/v1", "apiKey": "sk-...", "model": "deepseek-chat"}'
                      className="ink-input w-full p-2.5 text-xs font-mono"
                    />
                    <div className="flex items-center justify-between gap-2">
                      {jsonFeedback ? (
                        <span
                          className="text-xs"
                          style={{
                            color: jsonFeedback.ok ? 'var(--ok)' : 'var(--danger)',
                          }}
                        >
                          {jsonFeedback.msg}
                        </span>
                      ) : (
                        <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          支持 Zod 严格校验及 base_url / api_key 别名
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleJsonImport()}
                        className="ink-btn-primary px-3 py-1.5 text-xs"
                      >
                        校验并导入
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1 sm:col-span-2">
                    <label className="text-xs font-medium block">Base URL</label>
                    <input
                      type="url"
                      value={settings.openai.baseUrl}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          openai: { ...s.openai, baseUrl: e.target.value },
                        }))
                      }
                      onBlur={() => {
                        const nextOrigin = getUrlOrigin(settings.openai.baseUrl);
                        if (savedOrigin && nextOrigin && savedOrigin !== nextOrigin) {
                          const cleared = {
                            ...settings.openai,
                            apiKey: '',
                            headers: {},
                          };
                          if (settings.openai.apiKey) {
                            setOriginClearedNotice(true);
                            setTimeout(() => setOriginClearedNotice(false), 3500);
                          }
                          void persist({ openai: cleared });
                        } else {
                          void persist({ openai: settings.openai });
                        }
                      }}
                      placeholder="https://api.openai.com/v1"
                      className="ink-input w-full px-3 py-2 text-xs font-mono"
                    />
                    {originClearedNotice && (
                      <p className="m-0 text-[11px]" style={{ color: 'var(--warn)' }}>
                        检测到 API 域名来源变更，已自动清空旧服务商的 API Key 与自定义 Headers 以防密钥泄漏。
                      </p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium block">
                      API Key（本地 Ollama / LM Studio 可留空）
                    </label>
                    <div className="relative">
                      <input
                        type={showApiKey ? 'text' : 'password'}
                        value={settings.openai.apiKey}
                        onChange={(e) =>
                          setSettings((s) => ({
                            ...s,
                            openai: { ...s.openai, apiKey: e.target.value },
                          }))
                        }
                        onBlur={() => void persist({ openai: settings.openai })}
                        placeholder="sk-..."
                        className="ink-input w-full px-3 py-2 pr-8 text-xs font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setShowApiKey(!showApiKey)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 border-0 bg-transparent cursor-pointer"
                        style={{ color: 'var(--ink-muted)' }}
                        aria-label="显示或隐藏 API Key"
                      >
                        {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium block">Model</label>
                    <input
                      type="text"
                      value={settings.openai.model}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          openai: { ...s.openai, model: e.target.value },
                        }))
                      }
                      onBlur={() => void persist({ openai: settings.openai })}
                      placeholder="gpt-4o-mini"
                      className="ink-input w-full px-3 py-2 text-xs font-mono"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Firefox Optional Website Content Transmission Consent */}
            {isFirefox && isRemoteTranslationActive(settings) && !settings.remoteDataConsent && (
              <div
                className="p-3.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-3"
                style={{
                  backgroundColor: 'rgba(180,83,9,0.08)',
                  borderColor: 'rgba(180,83,9,0.28)',
                }}
              >
                <div className="space-y-0.5 flex-1 min-w-[220px]">
                  <div className="font-semibold" style={{ color: 'var(--warn)' }}>
                    Firefox 远程网页内容传输授权
                  </div>
                  <div style={{ color: 'var(--ink-secondary)' }}>
                    当前所选引擎会将待翻译的网页正文直连发送至外部服务。开启前需确认同意（对应 Firefox 可选 <code>websiteContent</code> 数据权限）。
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleGrantFirefoxConsent()}
                  className="ink-btn-primary px-3 py-1.5 text-xs shrink-0"
                >
                  授权远程传输
                </button>
              </div>
            )}

            {/* Unified Test Connection Bar */}
            <div
              className="pt-4 border-t space-y-3"
              style={{ borderColor: 'var(--hairline)' }}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  验证当前所选引擎连通性与实际译文质量
                </span>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => void handleTestConnection()}
                  className="ink-btn-primary px-4 py-2 text-xs inline-flex items-center gap-1.5"
                >
                  <Sparkles size={13} />
                  {testing ? '测试中…' : '测试连接'}
                </button>
              </div>

              {testResult && (
                <div
                  className="p-3 rounded-lg border text-xs space-y-1.5"
                  style={{
                    backgroundColor: testResult.ok
                      ? 'rgba(46,125,82,0.08)'
                      : 'rgba(185,28,28,0.08)',
                    borderColor: testResult.ok
                      ? 'rgba(46,125,82,0.28)'
                      : 'rgba(185,28,28,0.28)',
                  }}
                >
                  <div className="flex items-center justify-between font-medium">
                    <span
                      className="inline-flex items-center gap-1.5"
                      style={{ color: testResult.ok ? 'var(--ok)' : 'var(--danger)' }}
                    >
                      {testResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                      {testResult.ok ? '连接成功' : '连接失败'}
                    </span>
                    <span style={{ color: 'var(--ink-muted)' }}>
                      耗时 {testResult.latencyMs} ms
                    </span>
                  </div>
                  {testResult.ok ? (
                    <div className="space-y-0.5" style={{ color: 'var(--ink-secondary)' }}>
                      <div className="opacity-70">{testResult.sampleOriginal}</div>
                      <div className="font-medium" style={{ color: 'var(--ink)' }}>
                        {testResult.sampleTranslation}
                      </div>
                    </div>
                  ) : (
                    <div style={{ color: 'var(--danger)' }}>{testResult.error}</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Section 2: Interactive Typography Preview */}
        <section className="space-y-3">
          <div>
            <h2 className="font-editorial text-base font-semibold m-0">
              2. 译文排版实时预览
            </h2>
            <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
              自动探测宿主背景亮度并自适应深浅色对比度，切换即生效。
            </p>
          </div>
          <div className="ink-card p-5">
            <PresetPreview
              preset={settings.preset}
              displayMode={settings.displayMode}
              onChangePreset={(preset) => void persist({ preset })}
              onChangeMode={(displayMode) => void persist({ displayMode })}
            />
          </div>
        </section>

        {/* Section 3: Reading Preferences, Custom Prompt & IndexedDB Cache */}
        <section className="space-y-3">
          <h2 className="font-editorial text-base font-semibold m-0">
            3. 阅读偏好、提示词与缓存管理
          </h2>
          <div className="ink-card p-5 space-y-5">
            {/* Default Language Pair */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium block">默认源语言</label>
                <select
                  value={settings.sourceLang}
                  onChange={(e) => void persist({ sourceLang: e.target.value })}
                  className="ink-input w-full px-3 py-2 text-xs"
                >
                  <option value={SOURCE_AUTO}>自动检测 (Auto)</option>
                  {LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.nativeName} — {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium block">默认目标语言</label>
                <select
                  value={settings.targetLang}
                  onChange={(e) => void persist({ targetLang: e.target.value })}
                  className="ink-input w-full px-3 py-2 text-xs"
                >
                  {LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.nativeName} — {l.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Toggles */}
            <div
              className="space-y-3 pt-3 border-t"
              style={{ borderColor: 'var(--hairline)' }}
            >
              <label className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="text-xs font-medium">仅翻译正文区域（Main-Content Extraction）</div>
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    优先识别 article / main 容器，自动跳过导航栏、页脚、代码块与输入框。
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.mainContentOnly}
                  onChange={(e) => void persist({ mainContentOnly: e.target.checked })}
                  className="accent-[#c84426] w-4 h-4 cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="text-xs font-medium">移动端触控轻胶囊（仅 pointer: coarse 生效）</div>
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    在手机与平板触控屏上显示一枚可关闭的单手轻胶囊；桌面端始终保持页面零悬浮元素。
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.showMobilePill}
                  onChange={(e) => void persist({ showMobilePill: e.target.checked })}
                  className="accent-[#c84426] w-4 h-4 cursor-pointer"
                />
              </label>
            </div>

            {/* Custom Style Prompt */}
            <div
              className="space-y-1.5 pt-3 border-t"
              style={{ borderColor: 'var(--hairline)' }}
            >
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium">自定义翻译风格提示词（可选）</label>
                <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {settings.customStylePrompt.length}/1000
                </span>
              </div>
              <textarea
                rows={3}
                maxLength={1000}
                value={settings.customStylePrompt}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, customStylePrompt: e.target.value }))
                }
                onBlur={() => void persist({ customStylePrompt: settings.customStylePrompt })}
                placeholder="例如：保持技术文档的严谨简洁，专有名词如 Rust、WebAssembly 保留英文原文。"
                className="ink-input w-full p-2.5 text-xs leading-relaxed"
              />
              <p className="m-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                提示词内容会自动参与缓存 SHA-256 键计算，修改后不会命中旧风格缓存。
              </p>
            </div>

            {/* IndexedDB Cache Stats & Clear */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t"
              style={{ borderColor: 'var(--hairline)' }}
            >
              <div className="flex items-center gap-2.5">
                <Database size={16} style={{ color: 'var(--ink-muted)' }} />
                <div>
                  <div className="text-xs font-medium">内容寻址 IndexedDB 翻译缓存</div>
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    已缓存 <strong>{cacheStats.entryCount}</strong> 条译文 · 占用约{' '}
                    <strong>{formatBytes(cacheStats.totalBytes)}</strong>（30 天自动过期）
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleClearCache()}
                className="ink-btn-secondary px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
              >
                <Trash2 size={13} /> 清空缓存
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
