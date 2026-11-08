import { TranslationOptions } from "./types.js";

export function buildSystemPrompt(options?: TranslationOptions): string {
  const targetLang = options?.targetLang || "ja";
  const form = options?.form || "polite";
  return `[plamo-translate]\ntarget_lang=${targetLang}\nform=${form}`;
}
