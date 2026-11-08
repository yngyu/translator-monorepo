# PLaMo Translator Monorepo

PLaMo-3-Translate 2B モデルを活用した、PDF 翻訳 Web アプリおよび Web サイト翻訳拡張機能のモノレポです。

## リポジトリ構成

```text
translator-monorepo/
├── packages/
│   ├── core/         # 共通 LLM クライアント、プロンプト、バッチ分割ロジック
│   └── pdf-engine/   # PDF 構造化 Markdown 変換 & Typst 組版エンジン
└── apps/
    ├── web/          # サーバー側 PDF 翻訳 Web アプリ (Node.js / Hono)
    │                 # ※ Pod 再起動時もチェックポイントから自動再開する高信頼設計
    └── extension/    # Web サイト & PDF 翻訳ブラウザ拡張機能 (Chrome / Firefox / WXT)
                      # ※ クライアント側（ブラウザ内）で PDF をパース
```

## クイックスタート

```bash
# Node バージョンの切り替え
nvm use

# 依存関係のインストール
pnpm install

# 全パッケージの一括ビルド
pnpm build
```

### 1. Web アプリの起動 (`apps/web`)
```bash
# 開発サーバー起動
pnpm dev:web

# または
cd apps/web
pnpm dev
# ブラウザで http://localhost:3000 にアクセス
```

### 2. ブラウザ拡張機能の開発 (`apps/extension`)
```bash
# Chrome 向け開発起動
pnpm dev:ext

# Firefox 向け開発起動
pnpm --filter @translator/extension dev:firefox

# プロダクションビルド (.output/chrome-mv3 または .output/firefox-mv2 に出力)
pnpm --filter @translator/extension build
pnpm --filter @translator/extension build:firefox
```
ブラウザの拡張機能管理画面（`chrome://extensions/` や `about:debugging`）から、`.output/chrome-mv3` または `.output/firefox-mv2` を読み込んで使用できます。
