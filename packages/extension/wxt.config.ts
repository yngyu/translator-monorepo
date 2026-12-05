import { defineConfig } from "wxt";

export default defineConfig({
  manifest: ({ browser }) => ({
    name: "PLaMo ページ翻訳",
    description:
      "Self-hosted PLaMo-3-Translate (llama.cpp) による高精度な Web ページ翻訳（置換 / 対訳切替・ホバー原文表示対応）",
    version: "0.2.0",
    permissions: ["storage", "activeTab"],
    host_permissions: ["<all_urls>"],
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "plamo-translator@local",
              strict_min_version: "109.0",
              data_collection_permissions: {
                required: ["none"],
              },
            },
          },
        }
      : {}),
  }),
});
