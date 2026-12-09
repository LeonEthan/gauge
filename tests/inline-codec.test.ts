import { describe, expect, it } from 'vitest';
import { decodeToFragment, encodeInlineMarkup } from '../src/core/dom/inline-codec';

describe('Inline Markup Codec & XSS Immunity', () => {
  it('round-trips nested inline tags and frozen atomic code/kbd placeholders losslessly', () => {
    const p = document.createElement('p');
    p.innerHTML =
      'Press <kbd>Alt+T</kbd> to read <a href="https://example.com/docs" title="Docs">the <strong>official</strong> <code>Translator</code> guide</a> and <em>enjoy</em>.';

    const encoded = encodeInlineMarkup(p);
    expect(encoded.encodedText).toBe(
      'Press <c0/> to read <t0>the <t1>official</t1> <c1/> guide</t0> and <t2>enjoy</t2>.'
    );
    expect(encoded.inlineTags.size).toBe(3);
    expect(encoded.atomicNodes.size).toBe(2);

    const translated =
      '按下 <c0/> 阅读 <t0><t1>官方</t1> <c1/> 指南</t0> 并 <t2>享受阅读</t2>。';
    const frag = decodeToFragment(translated, encoded, document);
    const host = document.createElement('div');
    host.appendChild(frag);

    expect(host.querySelector('kbd')?.textContent).toBe('Alt+T');
    const link = host.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://example.com/docs');
    expect(link?.getAttribute('title')).toBe('Docs');
    expect(link?.querySelector('strong')?.textContent).toBe('官方');
    expect(link?.querySelector('code')?.textContent).toBe('Translator');
    expect(host.querySelector('em')?.textContent).toBe('享受阅读');
  });

  it('neutralizes XSS payloads injected by a malicious or hallucinating model (zero innerHTML)', () => {
    const p = document.createElement('p');
    p.innerHTML = 'Visit <a href="https://safe.example" onclick="evil()">our site</a>.';
    const encoded = encodeInlineMarkup(p);

    // Stripped onclick during capture
    expect(encoded.inlineTags.get(0)?.attributes).toEqual([['href', 'https://safe.example']]);

    // Model outputs malicious HTML/script/img-onerror payloads
    const maliciousModelOutput =
      '访问 <t0>网站</t0> <script>window.__xss=1</script><img src=x onerror="window.__xss=2"><a href="javascript:alert(1)">click</a>';
    const frag = decodeToFragment(maliciousModelOutput, encoded, document);
    const host = document.createElement('div');
    host.appendChild(frag);

    // Zero <script> or <img> elements created; only our legitimate safe <a> exists
    expect(host.querySelector('script')).toBeNull();
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelectorAll('a')).toHaveLength(1);
    expect(host.querySelector('a')?.getAttribute('href')).toBe('https://safe.example');
    expect(host.querySelector('a')?.getAttribute('onclick')).toBeNull();
    // Malicious tags appear harmlessly as literal text nodes
    expect(host.textContent).toContain('<script>window.__xss=1</script>');
  });

  it('blocks javascript: URLs even if present in original source href', () => {
    const p = document.createElement('p');
    p.innerHTML = 'Click <a href="javascript:alert(1)">here</a>.';
    const encoded = encodeInlineMarkup(p);
    const frag = decodeToFragment('点击 <t0>这里</t0>。', encoded, document);
    const host = document.createElement('div');
    host.appendChild(frag);

    const a = host.querySelector('a');
    expect(a).not.toBeNull();
    expect(a?.getAttribute('href')).toBeNull();
  });

  it('degrades gracefully on corrupted, unclosed, misnested, or unknown placeholders', () => {
    const p = document.createElement('p');
    p.innerHTML = 'Read <strong>bold <em>italic</em></strong> <code>x</code>.';
    const encoded = encodeInlineMarkup(p);

    // Corrupted model output: misnested closing, unclosed <t0>, unknown <t99> and <c99/>
    const broken = '阅读 <t0>粗体 <t1>斜体</t0> 剩余</t1> <t99>未知</t99> <c99/> <c0/>';
    const frag = decodeToFragment(broken, encoded, document);
    const host = document.createElement('div');
    host.appendChild(frag);

    expect(host.textContent).toContain('阅读');
    expect(host.textContent).toContain('粗体');
    expect(host.textContent).toContain('斜体');
    expect(host.textContent).toContain('未知');
    expect(host.querySelector('code')?.textContent).toBe('x');
    // No raw placeholder tokens leaked
    expect(host.textContent).not.toMatch(/<\/?t\d+>|<c\d+\/>/);
  });
});
