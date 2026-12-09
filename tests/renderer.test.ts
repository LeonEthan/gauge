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
    expect(p1.querySelector('[data-inkline-translation="true"]')?.textContent).toBe('仔细阅读 指南。');
    expect(p1.textContent).toContain('Read the guide carefully.');
    expect(li1.querySelector('[data-inkline-translation="true"]')?.getAttribute('data-inkline-preset')).toBe('hairline');

    // Instant preset switch
    renderer.setPreset('tinted');
    expect(p1.querySelector('[data-inkline-translation="true"]')?.getAttribute('data-inkline-preset')).toBe('tinted');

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
    expect(document.querySelectorAll('[data-inkline-translation]')).toHaveLength(0);

    // Original node identity and event listener are 100% preserved
    const restoredLink = document.getElementById('orig-link')!;
    expect(restoredLink).toBe(origLink);
    restoredLink.dispatchEvent(new MouseEvent('click', { cancelable: true }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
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
});
