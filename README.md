# PLaMo Translator Monorepo

PLaMo-3-Translate 2B モデルを活用した、PDF 翻訳 Web アプリおよび Web サイト翻訳拡張機能のモノレポです。

## リポジトリ構成

```text
translator-monorepo/
└── packages/
    ├── web/          # サーバー側 PDF 翻訳 Web アプリ (Node.js / Hono)
    │                 # ※ Pod 再起動時もチェックポイントから自動再開する高信頼設計
    ├── pdf-worker/   # BabelDOC + PLaMo-3-Translate PDF 翻訳ワーカー (Python / FastAPI)
    └── extension/    # Web サイト翻訳ブラウザ拡張機能 (Chrome / Firefox / WXT)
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

### 1. Web アプリの起動 (`packages/web`)
```bash
# 開発サーバー起動
pnpm dev:web

# または
cd packages/web
pnpm dev
# ブラウザで http://localhost:3000 にアクセス
```

### 2. ブラウザ拡張機能の開発 (`packages/extension`)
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
