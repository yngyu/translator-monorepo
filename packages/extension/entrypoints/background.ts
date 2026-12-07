import { defineBackground } from "wxt/utils/define-background";
import { browser } from "wxt/browser";
import { LlamaClient, type TranslationOptions } from "../lib/client";
import { loadConfig, type BackgroundMessage } from "../lib/config";

const MAX_CACHE_ENTRIES = 2000;

export default defineBackground(() => {
  console.log("[Background] PLaMo Page Translator initialized.");

  const cache = new Map<string, string>();

  function cacheGet(key: string): string | undefined {
    const val = cache.get(key);
    if (val !== undefined) {
      // Refresh LRU order
      cache.delete(key);
      cache.set(key, val);
    }
    return val;
  }

  function cacheSet(key: string, value: string): void {
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(key, value);
  }

  async function handleMessage(request: BackgroundMessage) {
    if (request.type === "TRANSLATE_TEXT") {
      try {
        const config = await loadConfig();
        if (!config.apiUrl) {
          throw new Error("API URL が未設定です。拡張機能の設定画面で llama.cpp のエンドポイントを指定してください。");
        }

        const targetLang = request.targetLang || "ja";
        const form = request.form || config.form;
        const text = (request.text || "").trim();
        if (!text) {
          return { success: true, translated: "", cached: true };
        }

        const cacheKey = `${config.apiUrl}|${config.modelName}|${targetLang}|${form}|${text}`;
        const hit = cacheGet(cacheKey);
        if (hit !== undefined) {
          return { success: true, translated: hit, cached: true };
        }

        const client = new LlamaClient({
          apiUrl: config.apiUrl,
          apiKey: config.apiKey,
          modelName: config.modelName,
          timeoutMs: 60_000,
        });

        const options: TranslationOptions = { targetLang, form };
        const translated = await client.translate(text, options);
        cacheSet(cacheKey, translated);
        return { success: true, translated, cached: false };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return { success: false, error: message };
      }
    }

    if (request.type === "GET_CONFIG") {
      return await loadConfig();
    }

    if (request.type === "TEST_CONNECTION") {
      try {
        const apiUrl = (request.apiUrl || "").trim();
        if (!apiUrl) {
          throw new Error("API URL を入力してください");
        }
        const client = new LlamaClient({
          apiUrl,
          apiKey: (request.apiKey || "").trim(),
          modelName: (request.modelName || "plamo-3-translate").trim() || "plamo-3-translate",
          timeoutMs: 15_000,
        });
        const sample = await client.translate("Hello, world!", { targetLang: "ja", form: "polite" }, 1);
        return { success: true, sample };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return { success: false, error: message };
      }
    }

    return undefined;
  }

  browser.runtime.onMessage.addListener((request: unknown, _sender, sendResponse) => {
    if (!request || typeof request !== "object" || !("type" in request)) return;
    const msg = request as BackgroundMessage;
    if (
      msg.type === "TRANSLATE_TEXT" ||
      msg.type === "GET_CONFIG" ||
      msg.type === "TEST_CONNECTION"
    ) {
      handleMessage(msg)
        .then(sendResponse)
        .catch((err) => {
          sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) });
        });
      return true;
    }
  });
});
