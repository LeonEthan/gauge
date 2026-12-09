import React from 'react';
import type { DisplayMode } from '../core/types';

interface MobilePillProps {
  active: boolean;
  translating: boolean;
  displayMode: DisplayMode;
  onToggleTranslate: () => void;
  onToggleMode: () => void;
  onDismiss: () => void;
}

/**
 * Minimalist translucent single-hand touch pill rendered ONLY on coarse-pointer
 * mobile devices inside a Shadow Root. Desktop pages stay 100% floating-element free.
 */
export const MobilePill: React.FC<MobilePillProps> = ({
  active,
  translating,
  displayMode,
  onToggleTranslate,
  onToggleMode,
  onDismiss,
}) => {
  return (
    <div
      style={{
        position: 'fixed',
        right: '14px',
        bottom: 'max(18px, env(safe-area-inset-bottom, 18px))',
        zIndex: 2147483646,
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        padding: '6px 10px',
        borderRadius: '9999px',
        backgroundColor: 'rgba(28, 25, 23, 0.84)',
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
        color: '#faf7f2',
        border: '1px solid rgba(250, 247, 242, 0.16)',
        boxShadow: '0 6px 24px rgba(0, 0, 0, 0.22)',
        fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
        fontSize: '13px',
        userSelect: 'none',
        touchAction: 'manipulation',
      }}
    >
      <button
        type="button"
        onClick={onToggleTranslate}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          border: 'none',
          background: 'transparent',
          color: '#faf7f2',
          fontWeight: 500,
          fontSize: '13px',
          padding: '4px 6px',
          cursor: 'pointer',
        }}
      >
        <span
          style={{
            width: '7px',
            height: '7px',
            borderRadius: '50%',
            backgroundColor: active ? '#e46a4d' : '#a8a29e',
          }}
        />
        {translating ? '翻译中…' : active ? '复原' : '双语翻译'}
      </button>

      {active && (
        <button
          type="button"
          onClick={onToggleMode}
          style={{
            border: 'none',
            borderLeft: '1px solid rgba(250, 247, 242, 0.2)',
            background: 'transparent',
            color: '#e7e3dc',
            fontSize: '12px',
            padding: '4px 6px 4px 8px',
            cursor: 'pointer',
          }}
        >
          {displayMode === 'bilingual' ? '仅译文' : '双语'}
        </button>
      )}

      <button
        type="button"
        onClick={onDismiss}
        aria-label="Hide Inkline pill"
        style={{
          border: 'none',
          background: 'transparent',
          color: '#a8a29e',
          fontSize: '14px',
          lineHeight: 1,
          padding: '4px',
          cursor: 'pointer',
        }}
      >
        ×
      </button>
    </div>
  );
};
