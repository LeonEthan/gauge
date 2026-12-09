import { isAlreadyTargetLanguage } from './language-detect';

export const SKIP_TAGS = new Set([
  'PRE',
  'CODE',
  'KBD',
  'SAMP',
  'VAR',
  'SVG',
  'MATH',
  'CANVAS',
  'VIDEO',
  'AUDIO',
  'IFRAME',
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'BUTTON',
  'OPTION',
  'OBJECT',
  'EMBED',
  'HEAD',
  'META',
  'LINK',
  'TITLE',
]);

export const CHROME_TAGS = new Set(['NAV', 'FOOTER', 'ASIDE']);

export const SKIP_ROLES = new Set([
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'menu',
  'menubar',
  'toolbar',
  'status',
  'progressbar',
]);

export const BLOCK_CANDIDATE_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'BLOCKQUOTE',
  'FIGCAPTION',
  'DT',
  'DD',
  'TD',
  'TH',
  'SUMMARY',
  'CAPTION',
  'DIV',
  'SECTION',
]);

export const CONTAINER_ONLY_TAGS = new Set(['DIV', 'SECTION']);

export interface ExtractOptions {
  mainContentOnly: boolean;
  targetLang: string;
  minChars?: number;
}

export function isEditableElement(el: Element): boolean {
  const ce = el.getAttribute('contenteditable');
  if (ce !== null && ce.toLowerCase() !== 'false') {
    return true;
  }
  if ((el as HTMLElement).isContentEditable) {
    return true;
  }
  return false;
}

export function shouldSkipElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (SKIP_TAGS.has(tag)) return true;
  if (CHROME_TAGS.has(tag)) return true;
  if (tag === 'HEADER' && !el.closest('article')) return true;

  if (el.hasAttribute('hidden')) return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if (el.getAttribute('translate')?.toLowerCase() === 'no') return true;
  if (el.classList.contains('notranslate')) return true;
  if (el.hasAttribute('data-gauge-ignore')) return true;
  if (el.hasAttribute('data-gauge-translation')) return true;

  const role = el.getAttribute('role')?.toLowerCase();
  if (role && SKIP_ROLES.has(role)) return true;

  if (isEditableElement(el)) return true;

  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return true;
      }
    } catch {
      // Ignore in detached nodes
    }
  }

  return false;
}

export function hasSkippedAncestor(el: Element, stopAt: Element | null = null): boolean {
  let curr: Element | null = el.parentElement;
  while (curr && curr !== stopAt) {
    if (shouldSkipElement(curr)) return true;
    curr = curr.parentElement;
  }
  return false;
}

/**
 * Unified document-level eligibility check used for both initial discovery
 * and dynamic SPA MutationObserver insertions.
 */
export function isElementEligibleInDocument(
  el: Element,
  doc: Document,
  mainContentOnly: boolean
): boolean {
  if (!el.isConnected) return false;
  if (shouldSkipElement(el) || hasSkippedAncestor(el, null)) return false;

  if (!mainContentOnly) return true;

  const roots = findContentRoots(doc, true);
  return roots.some((root) => root === el || root.contains(el));
}

/**
 * Extracts text content of an element excluding skipped inline subtrees (e.g. code/svg/hidden/editable/gauge-translation).
 */
export function extractTranslatablePlainText(el: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const child = node as Element;
      if (shouldSkipElement(child)) {
        return;
      }
      for (const grand of Array.from(child.childNodes)) {
        walk(grand);
      }
    }
  };
  for (const child of Array.from(el.childNodes)) {
    walk(child);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function isMeaningfulText(text: string, minChars: number): boolean {
  if (text.length < minChars) return false;
  // Skip purely numeric, punctuation, symbol, or URL strings
  if (/^[\d\s.,:%$€£¥+\-*/=<>()[\]{}|\\/_#@!?'"`~^&;]+$/.test(text)) return false;
  if (/^https?:\/\/\S+$/i.test(text)) return false;
  return true;
}

function hasChildBlockElements(el: Element): boolean {
  for (const child of Array.from(el.children)) {
    const tag = child.tagName.toUpperCase();
    if (
      tag === 'P' ||
      tag === 'DIV' ||
      tag === 'SECTION' ||
      tag === 'ARTICLE' ||
      tag === 'UL' ||
      tag === 'OL' ||
      tag === 'TABLE' ||
      tag === 'BLOCKQUOTE' ||
      tag === 'H1' ||
      tag === 'H2' ||
      tag === 'H3' ||
      tag === 'H4' ||
      tag === 'H5' ||
      tag === 'H6'
    ) {
      return true;
    }
  }
  return false;
}

function hasDirectMeaningfulText(el: Element): boolean {
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').trim();
      if (text.length >= 2) return true;
    }
  }
  return false;
}

export function findContentRoots(doc: Document, mainContentOnly: boolean): Element[] {
  if (!doc.body) return [];
  if (!mainContentOnly) return [doc.body];

  // 1. Prefer explicit <article> elements when substantial
  const articles = Array.from(doc.querySelectorAll('article')).filter(
    (a) => !a.parentElement?.closest('article') && (a.textContent?.trim().length ?? 0) >= 40
  );
  if (articles.length > 0) {
    return articles;
  }

  // 2. Prefer <main> or [role="main"]
  const mainEl = doc.querySelector('main, [role="main"]');
  if (mainEl && (mainEl.textContent?.trim().length ?? 0) >= 40) {
    return [mainEl];
  }

  // 3. Heuristic editorial containers
  const heuristic = doc.querySelector(
    '.markdown-body, .post-content, .article-content, .entry-content, #article-content, #content'
  );
  if (heuristic && (heuristic.textContent?.trim().length ?? 0) >= 80) {
    return [heuristic];
  }

  // 4. Fallback to body (still skipping nav/footer/aside/header/etc.)
  return [doc.body];
}

/**
 * Extracts translatable leaf block elements from a document or subtree root.
 */
export function extractTranslatableBlocks(
  rootOrDoc: Document | Element,
  options: ExtractOptions
): Element[] {
  const minChars = options.minChars ?? 2;
  const isDoc = rootOrDoc.nodeType === Node.DOCUMENT_NODE;
  const roots = isDoc
    ? findContentRoots(rootOrDoc as Document, options.mainContentOnly)
    : [rootOrDoc as Element];

  const selected: Element[] = [];
  const selectedSet = new Set<Element>();

  for (const root of roots) {
    if (shouldSkipElement(root)) continue;

    const visit = (el: Element) => {
      if (shouldSkipElement(el)) return;

      const tag = el.tagName.toUpperCase();
      if (BLOCK_CANDIDATE_TAGS.has(tag)) {
        const isGenericContainer = CONTAINER_ONLY_TAGS.has(tag);
        const childBlocks = hasChildBlockElements(el);

        if (childBlocks) {
          // Recurse into child blocks instead of translating outer wrapper
          for (const child of Array.from(el.children)) {
            visit(child);
          }
          return;
        }

        if (isGenericContainer && !hasDirectMeaningfulText(el)) {
          for (const child of Array.from(el.children)) {
            visit(child);
          }
          return;
        }

        const plain = extractTranslatablePlainText(el);
        if (
          isMeaningfulText(plain, minChars) &&
          !isAlreadyTargetLanguage(plain, options.targetLang) &&
          !hasSkippedAncestor(el, root.parentElement) &&
          !selectedSet.has(el)
        ) {
          selected.push(el);
          selectedSet.add(el);
        }
        return;
      }

      for (const child of Array.from(el.children)) {
        visit(child);
      }
    };

    visit(root);
  }

  return selected;
}
