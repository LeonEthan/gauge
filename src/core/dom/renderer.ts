import type { DisplayMode, TypographyPreset } from '../types';
import { detectHostTheme } from './contrast';
import { decodeToFragment, type EncodedBlock } from './inline-codec';

interface RenderedBlockEntry {
  host: Element;
  transEl: HTMLElement;
  savedOriginals: DocumentFragment | null;
  placement: 'inside' | 'after';
  prevHostDisplay: string | null;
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
    transEl.className = 'inkline-translation inkline-loading';
    transEl.setAttribute('data-inkline-translation', 'true');
    transEl.setAttribute('data-inkline-preset', this.preset);
    transEl.setAttribute('data-inkline-theme', detectHostTheme(host));
    transEl.setAttribute('data-inkline-mode', this.displayMode);
    transEl.setAttribute('translate', 'no');
    transEl.setAttribute('aria-busy', 'true');

    const dot = doc.createElement('span');
    dot.className = 'inkline-loading-bar';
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
      prevHostDisplay: null,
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
      transEl.className = 'inkline-translation';
      transEl.setAttribute('data-inkline-translation', 'true');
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
        prevHostDisplay: null,
      };
      this.entries.set(host, entry);
    }

    entry.transEl.classList.remove('inkline-loading');
    entry.transEl.removeAttribute('aria-busy');
    entry.transEl.setAttribute('data-inkline-preset', this.preset);
    entry.transEl.setAttribute('data-inkline-theme', detectHostTheme(host));
    entry.transEl.setAttribute('data-inkline-mode', this.displayMode);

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
    for (const entry of this.entries.values()) {
      this.applyModeToEntry(entry, mode);
    }
  }

  setPreset(preset: TypographyPreset): void {
    this.preset = preset;
    for (const entry of this.entries.values()) {
      entry.transEl.setAttribute('data-inkline-preset', preset);
    }
  }

  private applyModeToEntry(entry: RenderedBlockEntry, mode: DisplayMode): void {
    const { host, transEl } = entry;
    transEl.setAttribute('data-inkline-mode', mode);

    if (entry.placement === 'inside') {
      if (mode === 'translated-only') {
        if (!entry.savedOriginals && !transEl.classList.contains('inkline-loading')) {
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
        transEl.setAttribute('data-inkline-solo', 'true');
      } else {
        if (entry.savedOriginals) {
          host.insertBefore(entry.savedOriginals, transEl);
          entry.savedOriginals = null;
        }
        transEl.removeAttribute('data-inkline-solo');
      }
    } else {
      const htmlHost = host as HTMLElement;
      if (mode === 'translated-only') {
        if (entry.prevHostDisplay === null) {
          entry.prevHostDisplay = htmlHost.style.display;
        }
        htmlHost.style.display = 'none';
        transEl.setAttribute('data-inkline-solo', 'true');
      } else {
        if (entry.prevHostDisplay !== null) {
          htmlHost.style.display = entry.prevHostDisplay;
          entry.prevHostDisplay = null;
        }
        transEl.removeAttribute('data-inkline-solo');
      }
    }
  }

  private restoreEntry(entry: RenderedBlockEntry): void {
    const { host, transEl } = entry;
    if (entry.placement === 'inside') {
      if (entry.savedOriginals) {
        if (transEl.parentNode === host) {
          host.insertBefore(entry.savedOriginals, transEl);
        } else {
          host.appendChild(entry.savedOriginals);
        }
        entry.savedOriginals = null;
      }
    } else if (entry.prevHostDisplay !== null) {
      const htmlHost = host as HTMLElement;
      htmlHost.style.display = entry.prevHostDisplay;
      if (!htmlHost.getAttribute('style')) {
        htmlHost.removeAttribute('style');
      }
      entry.prevHostDisplay = null;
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
