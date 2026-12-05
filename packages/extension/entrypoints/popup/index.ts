const optionsLink = document.getElementById("open-options")!;
const inlineBtn = document.getElementById("inline-translate-btn")!;
const statusEl = document.getElementById("status")!;

optionsLink.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

inlineBtn.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  statusEl.textContent = "準備中（選択テキスト翻訳はページ上でそのまま利用できます）";
});
