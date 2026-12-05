import { browser } from "wxt/browser";
import type { FormStyle } from "./client";
import type { DisplayMode, PageTranslationStatus } from "./config";

const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "SVG",
  "MATH",
  "CANVAS",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "PRE",
  "CODE",
  "KBD",
  "SAMP",
  "VAR",
  "TEXTAREA",
  "INPUT",
  "SELECT",
  "OPTION",
  "AUDIO",
  "VIDEO",
  "IMG",
  "PICTURE",
  "SOURCE",
  "BR",
  "HR",
  "HEAD",
  "META",
  "LINK",
  "TITLE",
]);

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "CAPTION",
  "DD",
  "DETAILS",
  "DIALOG",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

const INLINE_ATOMIC_TAGS = new Set(["CODE", "KBD", "SAMP", "VAR", "MATH", "SVG"]);

interface SerializedBlock {
  promptText: string;
  plainOriginal: string;
  codeNodes: HTMLElement[];
  linkNodes: HTMLAnchorElement[];
}

export interface BlockRecord {
  id: number;
  el: HTMLElement;
  plainOriginal: string;
  promptText: string;
  codeNodes: HTMLElement[];
  linkNodes: HTMLAnchorElement[];
  originalFragment: DocumentFragment | null;
  bilingualNode: HTMLElement | null;
  translatedRaw: string | null;
  state: "pending" | "queued" | "translating" | "done" | "failed";
  inViewport: boolean;
}

export function isTranslatableText(raw: string): boolean {
  const text = raw.replace(/\s+/g, " ").trim();
  if (text.length < 2) return false;

  // Skip pure numbers, dates, punctuation, URLs, emails
  if (/^[\d\s.,:%+\-–—/\\()[\]{}<>|@#*$^~`'\"!?・•]+$/.test(text)) return false;
  if (/^(https?:\/\/|www\.|mailto:)\S+$/i.test(text)) return false;

  const nonSpace = text.replace(/\s+/g, "");
  if (nonSpace.length === 0) return false;

  // Skip text that is already predominantly Japanese (Hiragana / Katakana)
  const kanaMatches = nonSpace.match(/[\u3040-\u309F\u30A0-\u30FF]/g);
  const latinMatches = nonSpace.match(/[A-Za-z]/g);
  const kanaCount = kanaMatches ? kanaMatches.length : 0;
  const latinCount = latinMatches ? latinMatches.length : 0;

  if (kanaCount >= 3 && kanaCount / nonSpace.length >= 0.15) return false;
  if (kanaCount >= 6 && latinCount < kanaCount) return false;

  // Must contain at least 2 letter characters (Latin, CJK ideographs without kana, Cyrillic, Hangul, etc.)
  const letters = nonSpace.match(/\p{L}/gu);
  if (!letters || letters.length < 2) return false;

  return true;
}

function isSkippedElement(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName)) return true;
  if (el.getAttribute("translate") === "no") return true;
  if (el.classList.contains("notranslate")) return true;
  if (el.getAttribute("contenteditable") === "true") return true;
  if (el.hasAttribute("data-plamo-ui") || el.hasAttribute("data-plamo-bilingual")) return true;
  if (el.getAttribute("aria-hidden") === "true") return true;
  return false;
}

function isHiddenElement(el: HTMLElement): boolean {
  if (el.hidden) return true;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return true;
  return false;
}

function hasNestedBlockElement(el: HTMLElement): boolean {
  for (let i = 0; i < el.children.length; i++) {
    const child = el.children[i];
    if (BLOCK_TAGS.has(child.tagName)) return true;
    if (child.tagName === "PRE") return true;
    // Also check one level deeper for inline wrappers around blocks
    if (child instanceof HTMLElement && child.children.length > 0 && !INLINE_ATOMIC_TAGS.has(child.tagName)) {
      if (hasNestedBlockElement(child)) return true;
    }
  }
  return false;
}

function getSingleLinkChild(el: HTMLElement): HTMLAnchorElement | null {
  let anchor: HTMLAnchorElement | null = null;
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      if ((node.textContent || "").trim().length > 0) return null;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const elem = node as Element;
      if (elem.tagName === "A" && !anchor) {
        anchor = elem as HTMLAnchorElement;
      } else {
        return null;
      }
    }
  }
  return anchor;
}

function serializeBlock(el: HTMLElement): SerializedBlock {
  const codeNodes: HTMLElement[] = [];
  const linkNodes: HTMLAnchorElement[] = [];

  function walk(node: Node, insideLink: boolean): string {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent || "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";

    const elem = node as HTMLElement;
    if (elem.hasAttribute("data-plamo-ui") || elem.hasAttribute("data-plamo-bilingual")) return "";
    if (elem.tagName === "BR") return "\n";
    if (elem.tagName === "SCRIPT" || elem.tagName === "STYLE" || elem.tagName === "NOSCRIPT") return "";

    if (INLINE_ATOMIC_TAGS.has(elem.tagName) || elem.getAttribute("translate") === "no") {
      if (codeNodes.length < 12) {
        const idx = codeNodes.length;
        codeNodes.push(elem.cloneNode(true) as HTMLElement);
        return `{c${idx}}`;
      }
      return elem.textContent || "";
    }

    if (elem.tagName === "A" && !insideLink && linkNodes.length < 8) {
      const inner = Array.from(elem.childNodes)
        .map((c) => walk(c, true))
        .join("");
      if (inner.trim()) {
        const idx = linkNodes.length;
        const clone = elem.cloneNode(false) as HTMLAnchorElement;
        linkNodes.push(clone);
        return `<a${idx}>${inner}</a${idx}>`;
      }
      return "";
    }

    return Array.from(elem.childNodes)
      .map((c) => walk(c, insideLink))
      .join("");
  }

  const rawPrompt = Array.from(el.childNodes)
    .map((c) => walk(c, el.tagName === "A"))
    .join("");
  const promptText = rawPrompt.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const plainOriginal = (el.textContent || "").replace(/\s+/g, " ").trim();

  return { promptText, plainOriginal, codeNodes, linkNodes };
}

function renderTranslatedFragment(record: BlockRecord, rawTranslated: string): DocumentFragment {
  const frag = document.createDocumentFragment();

  // Check if all <aN>...</aN> pairs came back cleanly and non-overlapping
  let linksValid = record.linkNodes.length > 0;
  if (linksValid) {
    for (let i = 0; i < record.linkNodes.length; i++) {
      const openRe = new RegExp(`<a${i}>`, "g");
      const closeRe = new RegExp(`</a${i}>`, "g");
      const opens = rawTranslated.match(openRe)?.length || 0;
      const closes = rawTranslated.match(closeRe)?.length || 0;
      const openIdx = rawTranslated.indexOf(`<a${i}>`);
      const closeIdx = rawTranslated.indexOf(`</a${i}>`);
      if (opens !== 1 || closes !== 1 || openIdx >= closeIdx) {
        linksValid = false;
        break;
      }
    }
  }

  const appendTextWithCode = (parent: Node, segment: string) => {
    const tokenRe = /\{c(\d+)\}/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(segment)) !== null) {
      if (match.index > lastIndex) {
        parent.appendChild(document.createTextNode(segment.slice(lastIndex, match.index)));
      }
      const codeIdx = Number(match[1]);
      if (codeIdx >= 0 && codeIdx < record.codeNodes.length) {
        parent.appendChild(record.codeNodes[codeIdx].cloneNode(true));
      }
      lastIndex = tokenRe.lastIndex;
    }
    if (lastIndex < segment.length) {
      parent.appendChild(document.createTextNode(segment.slice(lastIndex)));
    }
  };

  if (!linksValid) {
    const cleaned = rawTranslated.replace(/<\/?a\d+>/g, "");
    appendTextWithCode(frag, cleaned);
    return frag;
  }

  const linkRe = /<a(\d+)>([\s\S]*?)<\/a\1>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(rawTranslated)) !== null) {
    if (match.index > lastIndex) {
      appendTextWithCode(frag, rawTranslated.slice(lastIndex, match.index));
    }
    const linkIdx = Number(match[1]);
    const innerText = match[2];
    if (linkIdx >= 0 && linkIdx < record.linkNodes.length) {
      const linkEl = record.linkNodes[linkIdx].cloneNode(false) as HTMLAnchorElement;
      appendTextWithCode(linkEl, innerText);
      frag.appendChild(linkEl);
    } else {
      appendTextWithCode(frag, innerText);
    }
    lastIndex = linkRe.lastIndex;
  }
  if (lastIndex < rawTranslated.length) {
    appendTextWithCode(frag, rawTranslated.slice(lastIndex));
  }

  return frag;
}

function renderPlainTranslated(record: BlockRecord, rawTranslated: string): string {
  let text = rawTranslated.replace(/<\/?a\d+>/g, "");
  text = text.replace(/\{c(\d+)\}/g, (_m, idxStr) => {
    const idx = Number(idxStr);
    return record.codeNodes[idx]?.textContent || "";
  });
  return text.trim();
}

export class PageTranslator {
  private active = false;
  private mode: DisplayMode = "original";
  private form: FormStyle = "polite";
  private concurrency = 2;
  private nextId = 1;

  private records: BlockRecord[] = [];
  private elementMap = new Map<HTMLElement, BlockRecord>();
  private queue: BlockRecord[] = [];
  private inFlight = 0;
  private runToken = 0;
  private lastError: string | null = null;

  private originalTitle: string | null = null;
  private translatedTitle: string | null = null;

  private intersectionObserver: IntersectionObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private mutationTimer: number | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private onStatusChange: (status: PageTranslationStatus) => void;

  constructor(onStatusChange: (status: PageTranslationStatus) => void) {
    this.onStatusChange = onStatusChange;
  }

  getRecordByElement(el: HTMLElement): BlockRecord | undefined {
    return this.elementMap.get(el);
  }

  getMode(): DisplayMode {
    return this.mode;
  }

  getStatus(): PageTranslationStatus {
    let translated = 0;
    let failed = 0;
    let pending = 0;
    for (const r of this.records) {
      if (r.state === "done") translated++;
      else if (r.state === "failed") failed++;
      else pending++;
    }
    return {
      active: this.active,
      mode: this.mode,
      translating: this.active && (this.inFlight > 0 || this.queue.length > 0),
      total: this.records.length,
      translated,
      failed,
      pending,
      lastError: this.lastError,
    };
  }

  private emitStatus(): void {
    this.onStatusChange(this.getStatus());
  }

  private ensureBilingualStyle(): void {
    if (this.styleEl && this.styleEl.isConnected) return;
    const style = document.createElement("style");
    style.setAttribute("data-plamo-ui", "1");
    style.textContent = `
      [data-plamo-bilingual="1"] {
        display: block;
        margin-top: 0.35em;
        padding-left: 0.6em;
        border-left: 2.5px solid #6366f1;
        color: inherit;
        opacity: 0.92;
        font-weight: 400;
        line-height: 1.65;
        word-break: break-word;
      }
      [data-plamo-translated="1"] {
        transition: background-color 0.15s ease;
      }
      [data-plamo-translated="1"]:hover {
        background-color: rgba(99, 102, 241, 0.08);
        border-radius: 3px;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
    this.styleEl = style;
  }

  async start(mode: "replace" | "bilingual", form: FormStyle, concurrency: number): Promise<void> {
    this.ensureBilingualStyle();
    const formChanged = this.records.length > 0 && this.form !== form;
    this.form = form;
    this.concurrency = Math.min(Math.max(concurrency, 1), 6);
    this.mode = mode;
    this.active = true;
    this.lastError = null;
    this.runToken++;

    if (formChanged) {
      this.resetTranslations();
    }

    this.setupObservers();
    this.scanSubtree(document.body);
    this.applyModeToTranslatedBlocks();
    this.translateTitleIfNeeded();
    this.enqueueVisibleBlocks();
    this.emitStatus();
  }

  setMode(mode: DisplayMode): void {
    this.mode = mode;
    if (mode === "original") {
      this.active = false;
      this.runToken++;
      this.queue = [];
      this.teardownObservers();
      this.restoreAllBlocks();
      this.restoreTitle();
      this.emitStatus();
      return;
    }

    // Switching between replace <-> bilingual
    this.ensureBilingualStyle();
    this.applyModeToTranslatedBlocks();
    if (this.translatedTitle) {
      document.title = this.translatedTitle;
    }

    if (!this.active) {
      this.active = true;
      this.runToken++;
      this.setupObservers();
      this.scanSubtree(document.body);
      this.enqueueVisibleBlocks();
    }
    this.emitStatus();
  }

  stop(): void {
    this.active = false;
    this.runToken++;
    this.queue = [];
    this.teardownObservers();
    for (const r of this.records) {
      if (r.state === "queued" || r.state === "translating") {
        r.state = "pending";
      }
    }
    this.emitStatus();
  }

  private resetTranslations(): void {
    this.restoreAllBlocks();
    this.queue = [];
    for (const r of this.records) {
      r.translatedRaw = null;
      r.state = "pending";
    }
    this.translatedTitle = null;
  }

  private setupObservers(): void {
    if (!this.intersectionObserver) {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          if (!this.active) return;
          let added = false;
          for (const entry of entries) {
            const record = this.elementMap.get(entry.target as HTMLElement);
            if (!record) continue;
            record.inViewport = entry.isIntersecting;
            if (entry.isIntersecting && record.state === "pending") {
              this.enqueueRecord(record);
              added = true;
            }
          }
          if (added) {
            this.sortQueueByViewportProximity();
            this.pumpQueue();
            this.emitStatus();
          }
        },
        { rootMargin: "450px 0px 450px 0px", threshold: 0.01 }
      );
      for (const r of this.records) {
        if (r.el.isConnected) {
          this.intersectionObserver.observe(r.el);
        }
      }
    }

    if (!this.mutationObserver && document.body) {
      this.mutationObserver = new MutationObserver((mutations) => {
        if (!this.active) return;
        let hasNewNodes = false;
        for (const m of mutations) {
          for (const node of Array.from(m.addedNodes)) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              const elem = node as Element;
              if (!elem.hasAttribute("data-plamo-ui") && !elem.hasAttribute("data-plamo-bilingual")) {
                hasNewNodes = true;
                break;
              }
            }
          }
          if (hasNewNodes) break;
        }
        if (hasNewNodes) {
          if (this.mutationTimer !== null) window.clearTimeout(this.mutationTimer);
          this.mutationTimer = window.setTimeout(() => {
            this.mutationTimer = null;
            if (this.active && document.body) {
              this.scanSubtree(document.body);
              this.enqueueVisibleBlocks();
              this.emitStatus();
            }
          }, 400);
        }
      });
      this.mutationObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  private teardownObservers(): void {
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }
    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }
    if (this.mutationTimer !== null) {
      window.clearTimeout(this.mutationTimer);
      this.mutationTimer = null;
    }
  }

  private scanSubtree(root: HTMLElement | null): void {
    if (!root) return;

    const visit = (el: HTMLElement) => {
      if (isSkippedElement(el)) return;
      if (this.elementMap.has(el)) return;
      if (isHiddenElement(el)) return;

      // If this container only wraps a single <a> link (e.g. <li><a href=...>Title</a></li>),
      // descend into the <a> so link attributes/styles remain untouched.
      const singleLink = getSingleLinkChild(el);
      if (singleLink) {
        visit(singleLink);
        return;
      }

      if (hasNestedBlockElement(el)) {
        for (let i = 0; i < el.children.length; i++) {
          const child = el.children[i];
          if (child instanceof HTMLElement) {
            visit(child);
          }
        }
        return;
      }

      // Leaf-ish element (only text and inline children)
      const serialized = serializeBlock(el);
      if (!isTranslatableText(serialized.plainOriginal)) return;

      const record: BlockRecord = {
        id: this.nextId++,
        el,
        plainOriginal: serialized.plainOriginal,
        promptText: serialized.promptText,
        codeNodes: serialized.codeNodes,
        linkNodes: serialized.linkNodes,
        originalFragment: null,
        bilingualNode: null,
        translatedRaw: null,
        state: "pending",
        inViewport: false,
      };
      this.records.push(record);
      this.elementMap.set(el, record);
      if (this.intersectionObserver) {
        this.intersectionObserver.observe(el);
      }
    };

    visit(root);
  }

  private enqueueVisibleBlocks(): void {
    const vh = window.innerHeight || 800;
    for (const r of this.records) {
      if (r.state !== "pending" || !r.el.isConnected) continue;
      const rect = r.el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.bottom >= -450 && rect.top <= vh + 450) {
        r.inViewport = true;
        this.enqueueRecord(r);
      }
    }
    this.sortQueueByViewportProximity();
    this.pumpQueue();
  }

  private enqueueRecord(record: BlockRecord): void {
    if (record.state !== "pending") return;
    record.state = "queued";
    this.queue.push(record);
  }

  private sortQueueByViewportProximity(): void {
    const centerY = (window.innerHeight || 800) / 2;
    this.queue.sort((a, b) => {
      const ra = a.el.getBoundingClientRect();
      const rb = b.el.getBoundingClientRect();
      const da = Math.abs((ra.top + ra.bottom) / 2 - centerY);
      const db = Math.abs((rb.top + rb.bottom) / 2 - centerY);
      return da - db;
    });
  }

  private pumpQueue(): void {
    const token = this.runToken;
    while (this.active && this.inFlight < this.concurrency && this.queue.length > 0) {
      const record = this.queue.shift()!;
      if (!record.el.isConnected) {
        record.state = "pending";
        continue;
      }
      this.inFlight++;
      record.state = "translating";
      this.translateRecord(record, token).finally(() => {
        this.inFlight--;
        if (this.runToken === token && this.active) {
          this.pumpQueue();
        }
        this.emitStatus();
      });
    }
  }

  private async translateRecord(record: BlockRecord, token: number): Promise<void> {
    try {
      const response = (await browser.runtime.sendMessage({
        type: "TRANSLATE_TEXT",
        text: record.promptText,
        targetLang: "ja",
        form: this.form,
      })) as { success?: boolean; translated?: string; error?: string } | undefined;

      if (this.runToken !== token) return;

      if (!response || !response.success || !response.translated) {
        record.state = "failed";
        this.lastError = response?.error || "翻訳に失敗しました";
        return;
      }

      record.translatedRaw = response.translated;
      record.state = "done";
      if (this.mode !== "original") {
        this.renderRecord(record);
      }
    } catch (err: unknown) {
      if (this.runToken !== token) return;
      record.state = "failed";
      this.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  private async translateTitleIfNeeded(): Promise<void> {
    if (this.originalTitle === null) {
      this.originalTitle = document.title;
    }
    if (this.translatedTitle) {
      document.title = this.translatedTitle;
      return;
    }
    if (!this.originalTitle || !isTranslatableText(this.originalTitle)) return;

    const token = this.runToken;
    try {
      const res = (await browser.runtime.sendMessage({
        type: "TRANSLATE_TEXT",
        text: this.originalTitle,
        targetLang: "ja",
        form: this.form,
      })) as { success?: boolean; translated?: string } | undefined;
      if (this.runToken === token && this.active && res?.success && res.translated) {
        this.translatedTitle = res.translated;
        document.title = res.translated;
      }
    } catch {
      // Non-critical
    }
  }

  private restoreTitle(): void {
    if (this.originalTitle !== null) {
      document.title = this.originalTitle;
    }
  }

  private applyModeToTranslatedBlocks(): void {
    for (const r of this.records) {
      if (r.state === "done" && r.translatedRaw !== null && r.el.isConnected) {
        this.renderRecord(r);
      }
    }
  }

  private renderRecord(record: BlockRecord): void {
    if (record.translatedRaw === null) return;
    const el = record.el;

    if (this.mode === "replace") {
      this.removeBilingualNode(record);
      if (!record.originalFragment) {
        const frag = document.createDocumentFragment();
        while (el.firstChild) {
          frag.appendChild(el.firstChild);
        }
        record.originalFragment = frag;
      } else {
        while (el.firstChild) {
          el.removeChild(el.firstChild);
        }
      }
      el.appendChild(renderTranslatedFragment(record, record.translatedRaw));
      el.setAttribute("data-plamo-translated", "1");
    } else if (this.mode === "bilingual") {
      this.restoreOriginalNodes(record);
      el.removeAttribute("data-plamo-translated");

      if (!record.bilingualNode) {
        const span = document.createElement("span");
        span.setAttribute("data-plamo-bilingual", "1");
        span.textContent = renderPlainTranslated(record, record.translatedRaw);
        record.bilingualNode = span;
      } else {
        record.bilingualNode.textContent = renderPlainTranslated(record, record.translatedRaw);
      }

      if (!record.bilingualNode.isConnected) {
        if (el.tagName === "A" || el.tagName === "BUTTON") {
          el.insertAdjacentElement("afterend", record.bilingualNode);
        } else {
          el.appendChild(record.bilingualNode);
        }
      }
    }
  }

  private restoreOriginalNodes(record: BlockRecord): void {
    if (!record.originalFragment) return;
    const el = record.el;
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
    el.appendChild(record.originalFragment);
    record.originalFragment = null;
  }

  private removeBilingualNode(record: BlockRecord): void {
    if (record.bilingualNode && record.bilingualNode.isConnected) {
      record.bilingualNode.remove();
    }
  }

  private restoreAllBlocks(): void {
    for (const r of this.records) {
      this.removeBilingualNode(r);
      this.restoreOriginalNodes(r);
      r.el.removeAttribute("data-plamo-translated");
    }
  }
}
