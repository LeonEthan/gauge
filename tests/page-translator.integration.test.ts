import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { TranslationCache } from '../src/core/cache/idb-cache';
import { PageTranslator } from '../src/core/engine/page-translator';
import { DEFAULT_SETTINGS } from '../src/core/settings';

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for condition');
}

describe('PageTranslator End-to-End DOM Integration', () => {
  it('translates main content, serves revisit from IndexedDB cache with zero API calls, tracks SPA mutations, and restores DOM 100% losslessly', async () => {
    document.body.innerHTML = `
      <nav><a href="/">Home</a></nav>
      <main>
        <article id="art">
          <h1>Editorial Reading Experience</h1>
          <p id="p1">Minimalist design respects <a href="https://example.com">the reader</a> and keeps <code>DOM</code> intact.</p>
          <p id="p2">这一段已经是中文，应自动跳过。</p>
        </article>
      </main>
      <footer><p>Footer notice</p></footer>
    `;

    const snapshotBefore = document.body.innerHTML;
    const cache = new TranslationCache({
      dbName: `gauge_e2e_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    });

    const translateBatch = vi.fn(async (segments: string[]) =>
      segments.map((s) => {
        if (s.includes('<t0>')) return '极简设计尊重 <t0>读者</t0> 并保持 <c0/> 完整。';
        if (s.includes('Editorial')) return '编辑部阅读体验';
        return '动态加载的中文译文段落。';
      })
    );

    const translator = new PageTranslator({
      doc: document,
      settings: {
        ...DEFAULT_SETTINGS,
        mainContentOnly: true,
        targetLang: 'zh-CN',
        displayMode: 'bilingual',
        preset: 'hairline',
      },
      delegate: {
        serviceSignature: 'test:mock-llm',
        translateBatch,
      },
      cache,
      disableViewportObserver: true,
      mutationDebounceMs: 20,
    });

    // Run 1: translates h1 and p1 (skips nav, footer, and already-Chinese p2)
    translator.start();
    await waitFor(() => translator.getState().completedBlocks === 2);

    expect(translateBatch).toHaveBeenCalledTimes(1);
    expect(translator.getState().cacheHits).toBe(0);
    const p1Trans = document.querySelector('#p1 [data-gauge-translation="true"]');
    expect(p1Trans).not.toBeNull();
    expect(p1Trans?.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(p1Trans?.querySelector('code')?.textContent).toBe('DOM');

    // SPA dynamic paragraph insertion inside <article> translates, while insertion into <footer> is ignored
    const dynamicP = document.createElement('p');
    dynamicP.id = 'p-dynamic';
    dynamicP.textContent = 'Dynamically loaded comment paragraph in English.';
    document.getElementById('art')!.appendChild(dynamicP);

    const footerP = document.createElement('p');
    footerP.id = 'p-footer-dynamic';
    footerP.textContent = 'Dynamically loaded footer disclaimer in English.';
    document.querySelector('footer')!.appendChild(footerP);

    await waitFor(() => translator.getState().completedBlocks === 3);
    expect(dynamicP.querySelector('[data-gauge-translation="true"]')?.textContent).toBe(
      '动态加载的中文译文段落。'
    );
    expect(footerP.querySelector('[data-gauge-translation="true"]')).toBeNull();

    // Switch to translated-only mode, then stop -> 100% lossless restore (removing dynamic nodes first to compare snapshot)
    translator.setDisplayMode('translated-only');
    expect(document.getElementById('p1')?.textContent).not.toContain('Minimalist design');

    translator.stop();
    dynamicP.remove();
    footerP.remove();
    expect(document.body.innerHTML).toBe(snapshotBefore);

    // Run 2: revisit same page -> 100% IndexedDB cache hits, ZERO upstream API calls
    translateBatch.mockClear();
    translator.start();
    await waitFor(() => translator.getState().completedBlocks === 2);
    expect(translateBatch).toHaveBeenCalledTimes(0);
    expect(translator.getState().cacheHits).toBe(2);

    translator.stop();
    expect(document.body.innerHTML).toBe(snapshotBefore);
    cache.close();
  });
});
