import { convertPdfToMarkdown } from "@versapdf/pdf-to-markdown";
import { isTranslatableText, TranslationBlock } from "@translator/core";

export interface ParsedPdfPage {
  pageNumber: number;
  markdown: string;
  blocks: TranslationBlock[];
}

export async function parsePdfToPages(data: ArrayBuffer | Uint8Array | string): Promise<ParsedPdfPage[]> {
  const result = await convertPdfToMarkdown(data, {
    includePageBreaks: true,
    mergeBrokenLines: true,
  });
  const fullMarkdown = result.markdown;

  // Split markdown into pages
  const rawPages = fullMarkdown.split(/\n\n---\n\n<!--\s*Page\s*\d+\s*-->\n\n|<!--\s*pagebreak\s*-->|\f/i);
  const pages: ParsedPdfPage[] = [];

  for (let i = 0; i < rawPages.length; i++) {
    const pageMd = rawPages[i].trim();
    if (!pageMd) continue;

    const blocks = extractBlocksFromMarkdown(pageMd, i + 1);
    pages.push({
      pageNumber: i + 1,
      markdown: pageMd,
      blocks,
    });
  }

  // If no explicit page breaks were found, treat entire document as single or section-based
  if (pages.length === 0 && fullMarkdown.trim()) {
    pages.push({
      pageNumber: 1,
      markdown: fullMarkdown,
      blocks: extractBlocksFromMarkdown(fullMarkdown, 1),
    });
  }

  return pages;
}

export function extractBlocksFromMarkdown(md: string, pageNumber: number): TranslationBlock[] {
  const lines = md.split(/\r?\n/);
  const blocks: TranslationBlock[] = [];
  let blockIdx = 0;

  let currentParagraph: string[] = [];

  const flushParagraph = () => {
    if (currentParagraph.length > 0) {
      const text = currentParagraph.join(" ").trim();
      if (text) {
        blocks.push({
          id: `p${pageNumber}_b${blockIdx++}`,
          original: text,
          isTranslatable: isTranslatableText(text),
          pageNumber,
        });
      }
      currentParagraph = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();

    // Blank line
    if (!trimmed) {
      flushParagraph();
      continue;
    }

    // Heading (# Header)
    const headingMatch = line.match(/^(#{1,6}\s+)(.*)$/);
    if (headingMatch) {
      flushParagraph();
      const [, prefix, content] = headingMatch;
      blocks.push({
        id: `p${pageNumber}_b${blockIdx++}`,
        original: content.trim(),
        prefix,
        isTranslatable: isTranslatableText(content),
        pageNumber,
      });
      continue;
    }

    // List item (- item or 1. item)
    const listMatch = line.match(/^(\s*[-*+]\s+|\s*\d+\.\s+)(.*)$/);
    if (listMatch) {
      flushParagraph();
      const [, prefix, content] = listMatch;
      blocks.push({
        id: `p${pageNumber}_b${blockIdx++}`,
        original: content.trim(),
        prefix,
        isTranslatable: isTranslatableText(content),
        pageNumber,
      });
      continue;
    }

    // Code blocks
    if (trimmed.startsWith("```")) {
      flushParagraph();
      blocks.push({
        id: `p${pageNumber}_b${blockIdx++}`,
        original: line,
        isTranslatable: false,
        pageNumber,
      });
      continue;
    }

    currentParagraph.push(trimmed);
  }

  flushParagraph();
  return blocks;
}
