import { browser } from "wxt/browser";
import { loadConfig, saveConfig } from "../../lib/config";

const apiUrlInput = document.getElementById("api-url") as HTMLInputElement;
const apiKeyInput = document.getElementById("api-key") as HTMLInputElement;
const modelNameInput = document.getElementById("model-name") as HTMLInputElement;
const defaultModeSelect = document.getElementById("default-mode") as HTMLSelectElement;
const formStyleSelect = document.getElementById("form-style") as HTMLSelectElement;
const concurrencyInput = document.getElementById("concurrency") as HTMLInputElement;
const testBtn = document.getElementById("test-btn") as HTMLButtonElement;
const saveBtn = document.getElementById("save-btn") as HTMLButtonElement;
const statusEl = document.getElementById("save-status") as HTMLDivElement;

function setStatus(message: string, color: string): void {
  statusEl.textContent = message;
  statusEl.style.color = color;
}

async function init(): Promise<void> {
  const cfg = await loadConfig();
  apiUrlInput.value = cfg.apiUrl;
  apiKeyInput.value = cfg.apiKey;
  modelNameInput.value = cfg.modelName;
  defaultModeSelect.value = cfg.defaultMode;
  formStyleSelect.value = cfg.form;
  concurrencyInput.value = String(cfg.concurrency);
}

saveBtn.addEventListener("click", async () => {
  const apiUrl = apiUrlInput.value.trim();
  if (!apiUrl) {
    setStatus("エラー: API URL を入力してください", "#dc2626");
    return;
  }

  await saveConfig({
    apiUrl,
    apiKey: apiKeyInput.value.trim(),
    modelName: modelNameInput.value.trim() || "plamo-3-translate",
    defaultMode: defaultModeSelect.value === "bilingual" ? "bilingual" : "replace",
    form: formStyleSelect.value === "plain" ? "plain" : "polite",
    concurrency: Number(concurrencyInput.value) || 2,
  });

  setStatus("設定を保存しました！", "#16a34a");
});

testBtn.addEventListener("click", async () => {
  const apiUrl = apiUrlInput.value.trim();
  if (!apiUrl) {
    setStatus("エラー: 先に API URL を入力してください", "#dc2626");
    return;
  }

  testBtn.disabled = true;
  setStatus("接続テスト中...", "#475569");
  try {
    const res = (await browser.runtime.sendMessage({
      type: "TEST_CONNECTION",
      apiUrl,
      apiKey: apiKeyInput.value.trim(),
      modelName: modelNameInput.value.trim() || "plamo-3-translate",
    })) as { success?: boolean; sample?: string; error?: string } | undefined;

    if (res?.success) {
      setStatus(`接続成功！ ("Hello, world!" → "${res.sample}")`, "#16a34a");
    } else {
      setStatus(`接続失敗: ${res?.error || "不明なエラー"}`, "#dc2626");
    }
  } catch (err: unknown) {
    setStatus(`接続エラー: ${err instanceof Error ? err.message : String(err)}`, "#dc2626");
  } finally {
    testBtn.disabled = false;
  }
});

init();
