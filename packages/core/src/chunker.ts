export const BATCH_SEPARATOR = "\n\n<<<DIV>>>\n\n";

/**
 * Checks whether a text should be sent to the LLM or kept as-is (e.g. math equations, numbers).
 */
export function isTranslatableText(text: string): boolean {
  const cleaned = text.trim();
  if (cleaned.length < 4) return false;

  // Numbers, punctuation, section numbers only (e.g. "1.2.3", "(15)")
  if (/^[\d\s.,()\-:;/\\]+$/.test(cleaned)) return false;

  // LaTeX math indicators
  if (
    cleaned.startsWith("$$") ||
    cleaned.startsWith("\\[") ||
    cleaned.startsWith("\\begin{equation}") ||
    cleaned.startsWith("\\begin{align}")
  ) {
    return false;
  }

  // Must contain at least 2 english words (len >= 2)
  const words = cleaned.match(/[A-Za-z]{2,}/g);
  if (!words || words.length < 2) return false;

  // High ratio of math symbols
  const mathChars = cleaned.match(/[=+\-*/^_{}[\]|\\<>∀-⋿]/g);
  if (cleaned.length > 10 && mathChars && mathChars.length / cleaned.length > 0.35) {
    return false;
  }

  return true;
}

export interface BatchItem {
  id: string;
  text: string;
}

export function packBatch(items: BatchItem[], maxChars = 1200): BatchItem[][] {
  const batches: BatchItem[][] = [];
  let currentBatch: BatchItem[] = [];
  let currentLen = 0;

  for (const item of items) {
    const itemLen = item.text.length;
    if (currentBatch.length > 0 && currentLen + itemLen > maxChars) {
      batches.push(currentBatch);
      currentBatch = [item];
      currentLen = itemLen;
    } else {
      currentBatch.push(item);
      currentLen += itemLen;
    }
  }

  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  return batches;
}

export function formatBatchPrompt(items: BatchItem[]): string {
  return items.map((i) => i.text).join(BATCH_SEPARATOR);
}

export function unpackBatchResponse(response: string, expectedCount: number): string[] | null {
  const parts = response.split("<<<DIV>>>").map((p) => p.trim());
  if (parts.length === expectedCount) {
    return parts;
  }
  return null;
}
