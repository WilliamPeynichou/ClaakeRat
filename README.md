# Claake Rat

Claake Rat explains the design of a web component, a page or a whole site to coding agents, so they can reproduce it faithfully. It ships as a free Chrome/Firefox extension, a CLI and a small server (share links + MCP).

- `packages/engine`: in-page analysis (runs in the extension and in Playwright)
- `packages/fiche`: fiche format (zod), Markdown renderers, bundle writer
- `packages/cli`: `claake-rat analyse <url>` (Playwright Chromium)
- `backend/`: Rust server (keys, fiche storage, share links, fidelity scores, MCP)
- `docs/BUNDLE.md`: the fiche bundle contract shared by all parts

## Quick start

```sh
npm install
npm run build        # engine bundle (packages/engine/dist/engine.iife.js) and the CLI
node packages/cli/dist/cli.js analyse https://example.com --selector "main section" --out out --zip
npm run typecheck && npm test
```

Playwright 1.63.0 needs its Chromium once: `npx playwright install chromium`.
