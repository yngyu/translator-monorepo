import { browser } from "wxt/browser";
import type { FormStyle } from "../../lib/client";
import {
  loadConfig,
  saveConfig,
  type ContentMessage,
  type DisplayMode,
  type PageTranslationStatus,
} from "../../lib/config";

const openOptionsLink = document.getElementById("open-options") as HTMLAnchorElement;
const configWarningEl = document.getElementById("config-warning") as HTMLDivElement;
const translateBtn = document.getElementById("translate-btn") as HTMLButtonElement;
const modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("#mode-seg button"));
const formButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("#form-seg button"));
const progressWrap = document.getElementById("progress-wrap") as HTMLDivElement;
const progressFill = document.getElementById("progress-fill") as HTMLDivElement;
const statusText = document.getElementById("status-text") as HTMLDivElement;
const errorText = document.getElementById("error-text") as HTMLDivElement;

let activeTabId: number | null = null;
let selectedMode: "replace" | "bilingual" = "replace";
let selectedForm: FormStyle = "polite";
let currentStatus: PageTranslationStatus | null = null;
let hasApiUrl = false;
let pollTimer: number | null = null;

openOptionsLink.addEventListener("click", (e) => {
  e.preventDefault();
  browser.runtime.openOptionsPage();
});

async function sendToActiveTab(message: ContentMessage): Promise<PageTranslationStatus | null> {
  if (activeTabId === null) return null;
  try {
    const res = (await browser.tabs.sendMessage(activeTabId, message)) as
      | PageTranslationStatus
      | undefined;
    return res ?? null;
  } catch {
    return null;
  }
}

function renderStatus(status: PageTranslationStatus | null): void {
  currentStatus = status;

  for (const btn of formButtons) {
    btn.classList.toggle("active", btn.dataset.form === selectedForm);
  }

  if (!status) {
    translateBtn.disabled = true;
    translateBtn.classList.remove("stop");
    translateBtn.textContent = "このページでは利用できません";
    for (const btn of modeButtons) btn.disabled = true;
    progressWrap.style.display = "none";
    return;
  }

  translateBtn.disabled = !hasApiUrl;
  for (const btn of modeButtons) {
    btn.disabled = !hasApiUrl;
    const mode = btn.dataset.mode as DisplayMode;
    const isActive = status.total > 0 ? status.mode === mode : mode === selectedMode;
    btn.classList.toggle("active", isActive);
  }

  if (status.translating) {
    translateBtn.classList.add("stop");
    translateBtn.textContent = "翻訳を一時停止";
  } else {
    translateBtn.classList.remove("stop");
    translateBtn.textContent =
      status.total > 0 && status.mode !== "original" ? "続きを翻訳 / 再スキャン" : "このページを翻訳";
  }

  if (status.total > 0) {
    progressWrap.style.display = "block";
    const done = status.translated + status.failed;
    const pct = Math.min(100, Math.round((done / status.total) * 100));
    progressFill.style.width = `${pct}%`;

    if (status.mode === "original") {
      statusText.textContent = `原文を表示中（翻訳済キャッシュ: ${status.translated}/${status.total}）`;
    } else if (status.translating) {
      statusText.textContent = `翻訳中: ${status.translated}/${status.total} ブロック (${pct}%)`;
    } else {
      statusText.textContent = `表示範囲を翻訳済: ${status.translated}/${status.total} ブロック（スクロールで続きを自動翻訳）`;
    }
  } else {
    progressWrap.style.display = "none";
  }

  if (status.lastError && status.failed > 0) {
    errorText.textContent = `一部失敗 (${status.failed}件): ${status.lastError}`;
  } else {
    errorText.textContent = "";
  }
}

function startPolling(): void {
  if (pollTimer !== null) return;
  pollTimer = window.setInterval(async () => {
    const status = await sendToActiveTab({ type: "GET_PAGE_STATUS" });
    if (status) {
      renderStatus(status);
      if (!status.translating && pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    }
  }, 800);
}

translateBtn.addEventListener("click", async () => {
  if (!hasApiUrl) {
    browser.runtime.openOptionsPage();
    return;
  }

  if (currentStatus?.translating) {
    const status = await sendToActiveTab({ type: "STOP_PAGE_TRANSLATION" });
    renderStatus(status);
    return;
  }

  const status = await sendToActiveTab({
    type: "START_PAGE_TRANSLATION",
    mode: selectedMode,
    form: selectedForm,
  });
  renderStatus(status);
  if (status?.translating) {
    startPolling();
  }
});

for (const btn of modeButtons) {
  btn.addEventListener("click", async () => {
    const mode = btn.dataset.mode as DisplayMode;
    if (mode === "replace" || mode === "bilingual") {
      selectedMode = mode;
      await saveConfig({ defaultMode: mode });
    }

    if (!currentStatus || currentStatus.total === 0) {
      if (mode !== "original" && hasApiUrl) {
        const status = await sendToActiveTab({
          type: "START_PAGE_TRANSLATION",
          mode,
          form: selectedForm,
        });
        renderStatus(status);
        if (status?.translating) startPolling();
      } else {
        renderStatus(currentStatus);
      }
      return;
    }

    const status = await sendToActiveTab({ type: "SET_DISPLAY_MODE", mode });
    renderStatus(status);
    if (status?.translating) startPolling();
  });
}

for (const btn of formButtons) {
  btn.addEventListener("click", async () => {
    const form = (btn.dataset.form === "plain" ? "plain" : "polite") as FormStyle;
    selectedForm = form;
    await saveConfig({ form });

    if (currentStatus && currentStatus.active && currentStatus.mode !== "original") {
      const status = await sendToActiveTab({
        type: "START_PAGE_TRANSLATION",
        mode: currentStatus.mode,
        form,
      });
      renderStatus(status);
      if (status?.translating) startPolling();
    } else {
      renderStatus(currentStatus);
    }
  });
}

async function init(): Promise<void> {
  const config = await loadConfig();
  hasApiUrl = Boolean(config.apiUrl);
  selectedMode = config.defaultMode;
  selectedForm = config.form;
  configWarningEl.style.display = hasApiUrl ? "none" : "block";

  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  activeTabId = tabs[0]?.id ?? null;

  const status = await sendToActiveTab({ type: "GET_PAGE_STATUS" });
  renderStatus(status);
  if (status?.translating) {
    startPolling();
  }
}

init();
