# PLaMo Translator Monorepo

A monorepo for a PDF translation web application and browser extension powered by the PLaMo-3-Translate 2B model.

## Repository Structure

```text
translator-monorepo/
└── packages/
    ├── web/          # Server-side PDF translation web app (Node.js / Hono)
    │                 # Automatically resumes incomplete jobs from checkpoints after Pod restarts
    ├── pdf-worker/   # BabelDOC + PLaMo-3-Translate PDF translation sidecar worker (Python / FastAPI)
    └── extension/    # Website translation browser extension (Chrome / Firefox / WXT)
```

## Quick Start

```bash
# Switch Node.js version
nvm use

# Install dependencies
pnpm install

# Build all packages
pnpm build
```

### 1. Running the Web App (`packages/web`)

```bash
# Start development server
pnpm dev:web

# Or
cd packages/web
pnpm dev
# Open http://localhost:3000 in your browser
```

### 2. Developing the Browser Extension (`packages/extension`)

```bash
# Start dev mode for Chrome
pnpm dev:ext

# Start dev mode for Firefox
pnpm --filter @translator/extension dev:firefox

# Production build (outputs to .output/chrome-mv3 or .output/firefox-mv2)
pnpm --filter @translator/extension build
pnpm --filter @translator/extension build:firefox
```

Load `.output/chrome-mv3` or `.output/firefox-mv2` from your browser's extension management page (`chrome://extensions/` or `about:debugging`).
