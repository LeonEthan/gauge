export type HostTheme = 'light' | 'dark';

interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseCssColor(color: string): RGBA | null {
  const m = color
    .trim()
    .match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
  if (!m) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  let a = 1;
  if (m[4] !== undefined) {
    a = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  }
  if ([r, g, b, a].some((n) => Number.isNaN(n))) return null;
  return { r, g, b, a };
}

/**
 * Computes WCAG 2.1 relative luminance in [0, 1].
 */
export function computeRelativeLuminance(r: number, g: number, b: number): number {
  const toLin = (c: number) => {
    const s = Math.max(0, Math.min(255, c)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

/**
 * Detects whether the host element sits on a light or dark surface by walking
 * ancestor backgrounds and falling back to prefers-color-scheme.
 */
export function detectHostTheme(el: Element): HostTheme {
  const view = el.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);

  if (view && typeof view.getComputedStyle === 'function') {
    let curr: Element | null = el;
    while (curr) {
      const bg = view.getComputedStyle(curr).backgroundColor;
      const parsed = bg ? parseCssColor(bg) : null;
      if (parsed && parsed.a > 0.15) {
        const lum = computeRelativeLuminance(parsed.r, parsed.g, parsed.b);
        return lum < 0.42 ? 'dark' : 'light';
      }
      curr = curr.parentElement;
    }

    if (typeof view.matchMedia === 'function') {
      if (view.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    }
  }

  return 'light';
}
