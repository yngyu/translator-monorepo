const apiUrlInput = document.getElementById("api-url") as HTMLInputElement;
const apiKeyInput = document.getElementById("api-key") as HTMLInputElement;
const saveBtn = document.getElementById("save-btn")!;
const statusEl = document.getElementById("save-status")!;

// Load saved config
chrome.storage.sync.get(["apiUrl", "apiKey"], (items) => {
  if (items.apiUrl) apiUrlInput.value = items.apiUrl;
  if (items.apiKey) apiKeyInput.value = items.apiKey;
});

saveBtn.addEventListener("click", () => {
  const apiUrl = apiUrlInput.value.trim();
  const apiKey = apiKeyInput.value.trim();

  if (!apiUrl) {
    statusEl.textContent = "エラー: API URL を入力してください";
    statusEl.style.color = "#dc2626";
    return;
  }

  chrome.storage.sync.set({ apiUrl, apiKey }, () => {
    statusEl.textContent = "設定を保存しました！";
    statusEl.style.color = "#16a34a";
    setTimeout(() => {
      statusEl.textContent = "";
    }, 3000);
  });
});
