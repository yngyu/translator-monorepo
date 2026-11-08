import { defineBackground } from "wxt/utils/define-background";
import { LlamaClient, TranslationOptions } from "@translator/core";

export default defineBackground(() => {
  console.log("[Background] PLaMo Translator Service Worker initialized.");

  async function getClient(): Promise<LlamaClient> {
    const data = await chrome.storage.sync.get(["apiUrl", "apiKey"]);
    const apiUrl = (data.apiUrl || "").trim();
    if (!apiUrl) {
      throw new Error("API URL が未設定です。拡張機能の設定画面（Options）でエンドポイントを指定してください。");
    }
    const apiKey = (data.apiKey || "").trim();

    return new LlamaClient({
      apiUrl,
      apiKey,
      timeoutMs: 60_000,
    });
  }

  // Handle messages from content script or popup
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.type === "TRANSLATE_TEXT") {
      (async () => {
        try {
          const client = await getClient();
          const options: TranslationOptions = {
            targetLang: request.targetLang || "ja",
            form: request.form || "polite",
          };
          const translated = await client.translate(request.text, options);
          sendResponse({ success: true, translated });
        } catch (err: any) {
          sendResponse({ success: false, error: err?.message || String(err) });
        }
      })();
      return true; // Keep message channel open for async response
    }

    if (request.type === "GET_CONFIG") {
      chrome.storage.sync.get(["apiUrl", "apiKey"], (items) => {
        sendResponse(items);
      });
      return true;
    }
  });
});
