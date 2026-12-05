export type TargetLanguage = "ja" | "en" | string;
export type FormStyle = "polite" | "plain";

export interface TranslationOptions {
  targetLang?: TargetLanguage;
  form?: FormStyle;
}

export interface ClientConfig {
  apiUrl: string;
  apiKey?: string;
  modelName?: string;
  timeoutMs?: number;
}

export function buildSystemPrompt(options?: TranslationOptions): string {
  const targetLang = options?.targetLang || "ja";
  const form = options?.form || "polite";
  return `[plamo-translate]\ntarget_lang=${targetLang}\nform=${form}`;
}

export class LlamaClient {
  private apiUrl: string;
  private apiKey?: string;
  private modelName: string;
  private timeoutMs: number;

  constructor(config: ClientConfig) {
    let url = config.apiUrl.replace(/\/+$/, "");
    if (!url.endsWith("/v1")) {
      url = `${url}/v1/chat/completions`;
    } else {
      url = `${url}/chat/completions`;
    }
    this.apiUrl = url;
    this.apiKey = config.apiKey;
    this.modelName = config.modelName || "plamo-3-translate";
    this.timeoutMs = config.timeoutMs || 120_000;
  }

  async translate(text: string, options?: TranslationOptions, maxRetries = 2): Promise<string> {
    const trimmed = text.trim();
    if (!trimmed) return "";

    const systemPrompt = buildSystemPrompt(options);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    const payload = {
      model: this.modelName,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: trimmed },
      ],
      temperature: 0.0,
      stream: false,
    };

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await fetch(this.apiUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (res.ok) {
          const data = (await res.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const content = data.choices?.[0]?.message?.content?.trim();
          if (content) return content;
          lastError = new Error("Empty response from translation API");
        } else {
          lastError = new Error(`Translation API returned HTTP ${res.status}`);
        }
      } catch (err) {
        lastError = err;
      } finally {
        clearTimeout(timeoutId);
      }

      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError || "Translation failed"));
  }

  async *translateStream(
    text: string,
    options?: TranslationOptions
  ): AsyncGenerator<string, void, unknown> {
    const trimmed = text.trim();
    if (!trimmed) return;

    const systemPrompt = buildSystemPrompt(options);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    const payload = {
      model: this.modelName,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: trimmed },
      ],
      temperature: 0.0,
      stream: true,
    };

    const res = await fetch(this.apiUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok || !res.body) {
      throw new Error(`Failed to stream translation: HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        const trimmedLine = line.trim();
        if (!trimmedLine || trimmedLine.startsWith(":")) continue;
        if (trimmedLine === "data: [DONE]") return;

        if (trimmedLine.startsWith("data: ")) {
          try {
            const data = JSON.parse(trimmedLine.slice(6));
            const delta = data.choices?.[0]?.delta?.content;
            if (delta) {
              yield delta;
            }
          } catch {
            // Ignore parse errors on chunks
          }
        }
      }
    }

    const trailing = (buffer + decoder.decode()).trim();
    if (trailing.startsWith("data: ") && trailing !== "data: [DONE]") {
      try {
        const data = JSON.parse(trailing.slice(6));
        const delta = data.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      } catch {
        // Ignore parse errors on trailing chunk
      }
    }
  }
}
