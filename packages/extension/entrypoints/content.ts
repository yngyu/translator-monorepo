import { defineContentScript } from "wxt/utils/define-content-script";
import { browser } from "wxt/browser";
import { PageTranslator, type BlockRecord } from "../lib/pageTranslator";
import {
  loadConfig,
  type ContentMessage,
  type DisplayMode,
  type PageTranslationStatus,
} from "../lib/config";

export default defineContentScript({
  matches: ["*://*/*"],
  main() {
    let shadowHost: HTMLDivElement | null = null;
    let tooltipEl: HTMLDivElement | null = null;
    let tooltipTextEl: HTMLDivElement | null = null;
    let tooltipCopyBtn: HTMLButtonElement | null = null;
    let barEl: HTMLDivElement | null = null;
    let barStatusEl: HTMLSpanElement | null = null;
    let barErrorEl: HTMLDivElement | null = null;
    let barButtons: Record<DisplayMode, HTMLButtonElement> | null = null;
    let barDismissed = false;

    let hoveredRecord: BlockRecord | null = null;
    let hoverTimer: number | null = null;
    let hideTimer: number | null = null;
    let pointerInsideTooltip = false;
    let currentTooltipOriginal = "";

    const translator = new PageTranslator((status) => {
      updateFloatingBar(status);
    });

    function ensureUi(): void {
      if (shadowHost && shadowHost.isConnected) return;

      shadowHost = document.createElement("div");
      shadowHost.setAttribute("data-plamo-ui", "1");
      shadowHost.style.all = "initial";
      shadowHost.style.position = "fixed";
      shadowHost.style.zIndex = "2147483647";
      shadowHost.style.pointerEvents = "none";
      shadowHost.style.inset = "0";

      const shadow = shadowHost.attachShadow({ mode: "open" });
      shadow.innerHTML = `
        <style>
          * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Sans", sans-serif; }
          .tooltip {
            position: fixed;
            display: none;
            max-width: min(460px, calc(100vw - 24px));
            max-height: 260px;
            overflow-y: auto;
            background: rgba(15, 23, 42, 0.96);
            color: #f8fafc;
            border: 1px solid rgba(148, 163, 184, 0.28);
            border-radius: 10px;
            padding: 10px 12px;
            box-shadow: 0 10px 28px rgba(0, 0, 0, 0.32);
            pointer-events: auto;
            font-size: 13px;
            line-height: 1.55;
            backdrop-filter: blur(8px);
          }
          .tooltip-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            margin-bottom: 6px;
            font-size: 11px;
            color: #94a3b8;
          }
          .tooltip-badge {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            font-weight: 600;
            color: #a5b4fc;
          }
          .copy-btn {
            background: rgba(255, 255, 255, 0.08);
            color: #e2e8f0;
            border: 1px solid rgba(255, 255, 255, 0.14);
            border-radius: 5px;
            padding: 2px 7px;
            font-size: 11px;
            cursor: pointer;
          }
          .copy-btn:hover { background: rgba(255, 255, 255, 0.18); }
          .tooltip-body {
            white-space: pre-wrap;
            word-break: break-word;
            user-select: text;
          }
          .bar {
            position: fixed;
            right: 16px;
            bottom: 16px;
            display: none;
            flex-direction: column;
            gap: 6px;
            background: rgba(15, 23, 42, 0.94);
            color: #f8fafc;
            border: 1px solid rgba(148, 163, 184, 0.25);
            border-radius: 12px;
            padding: 8px 10px;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
            pointer-events: auto;
            font-size: 12px;
            backdrop-filter: blur(8px);
          }
          .bar-row {
            display: flex;
            align-items: center;
            gap: 8px;
          }
          .bar-status {
            color: #cbd5e1;
            font-weight: 500;
            white-space: nowrap;
          }
          .seg {
            display: inline-flex;
            background: rgba(255, 255, 255, 0.08);
            border-radius: 7px;
            padding: 2px;
            gap: 2px;
          }
          .seg button {
            background: transparent;
            color: #cbd5e1;
            border: none;
            border-radius: 5px;
            padding: 3px 8px;
            font-size: 11px;
            font-weight: 500;
            cursor: pointer;
          }
          .seg button:hover { color: #ffffff; }
          .seg button.active {
            background: #4f46e5;
            color: #ffffff;
          }
          .close-btn {
            background: transparent;
            border: none;
            color: #94a3b8;
            font-size: 14px;
            line-height: 1;
            cursor: pointer;
            padding: 2px 4px;
          }
          .close-btn:hover { color: #ffffff; }
          .bar-error {
            display: none;
            max-width: 300px;
            font-size: 11px;
            color: #fca5a5;
            word-break: break-word;
          }
        </style>

        <div class="tooltip" id="plamo-tooltip">
          <div class="tooltip-header">
            <span class="tooltip-badge">原文 (PLaMo)</span>
            <button type="button" class="copy-btn" id="plamo-copy-btn">コピー</button>
          </div>
          <div class="tooltip-body" id="plamo-tooltip-body"></div>
        </div>

        <div class="bar" id="plamo-bar">
          <div class="bar-row">
            <span class="bar-status" id="plamo-bar-status">PLaMo</span>
            <div class="seg">
              <button type="button" data-mode="replace">置換</button>
              <button type="button" data-mode="bilingual">対訳</button>
              <button type="button" data-mode="original">原文</button>
            </div>
            <button type="button" class="close-btn" id="plamo-bar-close" title="バーを隠す">×</button>
          </div>
          <div class="bar-error" id="plamo-bar-error"></div>
        </div>
      `;

      tooltipEl = shadow.getElementById("plamo-tooltip") as HTMLDivElement;
      tooltipTextEl = shadow.getElementById("plamo-tooltip-body") as HTMLDivElement;
      tooltipCopyBtn = shadow.getElementById("plamo-copy-btn") as HTMLButtonElement;
      barEl = shadow.getElementById("plamo-bar") as HTMLDivElement;
      barStatusEl = shadow.getElementById("plamo-bar-status") as HTMLSpanElement;
      barErrorEl = shadow.getElementById("plamo-bar-error") as HTMLDivElement;

      const replaceBtn = shadow.querySelector('button[data-mode="replace"]') as HTMLButtonElement;
      const bilingualBtn = shadow.querySelector('button[data-mode="bilingual"]') as HTMLButtonElement;
      const originalBtn = shadow.querySelector('button[data-mode="original"]') as HTMLButtonElement;
      barButtons = { replace: replaceBtn, bilingual: bilingualBtn, original: originalBtn };

      replaceBtn.addEventListener("click", () => {
        hideTooltip();
        translator.setMode("replace");
      });
      bilingualBtn.addEventListener("click", () => {
        hideTooltip();
        translator.setMode("bilingual");
      });
      originalBtn.addEventListener("click", () => {
        hideTooltip();
        translator.setMode("original");
      });

      const closeBtn = shadow.getElementById("plamo-bar-close") as HTMLButtonElement;
      closeBtn.addEventListener("click", () => {
        barDismissed = true;
        if (barEl) barEl.style.display = "none";
      });

      tooltipEl.addEventListener("mouseenter", () => {
        pointerInsideTooltip = true;
        clearHideTimer();
      });
      tooltipEl.addEventListener("mouseleave", () => {
        pointerInsideTooltip = false;
        scheduleHideTooltip();
      });

      tooltipCopyBtn.addEventListener("click", async () => {
        if (!currentTooltipOriginal || !tooltipCopyBtn) return;
        try {
          await navigator.clipboard.writeText(currentTooltipOriginal);
          tooltipCopyBtn.textContent = "コピー済";
          window.setTimeout(() => {
            if (tooltipCopyBtn) tooltipCopyBtn.textContent = "コピー";
          }, 1200);
        } catch {
          // Clipboard may be restricted on http pages
        }
      });

      document.documentElement.appendChild(shadowHost);
    }

    function updateFloatingBar(status: PageTranslationStatus): void {
      if (status.total === 0 && !status.active) return;
      ensureUi();
      if (!barEl || !barStatusEl || !barButtons || !barErrorEl) return;

      if (barDismissed) {
        barEl.style.display = "none";
        return;
      }

      barEl.style.display = "flex";
      for (const mode of ["replace", "bilingual", "original"] as DisplayMode[]) {
        barButtons[mode].classList.toggle("active", status.mode === mode);
      }

      if (status.mode === "original") {
        barStatusEl.textContent = "PLaMo: 原文表示";
      } else if (status.translating) {
        barStatusEl.textContent = `PLaMo 翻訳中 ${status.translated}/${status.total}`;
      } else {
        barStatusEl.textContent = `PLaMo 翻訳済 ${status.translated}/${status.total}`;
      }

      if (status.failed > 0 && status.lastError) {
        barErrorEl.style.display = "block";
        barErrorEl.textContent = `一部失敗 (${status.failed}件): ${status.lastError}`;
      } else {
        barErrorEl.style.display = "none";
        barErrorEl.textContent = "";
      }
    }

    function clearHoverTimer(): void {
      if (hoverTimer !== null) {
        window.clearTimeout(hoverTimer);
        hoverTimer = null;
      }
    }

    function clearHideTimer(): void {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    }

    function hideTooltip(): void {
      clearHoverTimer();
      clearHideTimer();
      hoveredRecord = null;
      if (tooltipEl) {
        tooltipEl.style.display = "none";
      }
    }

    function scheduleHideTooltip(): void {
      clearHideTimer();
      hideTimer = window.setTimeout(() => {
        if (!pointerInsideTooltip) {
          hideTooltip();
        }
      }, 180);
    }

    function showTooltip(record: BlockRecord, anchorRect: DOMRect): void {
      if (translator.getMode() !== "replace") return;
      ensureUi();
      if (!tooltipEl || !tooltipTextEl) return;

      currentTooltipOriginal = record.plainOriginal;
      tooltipTextEl.textContent = record.plainOriginal;
      tooltipEl.style.display = "block";

      // Measure tooltip to position cleanly inside the viewport
      const tipRect = tooltipEl.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 12;

      let left = anchorRect.left;
      if (left + tipRect.width > vw - margin) {
        left = vw - margin - tipRect.width;
      }
      if (left < margin) left = margin;

      let top = anchorRect.bottom + 8;
      if (top + tipRect.height > vh - margin) {
        const above = anchorRect.top - tipRect.height - 8;
        if (above >= margin) {
          top = above;
        } else {
          top = Math.max(margin, vh - margin - tipRect.height);
        }
      }

      tooltipEl.style.left = `${Math.round(left)}px`;
      tooltipEl.style.top = `${Math.round(top)}px`;
    }

    function findTranslatedRecord(target: EventTarget | null): BlockRecord | null {
      if (!(target instanceof Node)) return null;
      const el = target instanceof Element ? target : target.parentElement;
      if (!el) return null;
      const translatedEl = el.closest('[data-plamo-translated="1"]') as HTMLElement | null;
      if (!translatedEl) return null;
      return translator.getRecordByElement(translatedEl) || null;
    }

    // Hover over translated Japanese text -> show original text tooltip
    document.addEventListener(
      "mouseover",
      (e) => {
        if (translator.getMode() !== "replace") return;
        const record = findTranslatedRecord(e.target);
        if (!record) return;

        clearHideTimer();
        if (hoveredRecord === record && tooltipEl?.style.display === "block") return;

        clearHoverTimer();
        hoveredRecord = record;
        hoverTimer = window.setTimeout(() => {
          if (hoveredRecord === record && translator.getMode() === "replace" && record.el.isConnected) {
            showTooltip(record, record.el.getBoundingClientRect());
          }
        }, 280);
      },
      true
    );

    document.addEventListener(
      "mouseout",
      (e) => {
        if (!hoveredRecord) return;
        const related = e.relatedTarget;
        if (related instanceof Node && shadowHost && shadowHost.contains(related)) return;
        const nextRecord = findTranslatedRecord(related);
        if (nextRecord === hoveredRecord) return;
        clearHoverTimer();
        scheduleHideTooltip();
      },
      true
    );

    // Selecting translated Japanese text -> immediately show original text tooltip
    document.addEventListener("mouseup", (e) => {
      if (translator.getMode() !== "replace") return;
      if (e.target instanceof Node && shadowHost && shadowHost.contains(e.target)) return;

      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const selectedText = selection.toString().trim();
      if (!selectedText) return;

      const record = findTranslatedRecord(selection.anchorNode) || findTranslatedRecord(e.target);
      if (!record) return;

      clearHoverTimer();
      clearHideTimer();
      hoveredRecord = record;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      showTooltip(record, rect.width > 0 || rect.height > 0 ? rect : record.el.getBoundingClientRect());
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") hideTooltip();
    });

    window.addEventListener(
      "scroll",
      () => {
        if (!pointerInsideTooltip && tooltipEl?.style.display === "block") {
          hideTooltip();
        }
      },
      { passive: true }
    );

    // Handle commands from extension popup
    browser.runtime.onMessage.addListener((request: unknown, _sender, sendResponse) => {
      if (!request || typeof request !== "object" || !("type" in request)) return;
      const msg = request as ContentMessage;

      if (msg.type === "GET_PAGE_STATUS") {
        sendResponse(translator.getStatus());
        return false;
      }

      if (msg.type === "START_PAGE_TRANSLATION") {
        barDismissed = false;
        (async () => {
          const config = await loadConfig();
          const mode = msg.mode || config.defaultMode;
          const form = msg.form || config.form;
          await translator.start(mode, form, config.concurrency);
          sendResponse(translator.getStatus());
        })().catch((err) => {
          sendResponse({
            ...translator.getStatus(),
            lastError: err instanceof Error ? err.message : String(err),
          });
        });
        return true;
      }

      if (msg.type === "SET_DISPLAY_MODE") {
        barDismissed = false;
        hideTooltip();
        translator.setMode(msg.mode);
        sendResponse(translator.getStatus());
        return false;
      }

      if (msg.type === "STOP_PAGE_TRANSLATION") {
        translator.stop();
        sendResponse(translator.getStatus());
        return false;
      }
    });
  },
});
