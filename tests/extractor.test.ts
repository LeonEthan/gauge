import { describe, expect, it } from 'vitest';
import { extractTranslatableBlocks } from '../src/core/dom/extractor';
import { isAlreadyTargetLanguage } from '../src/core/dom/language-detect';

describe('Main-Content Extraction & Filtering', () => {
  it('prioritizes <article> and skips nav, footer, code, svg, math, inputs, contenteditable, notranslate, and target-language paragraphs', () => {
    document.body.innerHTML = `
      <header><p>Top site header slogan in English</p></header>
      <nav><a href="/">Navigation link text</a><p>Sidebar navigation paragraph</p></nav>
      <main>
        <article>
          <h1>Clean-Room Bilingual Architecture</h1>
          <p id="keep-1">This paragraph is written in English and should be translated into Chinese.</p>
          <p id="skip-zh">这一段本身就已经是简体中文内容，不需要再次翻译成中文。</p>
          <pre><code>const x = 42; // English comment inside pre</code></pre>
          <svg><text>SVG Diagram Label</text></svg>
          <math><mi>x</mi><mo>+</mo><mi>y</mi></math>
          <p id="skip-notranslate" class="notranslate">Brand slogan excluded by class</p>
          <p id="skip-attr" translate="no">Excluded by translate attribute</p>
          <div contenteditable="true"><p id="skip-ce">Editable draft paragraph</p></div>
          <input value="Input field text" />
          <textarea>Textarea editable content</textarea>
          <p id="keep-2">Inline <code>Promise.all</code> stays frozen while prose translates.</p>
        </article>
        <aside><p>Related posts outside article</p></aside>
      </main>
      <footer><p>Copyright 2026 Editorial Footer</p></footer>
    `;

    const blocks = extractTranslatableBlocks(document, {
      mainContentOnly: true,
      targetLang: 'zh-CN',
    });

    const idsOrTags = blocks.map((el) => el.id || el.tagName.toLowerCase());
    expect(idsOrTags).toEqual(['h1', 'keep-1', 'keep-2']);
  });

  it('extracts outside <article> when mainContentOnly is false while still respecting skip rules', () => {
    document.body.innerHTML = `
      <nav><p id="nav-p">Navigation paragraph still skipped</p></nav>
      <section>
        <p id="sec-p">Supplementary section English paragraph for full-page mode.</p>
      </section>
      <article>
        <p id="art-p">Primary article English paragraph with enough content.</p>
      </article>
      <footer><p id="foot-p">Footer still skipped</p></footer>
    `;

    const blocks = extractTranslatableBlocks(document, {
      mainContentOnly: false,
      targetLang: 'zh-CN',
    });

    const ids = blocks.map((el) => el.id);
    expect(ids).toEqual(['sec-p', 'art-p']);
  });

  it('detects already-target-language paragraphs accurately', () => {
    expect(isAlreadyTargetLanguage('这是一段纯简体中文的技术文章段落。', 'zh-CN')).toBe(true);
    expect(isAlreadyTargetLanguage('This is clearly an English sentence for reading.', 'zh-CN')).toBe(false);
    expect(isAlreadyTargetLanguage('This is clearly an English sentence for reading.', 'en')).toBe(true);
    expect(isAlreadyTargetLanguage('日本語のひらがなと漢字が混ざった文章です。', 'ja')).toBe(true);
    expect(isAlreadyTargetLanguage('日本語のひらがなと漢字が混ざった文章です。', 'zh-CN')).toBe(false);
  });
});
