export function markdownToTypst(mdText: string, title = "Translated Document"): string {
  const typstLines: string[] = [
    '#set page(paper: "a4", margin: (x: 2cm, y: 2.5cm), numbering: "1")',
    '#set text(font: ("Noto Sans CJK JP", "Noto Sans JP", "DejaVu Sans"), size: 9.5pt, lang: "ja")',
    '#set par(justify: true, leading: 0.75em, spacing: 1.2em)',
    '#show heading: set text(weight: "bold")',
    '#show heading.where(level: 1): it => block(spacing: 1.8em)[#it]',
    '#show heading.where(level: 2): it => block(spacing: 1.4em)[#it]',
    "",
    `= ${escapeBasic(title)}`,
    "",
  ];

  const lines = mdText.split(/\r?\n/);
  let inCodeBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // 1. Code blocks
    if (trimmed.startsWith("```")) {
      typstLines.push(line);
      inCodeBlock = !inCodeBlock;
      continue;
    }

    if (inCodeBlock) {
      typstLines.push(line);
      continue;
    }

    // 2. Blank line
    if (!trimmed) {
      typstLines.push("");
      continue;
    }

    // 3. Strip HTML comments & raw tags
    let cleaned = line.replace(/<!--[\s\S]*?-->/g, "");
    cleaned = cleaned.replace(/<[^>]+>/g, " ").trim();

    if (!cleaned) {
      continue;
    }

    // 4. Heading (# -> =)
    const headingMatch = cleaned.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const [, hashes, text] = headingMatch;
      const level = "=".repeat(hashes.length);
      const cleanH = sanitizeText(text, true);
      typstLines.push(`${level} ${cleanH}`);
      continue;
    }

    // 5. List item
    const listMatch = cleaned.match(/^(\s*[-*+]\s+|\s*\d+\.\s+)(.*)$/);
    if (listMatch) {
      const [, prefix, itemContent] = listMatch;
      typstLines.push(`${prefix}${sanitizeText(itemContent)}`);
      continue;
    }

    // 6. Quotes (> quote)
    if (cleaned.startsWith(">")) {
      const quoteText = cleaned.replace(/^>\s*/, "").trim();
      typstLines.push(
        `#block(stroke: (left: 2pt + luma(160)), inset: (left: 8pt), outset: (y: 2pt))[#text(fill: luma(80), size: 9pt)[${sanitizeText(quoteText)}]]`
      );
      continue;
    }

    // 7. Regular paragraph
    typstLines.push(sanitizeText(cleaned));
  }

  return typstLines.join("\n");
}

function escapeBasic(text: string): string {
  return text
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/#/g, "\\#")
    .replace(/\$/g, "\\$");
}

function sanitizeText(text: string, isHeading = false): string {
  // 1. Escape Typst labels (<label>) and references (@ref)
  let t = text.replace(/<(?=[a-zA-Z0-9_\-\u3000-\u9fff])/g, "\\<");
  t = t.replace(/@(?=[a-zA-Z0-9_\-])/g, "\\@");

  // 2. Escape Typst special syntax: $, [, ], #
  t = t.replace(/\$/g, "\\$");
  t = t.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
  t = t.replace(/#/g, "\\#");

  // 3. Convert bold: Markdown **text** -> Typst *text*
  if (isHeading) {
    t = t.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*/g, "");
  } else {
    t = t.replace(/\*\*([^*]+)\*\*/g, "*$1*");
    const parts = t.split("*");
    if (parts.length % 2 === 0) {
      t = t.replace(/\*/g, "\\*");
    }
  }

  // 4. Escape all underscores completely (prevents unclosed italic delimiter)
  t = t.replace(/_/g, "\\_");

  return t;
}
