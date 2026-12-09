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

const DANGEROUS_PROTOCOL_RE = /^\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i;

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

function isAtomicElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (ATOMIC_INLINE_TAGS.has(tag)) return true;
  if (el.getAttribute('translate')?.toLowerCase() === 'no') return true;
  if (el.classList.contains('notranslate')) return true;
  return false;
}

/**
 * Encodes an element's inline DOM children into a placeholder-annotated string:
 * - Formatting inline tags (<a>, <strong>, <em>, ...) -> <tN>...</tN>
 * - Atomic inline tags (<code>, <kbd>, <svg>, <math>, [translate="no"]) -> <cN/>
 */
export function encodeInlineMarkup(element: Element): EncodedBlock {
  const inlineTags = new Map<number, InlineTagBlueprint>();
  const atomicNodes = new Map<number, Node>();
  let nextInlineId = 0;
  let nextAtomicId = 0;

  const encodedParts: string[] = [];
  const plainParts: string[] = [];

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent ?? '';
      encodedParts.push(value);
      plainParts.push(value);
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;

    if (el.hasAttribute('data-inkline-translation') || el.hasAttribute('data-inkline-ignore')) {
      return;
    }

    if (isAtomicElement(el)) {
      const id = nextAtomicId++;
      atomicNodes.set(id, el.cloneNode(true));
      encodedParts.push(`<c${id}/>`);
      plainParts.push(el.textContent ?? '');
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
 * Gracefully degrades if placeholders are malformed, dropped, or misnested.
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
      // Unknown or duplicate open tag -> gracefully skipped (no broken tag leaked)
    } else if (closeIdStr !== undefined) {
      const id = Number(closeIdStr);
      if (openIds.has(id)) {
        // Unwind stack back to matching frame cleanly
        while (stack.length > 0) {
          const popped = stack.pop()!;
          openIds.delete(popped.id);
          if (popped.id === id) break;
        }
      }
      // Stray closing tag -> gracefully ignored
    } else if (atomicIdStr !== undefined) {
      const id = Number(atomicIdStr);
      const atomic = encoded.atomicNodes.get(id);
      if (atomic) {
        currentParent().appendChild(atomic.cloneNode(true));
      }
    }
  }

  if (lastIndex < translatedText.length) {
    currentParent().appendChild(doc.createTextNode(translatedText.slice(lastIndex)));
  }

  return fragment;
}
