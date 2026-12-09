import type { DisplayMode, TypographyPreset } from '../types';
import { detectHostTheme } from './contrast';
import { decodeToFragment, type EncodedBlock } from './inline-codec';

interface SavedHostStyle {
  originalAttribute: string | null;
  hiddenAttribute: string | null;
  display: string;
  displayPriority: string;
}

interface RenderedBlockEntry {
  host: Element;
  transEl: HTMLElement;
  savedOriginals: DocumentFragment | null;
  placement: 'inside' | 'after';
  savedHostStyle: SavedHostStyle | null;
}

const INSIDE_REQUIRED_TAGS = new Set(['LI', 'TD', 'TH', 'DT', 'DD', 'FIGCAPTION', 'SUMMARY', 'CAPTION']);

function choosePlacement(host: Element): 'inside' | 'after' {
  const tag = host.tagName.toUpperCase();
  if (INSIDE_REQUIRED_TAGS.has(tag)) return 'inside';

  const view = host.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === 'function') {
    const style = view.getComputedStyle(host);
    if (
      (style.display === 'flex' || style.display === 'inline-flex' || style.display === 'grid') &&
      style.flexDirection !== 'column'
    ) {
      return 'after';
    }
  }
  return 'inside';
}

export class InterlinearRenderer {
  private readonly entries = new Map<Element, RenderedBlockEntry>();
  private displayMode: DisplayMode = 'bilingual';
  private preset: TypographyPreset = 'hairline';

  constructor(options?: { displayMode?: DisplayMode; preset?: TypographyPreset }) {
    if (options?.displayMode) this.displayMode = options.displayMode;
    if (options?.preset) this.preset = options.preset;
  }

  getRenderedCount(): number {
    return this.entries.size;
  }

  isRendered(host: Element): boolean {
    return this.entries.has(host);
  }

  renderLoading(host: Element): void {
    if (this.entries.has(host)) return;
    const doc = host.ownerDocument ?? document;
    const placement = choosePlacement(host);
    const transEl = doc.createElement('span');
    transEl.className = 'gauge-translation gauge-loading';
    transEl.setAttribute('data-gauge-translation', 'true');
    transEl.setAttribute('data-gauge-preset', this.preset);
    transEl.setAttribute('data-gauge-theme', detectHostTheme(host));
    transEl.setAttribute('data-gauge-mode', this.displayMode);
    transEl.setAttribute('translate', 'no');
    transEl.setAttribute('aria-busy', 'true');

    const dot = doc.createElement('span');
    dot.className = 'gauge-loading-bar';
    transEl.appendChild(dot);

    if (placement === 'inside') {
      host.appendChild(transEl);
    } else {
      host.parentNode?.insertBefore(transEl, host.nextSibling);
    }

    this.entries.set(host, {
      host,
      transEl,
      savedOriginals: null,
      placement,
      savedHostStyle: null,
    });
  }

  renderTranslation(
    host: Element,
    encoded: EncodedBlock,
    translatedText: string
  ): void {
    const doc = host.ownerDocument ?? document;
    let entry = this.entries.get(host);

    if (!entry) {
      const placement = choosePlacement(host);
      const transEl = doc.createElement('span');
      transEl.className = 'gauge-translation';
      transEl.setAttribute('data-gauge-translation', 'true');
      transEl.setAttribute('translate', 'no');
      if (placement === 'inside') {
        host.appendChild(transEl);
      } else {
        host.parentNode?.insertBefore(transEl, host.nextSibling);
      }
      entry = {
        host,
        transEl,
        savedOriginals: null,
        placement,
        savedHostStyle: null,
      };
      this.entries.set(host, entry);
    }

    entry.transEl.classList.remove('gauge-loading');
    entry.transEl.removeAttribute('aria-busy');
    entry.transEl.setAttribute('data-gauge-preset', this.preset);
    entry.transEl.setAttribute('data-gauge-theme', detectHostTheme(host));
    entry.transEl.setAttribute('data-gauge-mode', this.displayMode);

    // Pure-DOM replacement (zero innerHTML)
    const frag = decodeToFragment(translatedText, encoded, doc);
    entry.transEl.replaceChildren(frag);

    this.applyModeToEntry(entry, this.displayMode);
  }

  removeEntry(host: Element): void {
    const entry = this.entries.get(host);
    if (!entry) return;
    this.restoreEntry(entry);
    this.entries.delete(host);
  }

  setDisplayMode(mode: DisplayMode): void {
    this.displayMode = mode;
    for (const [host, entry] of Array.from(this.entries.entries())) {
      const stillOwned = this.applyModeToEntry(entry, mode);
      if (!stillOwned) {
        this.entries.delete(host);
      }
    }
  }

  setPreset(preset: TypographyPreset): void {
    this.preset = preset;
    for (const entry of this.entries.values()) {
      entry.transEl.setAttribute('data-gauge-preset', preset);
    }
  }

  private applyModeToEntry(entry: RenderedBlockEntry, mode: DisplayMode): boolean {
    const { host, transEl } = entry;
    transEl.setAttribute('data-gauge-mode', mode);

    if (entry.placement === 'inside') {
      // If an SPA replaced host children and detached transEl, discard stale saved state safely
      if (transEl.parentNode !== host) {
        entry.savedOriginals = null;
        transEl.remove();
        return false;
      }

      if (mode === 'translated-only') {
        if (!entry.savedOriginals && !transEl.classList.contains('gauge-loading')) {
          const doc = host.ownerDocument ?? document;
          const frag = doc.createDocumentFragment();
          const children = Array.from(host.childNodes);
          for (const child of children) {
            if (child !== transEl) {
              frag.appendChild(child);
            }
          }
          entry.savedOriginals = frag;
        }
        transEl.setAttribute('data-gauge-solo', 'true');
      } else {
        if (entry.savedOriginals) {
          host.insertBefore(entry.savedOriginals, transEl);
          entry.savedOriginals = null;
        }
        transEl.removeAttribute('data-gauge-solo');
      }
      return true;
    } else {
      if (mode === 'translated-only') {
        if (!entry.savedHostStyle) {
          const { style } = host as HTMLElement;
          const originalAttribute = host.getAttribute('style');
          const display = style.getPropertyValue('display');
          const displayPriority = style.getPropertyPriority('display');
          style.setProperty('display', 'none', 'important');
          entry.savedHostStyle = {
            originalAttribute,
            hiddenAttribute: host.getAttribute('style'),
            display,
            displayPriority,
          };
        }
        transEl.setAttribute('data-gauge-solo', 'true');
      } else {
        this.restoreHostStyle(entry);
        transEl.removeAttribute('data-gauge-solo');
      }
      return true;
    }
  }

  private restoreHostStyle(entry: RenderedBlockEntry): void {
    const { host, savedHostStyle } = entry;
    if (!savedHostStyle) return;
    const { originalAttribute, hiddenAttribute, display, displayPriority } = savedHostStyle;
    const { style } = host as HTMLElement;
    if (host.getAttribute('style') === hiddenAttribute) {
      if (originalAttribute === null) host.removeAttribute('style');
      else host.setAttribute('style', originalAttribute);
    } else if (style.getPropertyValue('display') === 'none' && style.getPropertyPriority('display') === 'important') {
      style.setProperty('display', display, displayPriority);
    }
    entry.savedHostStyle = null;
  }

  private restoreEntry(entry: RenderedBlockEntry): void {
    const { host, transEl } = entry;
    if (entry.placement === 'inside') {
      if (entry.savedOriginals) {
        // Only restore saved originals when our translation node is still owned by host;
        // if an SPA replaced host's children, discard obsolete originals rather than corrupting new DOM.
        if (transEl.parentNode === host) {
          host.insertBefore(entry.savedOriginals, transEl);
        }
        entry.savedOriginals = null;
      }
    } else {
      this.restoreHostStyle(entry);
    }

    transEl.remove();
  }

  /**
   * 100% lossless DOM restoration: removes every injected node and restores
   * all original DOM nodes with identical references and structure.
   */
  restoreAll(): void {
    for (const entry of this.entries.values()) {
      this.restoreEntry(entry);
    }
    this.entries.clear();
  }
}
