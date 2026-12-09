import React, { useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import type { DisplayMode, TypographyPreset } from '../core/types';
import '../styles/interlinear.css';

interface PresetPreviewProps {
  preset: TypographyPreset;
  displayMode: DisplayMode;
  onChangePreset: (preset: TypographyPreset) => void;
  onChangeMode: (mode: DisplayMode) => void;
}

const PRESETS: Array<{ id: TypographyPreset; label: string; desc: string }> = [
  { id: 'hairline', label: '朱砂细线', desc: 'Hairline' },
  { id: 'muted', label: '淡墨批注', desc: 'Muted' },
  { id: 'tinted', label: '暖纸底色', desc: 'Tinted' },
  { id: 'underline', label: '微虚下线', desc: 'Underline' },
];

export const PresetPreview: React.FC<PresetPreviewProps> = ({
  preset,
  displayMode,
  onChangePreset,
  onChangeMode,
}) => {
  const [surface, setSurface] = useState<'light' | 'dark'>('light');
  const isDark = surface === 'dark';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((item) => {
            const active = preset === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangePreset(item.id)}
                className="px-3 py-1.5 text-xs rounded-md border transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--vermilion-soft)' : 'var(--paper)',
                  borderColor: active ? 'var(--vermilion)' : 'var(--hairline)',
                  color: active ? 'var(--vermilion)' : 'var(--ink-secondary)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                {item.label}
                <span className="ml-1 opacity-65">{item.desc}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div
            className="inline-flex rounded-md p-0.5 border text-xs"
            style={{ backgroundColor: 'var(--paper)', borderColor: 'var(--hairline)' }}
          >
            <button
              type="button"
              onClick={() => onChangeMode('bilingual')}
              className="px-2.5 py-1 rounded cursor-pointer transition-colors"
              style={{
                backgroundColor: displayMode === 'bilingual' ? 'var(--paper-elevated)' : 'transparent',
                color: displayMode === 'bilingual' ? 'var(--ink)' : 'var(--ink-muted)',
                fontWeight: displayMode === 'bilingual' ? 500 : 400,
              }}
            >
              双语对照
            </button>
            <button
              type="button"
              onClick={() => onChangeMode('translated-only')}
              className="px-2.5 py-1 rounded cursor-pointer transition-colors"
              style={{
                backgroundColor:
                  displayMode === 'translated-only' ? 'var(--paper-elevated)' : 'transparent',
                color: displayMode === 'translated-only' ? 'var(--ink)' : 'var(--ink-muted)',
                fontWeight: displayMode === 'translated-only' ? 500 : 400,
              }}
            >
              仅译文
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSurface(isDark ? 'light' : 'dark')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs cursor-pointer"
            style={{
              backgroundColor: 'var(--paper)',
              borderColor: 'var(--hairline)',
              color: 'var(--ink-secondary)',
            }}
            title="切换宿主页面明暗背景"
          >
            {isDark ? <Sun size={13} /> : <Moon size={13} />}
            {isDark ? '浅色宿主' : '深色宿主'}
          </button>
        </div>
      </div>

      {/* Live host page preview canvas */}
      <div
        className="rounded-lg border p-6 transition-colors"
        style={{
          backgroundColor: isDark ? '#18181b' : '#ffffff',
          borderColor: isDark ? '#27272a' : '#e5dfd3',
          color: isDark ? '#f4f4f5' : '#1c1917',
        }}
      >
        <div className="text-[11px] uppercase tracking-wider mb-3 opacity-50">
          Editorial Preview · {isDark ? 'Dark Host Page' : 'Light Host Page'}
        </div>

        <p className="text-[15px] leading-relaxed m-0">
          {displayMode === 'bilingual' && (
            <>
              Clean-room translation preserves inline{' '}
              <code
                style={{
                  fontFamily: 'ui-monospace, monospace',
                  fontSize: '0.88em',
                  padding: '0.1em 0.35em',
                  borderRadius: '3px',
                  backgroundColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(28,25,23,0.07)',
                }}
              >
                IntersectionObserver
              </code>{' '}
              tokens and{' '}
              <a
                href="#preview-link"
                onClick={(e) => e.preventDefault()}
                style={{ color: isDark ? '#93c5fd' : '#1d4ed8', textDecoration: 'underline' }}
              >
                hyperlinks
              </a>{' '}
              without ever mutating page integrity.
            </>
          )}

          <span
            className="inkline-translation"
            data-inkline-translation="true"
            data-inkline-preset={preset}
            data-inkline-theme={surface}
            data-inkline-mode={displayMode}
            data-inkline-solo={displayMode === 'translated-only' ? 'true' : undefined}
          >
            净室翻译引擎完整保留行内{' '}
            <code>IntersectionObserver</code>{' '}
            代码片段与{' '}
            <a href="#preview-link" onClick={(e) => e.preventDefault()}>
              超链接
            </a>
            ，并在关闭时实现 100% 无损复原。
          </span>
        </p>
      </div>
    </div>
  );
};
