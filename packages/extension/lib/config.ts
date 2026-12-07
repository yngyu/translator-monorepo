import { browser } from "wxt/browser";
import type { FormStyle } from "./client";

export type DisplayMode = "replace" | "bilingual" | "original";

export interface ExtensionConfig {
  apiUrl: string;
  apiKey: string;
  modelName: string;
  form: FormStyle;
  defaultMode: "replace" | "bilingual";
  concurrency: number;
}

export const DEFAULT_CONFIG: ExtensionConfig = {
  apiUrl: "",
  apiKey: "",
  modelName: "plamo-3-translate",
  form: "polite",
  defaultMode: "replace",
  concurrency: 2,
};

export interface PageTranslationStatus {
  active: boolean;
  mode: DisplayMode;
  translating: boolean;
  total: number;
  translated: number;
  failed: number;
  pending: number;
  lastError: string | null;
}

export type ContentMessage =
  | { type: "GET_PAGE_STATUS" }
  | { type: "START_PAGE_TRANSLATION"; mode?: "replace" | "bilingual"; form?: FormStyle }
  | { type: "SET_DISPLAY_MODE"; mode: DisplayMode }
  | { type: "STOP_PAGE_TRANSLATION" };

export type BackgroundMessage =
  | {
      type: "TRANSLATE_TEXT";
      text: string;
      targetLang?: string;
      form?: FormStyle;
    }
  | { type: "GET_CONFIG" }
  | {
      type: "TEST_CONNECTION";
      apiUrl: string;
      apiKey?: string;
      modelName?: string;
    };

export async function loadConfig(): Promise<ExtensionConfig> {
  const local = await browser.storage.local.get(Object.keys(DEFAULT_CONFIG));
  const merged: ExtensionConfig = {
    apiUrl: typeof local.apiUrl === "string" ? local.apiUrl.trim() : DEFAULT_CONFIG.apiUrl,
    apiKey: typeof local.apiKey === "string" ? local.apiKey.trim() : DEFAULT_CONFIG.apiKey,
    modelName:
      typeof local.modelName === "string" && local.modelName.trim()
        ? local.modelName.trim()
        : DEFAULT_CONFIG.modelName,
    form: local.form === "plain" ? "plain" : "polite",
    defaultMode: local.defaultMode === "bilingual" ? "bilingual" : "replace",
    concurrency: clampConcurrency(local.concurrency),
  };

  // Fallback migration from older storage.sync settings if local apiUrl is empty
  if (!merged.apiUrl) {
    try {
      const sync = await browser.storage.sync.get(["apiUrl", "apiKey"]);
      if (typeof sync.apiUrl === "string" && sync.apiUrl.trim()) {
        merged.apiUrl = sync.apiUrl.trim();
        if (typeof sync.apiKey === "string") {
          merged.apiKey = sync.apiKey.trim();
        }
        await browser.storage.local.set({ apiUrl: merged.apiUrl, apiKey: merged.apiKey });
      }
    } catch {
      // storage.sync may be unavailable on temporary Firefox addons
    }
  }

  return merged;
}

export async function saveConfig(partial: Partial<ExtensionConfig>): Promise<ExtensionConfig> {
  const current = await loadConfig();
  const next: ExtensionConfig = {
    ...current,
    ...partial,
    apiUrl: (partial.apiUrl ?? current.apiUrl).trim(),
    apiKey: (partial.apiKey ?? current.apiKey).trim(),
    modelName: (partial.modelName ?? current.modelName).trim() || DEFAULT_CONFIG.modelName,
    form: (partial.form ?? current.form) === "plain" ? "plain" : "polite",
    defaultMode: (partial.defaultMode ?? current.defaultMode) === "bilingual" ? "bilingual" : "replace",
    concurrency: clampConcurrency(partial.concurrency ?? current.concurrency),
  };
  await browser.storage.local.set(next);
  return next;
}

function clampConcurrency(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_CONFIG.concurrency;
  return Math.min(Math.max(Math.round(n), 1), 6);
}
