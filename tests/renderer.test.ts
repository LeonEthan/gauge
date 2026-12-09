import { describe, expect, it, vi } from 'vitest';
import { computeRelativeLuminance, detectHostTheme, parseCssColor } from '../src/core/dom/contrast';
import { encodeInlineMarkup } from '../src/core/dom/inline-codec';
import { InterlinearRenderer } from '../src/core/dom/renderer';

describe('InterlinearRenderer, Contrast Detection & 100% Lossless Restore', () => {
  it('switches cleanly between bilingual and translated-only and restores DOM 100% losslessly', () => {
    document.body.innerHTML = `
      <article>
        <p id="p1">Read <a id="orig-link" href="https://example.com">the guide</a> carefully.</p>
        <ul>
          <li id="li1">First item with <code>npm test</code> command.</li>
        </ul>
        <table><tr><td id="td1">Cell description text.</td></tr></table>
      </article>
    `;

    const originalHtml = document.body.innerHTML;
    const origLink = document.getElementById('orig-link')!;
    const clickSpy = vi.fn((e: Event) => e.preventDefault());
    origLink.addEventListener('click', clickSpy);

    const p1 = document.getElementById('p1')!;
    const li1 = document.getElementById('li1')!;
    const td1 = document.getElementById('td1')!;

    const renderer = new InterlinearRenderer({ displayMode: 'bilingual', preset: 'hairline' });
    renderer.renderTranslation(p1, encodeInlineMarkup(p1), '仔细阅读 <t0>指南</t0>。');
    renderer.renderTranslation(li1, encodeInlineMarkup(li1), '包含 <c0/> 命令的第一项。');
    renderer.renderTranslation(td1, encodeInlineMarkup(td1), '单元格描述文本。');

    // Bilingual mode: both original and translated nodes coexist
    expect(p1.querySelector('[data-gauge-translation="true"]')?.textContent).toBe('仔细阅读 指南。');
    expect(p1.textContent).toContain('Read the guide carefully.');
    expect(li1.querySelector('[data-gauge-translation="true"]')?.getAttribute('data-gauge-preset')).toBe('hairline');

    // Instant preset switch
    renderer.setPreset('tinted');
    expect(p1.querySelector('[data-gauge-translation="true"]')?.getAttribute('data-gauge-preset')).toBe('tinted');

    // Switch to translated-only: original text hidden, only translation visible
    renderer.setDisplayMode('translated-only');
    expect(p1.textContent?.trim()).toBe('仔细阅读 指南。');
    expect(li1.textContent?.trim()).toBe('包含 npm test 命令的第一项。');
    expect(td1.textContent?.trim()).toBe('单元格描述文本。');

    // Switch back to bilingual
    renderer.setDisplayMode('bilingual');
    expect(p1.textContent).toContain('Read the guide carefully.');
    expect(p1.textContent).toContain('仔细阅读 指南。');

    // Switch to translated-only again, then restoreAll directly from solo mode
    renderer.setDisplayMode('translated-only');
    renderer.restoreAll();

    // 100% lossless HTML restoration
    expect(document.body.innerHTML).toBe(originalHtml);
    expect(document.querySelectorAll('[data-gauge-translation]')).toHaveLength(0);

    // Original node identity and event listener are 100% preserved
    const restoredLink = document.getElementById('orig-link')!;
    expect(restoredLink).toBe(origLink);
    restoredLink.dispatchEvent(new MouseEvent('click', { cancelable: true }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('restores the exact inline style after showing a flex block in translated-only mode', () => {
    document.body.innerHTML = '<p id="flex" style="display:flex!important; gap: 4px">Read the guide.</p>';
    const host = document.getElementById('flex')!;
    const originalHtml = document.body.innerHTML;
    const renderer = new InterlinearRenderer();
    renderer.renderTranslation(host, encodeInlineMarkup(host), '阅读指南。');

    renderer.setDisplayMode('translated-only');
    expect(getComputedStyle(host).display).toBe('none');
    renderer.setDisplayMode('bilingual');
    expect(host.style.getPropertyPriority('display')).toBe('important');
    renderer.setDisplayMode('translated-only');
    renderer.restoreAll();

    expect(document.body.innerHTML).toBe(originalHtml);
  });

  it('preserves page style updates made while a flex block is hidden', () => {
    document.body.innerHTML = '<p style="display:flex!important">Read the guide.</p>';
    const host = document.querySelector('p')!;
    const renderer = new InterlinearRenderer({ displayMode: 'translated-only' });
    renderer.renderTranslation(host, encodeInlineMarkup(host), '阅读指南。');

    host.style.color = 'red';
    renderer.restoreAll();

    expect(host.style.display).toBe('flex');
    expect(host.style.getPropertyPriority('display')).toBe('important');
    expect(host.style.color).toBe('red');
  });

  it('detects light and dark host backgrounds via ancestor luminance', () => {
    expect(parseCssColor('rgb(255, 255, 255)')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor('rgba(0, 0, 0, 0)')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(computeRelativeLuminance(255, 255, 255)).toBeCloseTo(1, 3);
    expect(computeRelativeLuminance(0, 0, 0)).toBeCloseTo(0, 3);

    const darkSection = document.createElement('div');
    darkSection.style.backgroundColor = 'rgb(20, 22, 26)';
    const darkP = document.createElement('p');
    darkSection.appendChild(darkP);
    document.body.appendChild(darkSection);

    const lightSection = document.createElement('div');
    lightSection.style.backgroundColor = 'rgb(250, 247, 242)';
    const lightP = document.createElement('p');
    lightSection.appendChild(lightP);
    document.body.appendChild(lightSection);

    expect(detectHostTheme(darkP)).toBe('dark');
    expect(detectHostTheme(lightP)).toBe('light');
  });

  it('handles SPA child replacement during translated-only mode without throwing or appending obsolete originals', () => {
    document.body.innerHTML = `<article><p id="spa-p">Old English text before route update.</p></article>`;
    const p = document.getElementById('spa-p')!;
    const renderer = new InterlinearRenderer({ displayMode: 'bilingual', preset: 'hairline' });

    renderer.renderTranslation(p, encodeInlineMarkup(p), '路由更新前的旧中文译文。');
    renderer.setDisplayMode('translated-only');

    // Simulate SPA framework replacing children of <p> directly while Gauge is in solo mode
    p.textContent = 'Brand new SPA content after navigation.';

    // Switching back to bilingual must not throw NotFoundError or inject obsolete original text
    expect(() => renderer.setDisplayMode('bilingual')).not.toThrow();
    expect(p.textContent).toBe('Brand new SPA content after navigation.');

    // Re-test restoreAll directly after SPA replacement in solo mode
    renderer.renderTranslation(p, encodeInlineMarkup(p), '导航后的新中文译文。');
    renderer.setDisplayMode('translated-only');
    p.textContent = 'Second SPA update content.';
    expect(() => renderer.restoreAll()).not.toThrow();
    expect(p.textContent).toBe('Second SPA update content.');
  });
});
