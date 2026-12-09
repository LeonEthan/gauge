import { isEditableElement } from './extractor';

export interface InlineTagBlueprint {
  tagName: string;
  attributes: Array<[string, string]>;
}

export interface EncodedBlock {
  encodedText: string;
  plainText: string;
  inlineTags: Map<number, InlineTagBlueprint>;
  atomicNodes: Map<number, Node>;
}

const ATOMIC_INLINE_TAGS = new Set([
  'CODE',
  'KBD',
  'SAMP',
  'VAR',
  'MATH',
  'SVG',
  'IMG',
  'BR',
  'WBR',
  'SUB',
  'SUP',
]);

/**
 * Descendants that must be completely dropped during encoding so hidden,
 * script, style, or editable/form content is never sent to a translator.
 */
const EXCLUDED_DESCENDANT_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'BUTTON',
  'OPTION',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'CANVAS',
  'VIDEO',
  'AUDIO',
  'FOREIGNOBJECT',
]);

const FORMATTING_INLINE_TAGS = new Set([
  'A',
  'STRONG',
  'B',
  'EM',
  'I',
  'MARK',
  'DEL',
  'S',
  'INS',
  'U',
  'SMALL',
  'ABBR',
  'CITE',
  'Q',
  'TIME',
  'DFN',
  'BDI',
  'BDO',
  'SPAN',
]);

const SAFE_ATTRIBUTES = new Set([
  'href',
  'title',
  'target',
  'rel',
  'class',
  'lang',
  'dir',
  'cite',
  'datetime',
  'aria-label',
]);

const ATOMIC_ALLOWED_TAGS = new Set([
  'code',
  'kbd',
  'samp',
  'var',
  'sub',
  'sup',
  'br',
  'wbr',
  'span',
  'b',
  'strong',
  'em',
  'i',
  'small',
  'abbr',
  'img',
  'math',
  'mi',
  'mo',
  'mn',
  'ms',
  'mtext',
  'mrow',
  'mfrac',
  'msqrt',
  'mroot',
  'msup',
  'msub',
  'msubsup',
  'mover',
  'munder',
  'mtable',
  'mtr',
  'mtd',
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
]);

const ATOMIC_SAFE_ATTRS = new Set([
  'class',
  'title',
  'lang',
  'dir',
  'translate',
  'aria-label',
  'aria-hidden',
  'alt',
  'src',
  'width',
  'height',
  'viewbox',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'd',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'points',
  'transform',
  'xmlns',
  'role',
  'display',
  'mathvariant',
]);

const SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
]);

const MATH_TAGS = new Set([
  'math',
  'mi',
  'mo',
  'mn',
  'ms',
  'mtext',
  'mrow',
  'mfrac',
  'msqrt',
  'mroot',
  'msup',
  'msub',
  'msubsup',
  'mover',
  'munder',
  'mtable',
  'mtr',
  'mtd',
]);

const DANGEROUS_PROTOCOL_RE = /^\s*(?:javascript|vbscript|data\s*:\s*text\/html|data\s*:\s*image\/svg\+xml)/i;

export function isSafeUrl(url: string): boolean {
  const normalized = url.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return !DANGEROUS_PROTOCOL_RE.test(normalized);
}

function captureSafeAttributes(el: Element): Array<[string, string]> {
  const attrs: Array<[string, string]> = [];
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith('on')) continue; // Never copy inline event handlers
    if (!SAFE_ATTRIBUTES.has(name)) continue;
    if (name === 'href' && !isSafeUrl(attr.value)) continue;
    attrs.push([name, attr.value]);
  }
  return attrs;
}

function isHiddenOrExcludedDescendant(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (EXCLUDED_DESCENDANT_TAGS.has(tag)) return true;
  if (el.hasAttribute('data-gauge-translation') || el.hasAttribute('data-gauge-ignore')) {
    return true;
  }
  if (el.hasAttribute('hidden')) return true;
  if (el.getAttribute('aria-hidden') === 'true' && tag !== 'SVG' && tag !== 'IMG') {
    return true;
  }
  if (isEditableElement(el)) return true;

  const view = el.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
  if (view && typeof view.getComputedStyle === 'function') {
    try {
      const style = view.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return true;
      }
    } catch {
      // Ignore detached nodes
    }
  }
  return false;
}

function isAtomicElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (ATOMIC_INLINE_TAGS.has(tag)) return true;
  if (el.getAttribute('translate')?.toLowerCase() === 'no') return true;
  if (el.classList.contains('notranslate')) return true;
  return false;
}

/**
 * Reconstructs an inert, sanitized copy of an atomic inline subtree using a
 * strict element & attribute allowlist (strips id, on*, active elements, and unsafe URLs).
 */
export function sanitizeAtomicNode(source: Node, doc: Document): Node | null {
  if (source.nodeType === Node.TEXT_NODE) {
    return doc.createTextNode(source.textContent ?? '');
  }
  if (source.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const el = source as Element;
  if (isHiddenOrExcludedDescendant(el)) {
    return null;
  }

  const tag = el.tagName.toLowerCase();
  if (!ATOMIC_ALLOWED_TAGS.has(tag)) {
    // Unknown/active nested element inside atomic wrapper: keep only sanitized inert text children
    const frag = doc.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const clean = sanitizeAtomicNode(child, doc);
      if (clean) frag.appendChild(clean);
    }
    return frag;
  }

  let out: Element;
  if (SVG_TAGS.has(tag)) {
    out = doc.createElementNS('http://www.w3.org/2000/svg', tag);
  } else if (MATH_TAGS.has(tag)) {
    out = doc.createElementNS('http://www.w3.org/1998/Math/MathML', tag);
  } else {
    out = doc.createElement(tag);
  }

  for (const attr of Array.from(el.attributes)) {
    const lower = attr.name.toLowerCase();
    if (lower === 'id' || lower.startsWith('on') || lower === 'style' || lower === 'srcset') {
      continue;
    }
    if (!ATOMIC_SAFE_ATTRS.has(lower)) continue;
    if ((lower === 'src' || lower === 'href') && !isSafeUrl(attr.value)) {
      continue;
    }
    // Preserve viewBox casing on SVG elements
    const attrName = lower === 'viewbox' ? 'viewBox' : lower;
    out.setAttribute(attrName, attr.value);
  }

  for (const child of Array.from(el.childNodes)) {
    const clean = sanitizeAtomicNode(child, doc);
    if (clean) out.appendChild(clean);
  }

  return out;
}

/**
 * Encodes an element's inline DOM children into a placeholder-annotated string:
 * - Formatting inline tags (<a>, <strong>, <em>, ...) -> <tN>...</tN>
 * - Atomic inline tags (<code>, <kbd>, <svg>, <math>, [translate="no"]) -> <cN/>
 * - Hidden, editable, script, style, and form descendants are excluded completely.
 */
export function encodeInlineMarkup(element: Element): EncodedBlock {
  const inlineTags = new Map<number, InlineTagBlueprint>();
  const atomicNodes = new Map<number, Node>();
  let nextInlineId = 0;
  let nextAtomicId = 0;

  const encodedParts: string[] = [];
  const plainParts: string[] = [];
  const doc = element.ownerDocument ?? document;

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent ?? '';
      encodedParts.push(value);
      plainParts.push(value);
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;

    if (isHiddenOrExcludedDescendant(el)) {
      return;
    }

    if (isAtomicElement(el)) {
      const cleanAtomic = sanitizeAtomicNode(el, doc);
      if (cleanAtomic) {
        const id = nextAtomicId++;
        atomicNodes.set(id, cleanAtomic);
        encodedParts.push(`<c${id}/>`);
        plainParts.push(cleanAtomic.textContent ?? '');
      }
      return;
    }

    const tag = el.tagName.toUpperCase();
    const shouldWrap =
      FORMATTING_INLINE_TAGS.has(tag) &&
      (tag !== 'SPAN' || el.attributes.length > 0);

    if (shouldWrap) {
      const id = nextInlineId++;
      inlineTags.set(id, {
        tagName: tag.toLowerCase(),
        attributes: captureSafeAttributes(el),
      });
      encodedParts.push(`<t${id}>`);
      for (const child of Array.from(el.childNodes)) {
        walk(child);
      }
      encodedParts.push(`</t${id}>`);
      return;
    }

    // Transparent wrapper: recurse into children
    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
  };

  for (const child of Array.from(element.childNodes)) {
    walk(child);
  }

  return {
    encodedText: encodedParts.join('').replace(/\s+/g, ' ').trim(),
    plainText: plainParts.join('').replace(/\s+/g, ' ').trim(),
    inlineTags,
    atomicNodes,
  };
}

const TOKEN_RE = /<t(\d+)>|<\/t(\d+)>|<c(\d+)\s*\/>/g;

/**
 * Reconstructs translated markup purely via DOM APIs (createElement / createTextNode).
 * NEVER uses innerHTML or HTML parsing, making it 100% immune to XSS payloads from LLM output.
 * Each atomic placeholder <cN/> can be consumed at most once, and malformed placeholders
 * degrade gracefully.
 */
export function decodeToFragment(
  translatedText: string,
  encoded: Pick<EncodedBlock, 'inlineTags' | 'atomicNodes'>,
  doc: Document = document
): DocumentFragment {
  const fragment = doc.createDocumentFragment();

  interface StackFrame {
    id: number;
    node: Element;
  }

  const stack: StackFrame[] = [];
  const openIds = new Set<number>();
  const consumedAtomicIds = new Set<number>();

  const currentParent = (): Node =>
    stack.length > 0 ? stack[stack.length - 1]!.node : fragment;

  let lastIndex = 0;
  TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(translatedText)) !== null) {
    if (match.index > lastIndex) {
      const textChunk = translatedText.slice(lastIndex, match.index);
      currentParent().appendChild(doc.createTextNode(textChunk));
    }
    lastIndex = TOKEN_RE.lastIndex;

    const openIdStr = match[1];
    const closeIdStr = match[2];
    const atomicIdStr = match[3];

    if (openIdStr !== undefined) {
      const id = Number(openIdStr);
      const bp = encoded.inlineTags.get(id);
      if (bp && !openIds.has(id)) {
        const el = doc.createElement(bp.tagName);
        for (const [k, v] of bp.attributes) {
          if (k === 'href' && !isSafeUrl(v)) continue;
          el.setAttribute(k, v);
        }
        currentParent().appendChild(el);
        stack.push({ id, node: el });
        openIds.add(id);
      }
    } else if (closeIdStr !== undefined) {
      const id = Number(closeIdStr);
      if (openIds.has(id)) {
        while (stack.length > 0) {
          const popped = stack.pop()!;
          openIds.delete(popped.id);
          if (popped.id === id) break;
        }
      }
    } else if (atomicIdStr !== undefined) {
      const id = Number(atomicIdStr);
      if (!consumedAtomicIds.has(id)) {
        const atomic = encoded.atomicNodes.get(id);
        if (atomic) {
          consumedAtomicIds.add(id);
          currentParent().appendChild(atomic.cloneNode(true));
        }
      }
    }
  }

  if (lastIndex < translatedText.length) {
    currentParent().appendChild(doc.createTextNode(translatedText.slice(lastIndex)));
  }

  return fragment;
}
