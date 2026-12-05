import { defineContentScript } from "wxt/utils/define-content-script";

export default defineContentScript({
  matches: ["*://*/*"],
  main() {
    console.log("[ContentScript] PLaMo Translator active on page.");

    // Listen for translation triggers (e.g. selection or inline)
    document.addEventListener("mouseup", handleTextSelection);

    let popupElement: HTMLElement | null = null;

    function removePopup() {
      if (popupElement) {
        popupElement.remove();
        popupElement = null;
      }
    }

    async function handleTextSelection(e: MouseEvent) {
      // If clicking inside the popup, don't remove it
      if (popupElement && popupElement.contains(e.target as Node)) {
        return;
      }
      removePopup();

      const selection = window.getSelection();
      const text = selection?.toString().trim();
      if (!text || text.length < 2) return;

      const range = selection?.getRangeAt(0);
      const rect = range?.getBoundingClientRect();
      if (!rect) return;

      // Create quick translate button/popup
      popupElement = document.createElement("div");
      popupElement.style.position = "absolute";
      popupElement.style.top = `${window.scrollY + rect.bottom + 6}px`;
      popupElement.style.left = `${window.scrollX + rect.left}px`;
      popupElement.style.zIndex = "2147483647";
      popupElement.style.backgroundColor = "#ffffff";
      popupElement.style.color = "#1e293b";
      popupElement.style.border = "1px solid #e2e8f0";
      popupElement.style.borderRadius = "8px";
      popupElement.style.padding = "8px 12px";
      popupElement.style.boxShadow = "0 4px 12px rgba(0,0,0,0.15)";
      popupElement.style.fontSize = "13px";
      popupElement.style.maxWidth = "400px";
      popupElement.style.fontFamily = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
      popupElement.innerHTML = `
        <div style="display:flex; align-items:center; gap:6px; color:#64748b; margin-bottom:4px; font-size:11px;">
          <span>PLaMo 翻訳中...</span>
        </div>
        <div id="plamo-popup-content" style="line-height:1.4;">⏳</div>
      `;

      document.body.appendChild(popupElement);

      // Send message to background script
      chrome.runtime.sendMessage(
        { type: "TRANSLATE_TEXT", text },
        (response) => {
          if (!popupElement) return;
          const contentEl = popupElement.querySelector("#plamo-popup-content");
          if (contentEl) {
            if (response && response.success) {
              contentEl.textContent = response.translated;
            } else {
              contentEl.textContent = "翻訳に失敗しました: " + (response?.error || "不明なエラー");
            }
          }
        }
      );
    }
  },
});
