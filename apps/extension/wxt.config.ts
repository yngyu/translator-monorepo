import { defineConfig } from "wxt";

export default defineConfig({
  manifest: {
    name: "PLaMo Web & PDF Translator",
    description: "Translate web pages and PDFs using self-hosted PLaMo-3-Translate on llama.cpp",
    version: "0.1.0",
    permissions: ["storage", "activeTab"],
    host_permissions: ["<all_urls>"],
  },
});
