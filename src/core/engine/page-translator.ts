import type {
  DisplayMode,
  GaugeSettings,
  PageTranslationState,
  TypographyPreset,
} from '../types';
import { TranslationCache, type TranslationCacheStore } from '../cache/idb-cache';
import { extractTranslatableBlocks, isElementEligibleInDocument } from '../dom/extractor';
import { encodeInlineMarkup, type EncodedBlock } from '../dom/inline-codec';
import { InterlinearRenderer } from '../dom/renderer';
import { buildPromptVersionKey } from '../transports/prompt';
import { AdaptivePacer } from './adaptive-pacer';
import { BatchQueue } from './batch-queue';

export interface BatchTranslateDelegate {
  serviceSignature: string;
  translateBatch: (
    segments: string[],
    sourceLang: string,
    targetLang: string,
    customStylePrompt: string,
    signal?: AbortSignal
  ) => Promise<string[]>;
}

export interface PageTranslatorOptions {
  doc?: Document;
  settings: GaugeSettings;
  delegate: BatchTranslateDelegate;
  cache?: TranslationCacheStore;
  useLocalCache?: boolean;
  onRemoteCacheHits?: (hits: number) => void;
  rootMargin?: string;
  mutationDebounceMs?: number;
  disableViewportObserver?: boolean;
}

export class PageTranslator {
  private readonly doc: Document;
  private settings: GaugeSettings;
  private delegate: BatchTranslateDelegate;
  private readonly cache: TranslationCacheStore | null;
  private useLocalCache: boolean;
  private readonly renderer: InterlinearRenderer;
  private readonly rootMargin: string;
  private readonly mutationDebounceMs: number;
  private readonly disableViewportObserver: boolean;

  private active = false;
  private abortController: AbortController | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private mutationTimer: ReturnType<typeof setTimeout> | null = null;
  private batchQueue: BatchQueue | null = null;
  private pacer: AdaptivePacer | null = null;

  private readonly trackedBlocks = new Set<Element>();
  private readonly processedBlocks = new Set<Element>();
  private readonly pendingEncode = new Map<Element, EncodedBlock>();
  private readonly listeners = new Set<(state: PageTranslationState) => void>();

  private totalBlocks = 0;
  private completedBlocks = 0;
  private cacheHits = 0;
  private failedBlocks = 0;
  private inFlightBlocks = 0;
  private lastError: string | undefined;

  constructor(options: PageTranslatorOptions) {
    this.doc = options.doc ?? document;
    this.settings = options.settings;
    this.delegate = options.delegate;
    this.cache = options.cache ?? (options.useLocalCache === false ? null : new TranslationCache());
    this.useLocalCache = options.useLocalCache !== false;
    this.rootMargin = options.rootMargin ?? '550px 0px 550px 0px';
    this.mutationDebounceMs = options.mutationDebounceMs ?? 250;
    this.disableViewportObserver = options.disableViewportObserver ?? false;
    this.renderer = new InterlinearRenderer({
      displayMode: this.settings.displayMode,
      preset: this.settings.preset,
    });
  }

  getState(): PageTranslationState {
    return {
      active: this.active,
      translating: this.active && this.inFlightBlocks > 0,
      displayMode: this.settings.displayMode,
      preset: this.settings.preset,
      mainContentOnly: this.settings.mainContentOnly,
      sourceLang: this.settings.sourceLang,
      targetLang: this.settings.targetLang,
      totalBlocks: this.totalBlocks,
      completedBlocks: this.completedBlocks,
      cacheHits: this.cacheHits,
      failedBlocks: this.failedBlocks,
      lastError: this.lastError,
    };
  }

  onStateChange(listener: (state: PageTranslationState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  private emitState(): void {
    const snap = this.getState();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  updateDelegate(delegate: BatchTranslateDelegate): void {
    this.delegate = delegate;
  }

  setUseLocalCache(enabled: boolean): void {
    this.useLocalCache = enabled;
  }

  updateSettings(next: GaugeSettings): void {
    const prev = this.settings;
    this.settings = next;
    this.renderer.setDisplayMode(next.displayMode);
    this.renderer.setPreset(next.preset);

    const needsRestart =
      this.active &&
      (prev.targetLang !== next.targetLang ||
        prev.sourceLang !== next.sourceLang ||
        prev.mainContentOnly !== next.mainContentOnly ||
        prev.activeTransport !== next.activeTransport ||
        prev.customStylePrompt !== next.customStylePrompt);

    if (needsRestart) {
      this.stop();
      this.start();
    } else {
      this.emitState();
    }
  }

  setDisplayMode(mode: DisplayMode): void {
    this.settings = { ...this.settings, displayMode: mode };
    this.renderer.setDisplayMode(mode);
    this.emitState();
  }

  setPreset(preset: TypographyPreset): void {
    this.settings = { ...this.settings, preset };
    this.renderer.setPreset(preset);
    this.emitState();
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.totalBlocks = 0;
    this.completedBlocks = 0;
    this.cacheHits = 0;
    this.failedBlocks = 0;
    this.inFlightBlocks = 0;
    this.lastError = undefined;
    this.trackedBlocks.clear();
    this.processedBlocks.clear();
    this.pendingEncode.clear();

    this.abortController = new AbortController();
    this.pacer = new AdaptivePacer({
      serviceSignature: this.delegate.serviceSignature,
    });
    this.batchQueue = new BatchQueue({
      maxChars: 2400,
      maxItems: 12,
      flushDelayMs: 50,
      pacer: this.pacer,
      translateSegments: (segments, signal) =>
        this.delegate.translateBatch(
          segments,
          this.settings.sourceLang,
          this.settings.targetLang,
          this.settings.customStylePrompt,
          signal
        ),
    });

    // Periodic expired cache cleanup in background
    void this.cache?.pruneExpired?.();

    this.setupObservers();
    const initialBlocks = extractTranslatableBlocks(this.doc, {
      mainContentOnly: this.settings.mainContentOnly,
      targetLang: this.settings.targetLang,
    });
    this.registerBlocks(initialBlocks);
    this.emitState();
  }

  stop(): void {
    if (!this.active && this.renderer.getRenderedCount() === 0) return;
    this.active = false;
    this.abortController?.abort();
    this.abortController = null;
    this.batchQueue?.clear();
    this.batchQueue = null;
    this.pacer = null;

    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    if (this.mutationTimer) {
      clearTimeout(this.mutationTimer);
      this.mutationTimer = null;
    }

    this.renderer.restoreAll();
    this.trackedBlocks.clear();
    this.processedBlocks.clear();
    this.pendingEncode.clear();
    this.inFlightBlocks = 0;
    this.totalBlocks = 0;
    this.completedBlocks = 0;
    this.cacheHits = 0;
    this.failedBlocks = 0;
    this.lastError = undefined;
    this.emitState();
  }

  toggle(): boolean {
    if (this.active) {
      this.stop();
      return false;
    }
    this.start();
    return true;
  }

  private setupObservers(): void {
    if (
      !this.disableViewportObserver &&
      typeof IntersectionObserver !== 'undefined'
    ) {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          if (!this.active) return;
          for (const entry of entries) {
            if (entry.isIntersecting) {
              this.intersectionObserver?.unobserve(entry.target);
              void this.translateBlock(entry.target);
            }
          }
        },
        {
          root: null,
          rootMargin: this.rootMargin,
          threshold: 0,
        }
      );
    }

    if (typeof MutationObserver !== 'undefined' && this.doc.body) {
      const addedNodes: Element[] = [];
      this.mutationObserver = new MutationObserver((mutations) => {
        if (!this.active) return;
        for (const m of mutations) {
          for (const node of Array.from(m.addedNodes)) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const el = node as Element;
            if (el.hasAttribute('data-gauge-translation') || el.closest('[data-gauge-translation]')) {
              continue;
            }
            addedNodes.push(el);
          }
        }
        if (addedNodes.length === 0) return;

        if (this.mutationTimer) clearTimeout(this.mutationTimer);
        this.mutationTimer = setTimeout(() => {
          this.mutationTimer = null;
          if (!this.active) return;
          const batch = addedNodes.splice(0, addedNodes.length);
          const discovered: Element[] = [];
          for (const el of batch) {
            if (!el.isConnected) continue;
            const candidates = extractTranslatableBlocks(el, {
              mainContentOnly: this.settings.mainContentOnly,
              targetLang: this.settings.targetLang,
            });
            for (const block of candidates) {
              if (
                isElementEligibleInDocument(
                  block,
                  this.doc,
                  this.settings.mainContentOnly
                )
              ) {
                discovered.push(block);
              }
            }
          }
          if (discovered.length > 0) {
            this.registerBlocks(discovered);
            this.emitState();
          }
        }, this.mutationDebounceMs);
      });

      this.mutationObserver.observe(this.doc.body, {
        childList: true,
        subtree: true,
      });
    }
  }

  private registerBlocks(blocks: Element[]): void {
    for (const block of blocks) {
      if (this.trackedBlocks.has(block)) continue;
      const encoded = encodeInlineMarkup(block);
      if (!encoded.encodedText) continue;

      this.trackedBlocks.add(block);
      this.pendingEncode.set(block, encoded);
      this.totalBlocks++;

      if (this.intersectionObserver) {
        this.intersectionObserver.observe(block);
      } else {
        void this.translateBlock(block);
      }
    }
  }

  recordExternalCacheHits(count: number): void {
    if (count > 0 && this.active) {
      this.cacheHits += count;
      this.emitState();
    }
  }

  private async translateBlock(block: Element): Promise<void> {
    if (!this.active || this.processedBlocks.has(block) || !block.isConnected) return;
    this.processedBlocks.add(block);

    const encoded = this.pendingEncode.get(block) ?? encodeInlineMarkup(block);
    const signal = this.abortController?.signal;
    const promptVersion = buildPromptVersionKey(this.settings.customStylePrompt);

    const cacheKeyInput = {
      sourceText: encoded.encodedText,
      sourceLang: this.settings.sourceLang,
      targetLang: this.settings.targetLang,
      serviceSignature: this.delegate.serviceSignature,
      promptVersion,
    };

    this.inFlightBlocks++;
    this.emitState();

    try {
      const cached = this.useLocalCache && this.cache ? await this.cache.get(cacheKeyInput) : null;
      if (signal?.aborted || !this.active) return;

      if (cached !== null) {
        this.cacheHits++;
        this.completedBlocks++;
        this.renderer.renderTranslation(block, encoded, cached);
        return;
      }

      this.renderer.renderLoading(block);

      const translated = await this.batchQueue!.enqueue(encoded.encodedText, signal);
      if (signal?.aborted || !this.active) return;

      this.renderer.renderTranslation(block, encoded, translated);
      this.completedBlocks++;
      if (this.useLocalCache && this.cache) {
        void this.cache.set(cacheKeyInput, translated);
      }
    } catch (err) {
      if (signal?.aborted || !this.active) return;
      this.renderer.removeEntry(block);
      this.failedBlocks++;
      this.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      this.inFlightBlocks = Math.max(0, this.inFlightBlocks - 1);
      this.emitState();
    }
  }
}
