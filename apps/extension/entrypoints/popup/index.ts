import { parsePdfToPages, markdownToTypst } from "@translator/pdf-engine";

const pdfDrop = document.getElementById("pdf-drop")!;
const pdfInput = document.getElementById("pdf-input") as HTMLInputElement;
const pdfStatus = document.getElementById("pdf-status")!;
const optionsLink = document.getElementById("open-options")!;

optionsLink.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

pdfDrop.addEventListener("click", () => pdfInput.click());

pdfInput.addEventListener("change", async () => {
  if (!pdfInput.files || !pdfInput.files[0]) return;
  const file = pdfInput.files[0];

  pdfStatus.textContent = `ブラウザ内でパース中: ${file.name}...`;

  try {
    const arrayBuffer = await file.arrayBuffer();

    // ★ 拡張機能側: ブラウザのクライアント側で PDF をパース
    const pages = await parsePdfToPages(arrayBuffer);
    pdfStatus.textContent = `パース完了: 全 ${pages.length} ページ。翻訳中...`;

    const translatedMdParts: string[] = [];

    for (let p = 0; p < pages.length; p++) {
      pdfStatus.textContent = `翻訳中: ページ ${p + 1} / ${pages.length}...`;
      const page = pages[p];

      // Background script 経由で翻訳を呼び出す (CORS 回避)
      const translatableContent = page.markdown;
      const res = await new Promise<any>((resolve) => {
        chrome.runtime.sendMessage(
          { type: "TRANSLATE_TEXT", text: translatableContent },
          resolve
        );
      });

      if (res && res.success) {
        translatedMdParts.push(res.translated);
      } else {
        translatedMdParts.push(page.markdown); // fallback
      }
    }

    pdfStatus.textContent = "翻訳完了！Typst ソース生成中...";
    const fullMd = translatedMdParts.join("\n\n---\n\n");
    const typstSource = markdownToTypst(fullMd, file.name.replace(/\.pdf$/i, ""));

    // ブラウザ側でダウンロードトリガー
    const blob = new Blob([typstSource], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ja_${file.name.replace(/\.pdf$/i, "")}.typ`;
    a.click();
    URL.revokeObjectURL(url);

    pdfStatus.textContent = "ダウンロード完了！";
  } catch (err: any) {
    console.error(err);
    pdfStatus.textContent = `エラー: ${err?.message || String(err)}`;
  }
});
