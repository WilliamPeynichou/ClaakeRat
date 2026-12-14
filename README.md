# Claake Rat

Claake Rat explains the design of a web component, a page or a whole site to coding agents, so they can reproduce it faithfully. The CLI and Rust server are available locally; the Chrome/Firefox extension is planned.

- `packages/engine`: in-page analysis (runs in the extension and in Playwright)
- `packages/fiche`: fiche format (zod), Markdown renderers, bundle writer
- `packages/cli`: `claake-rat analyse <url>` (Playwright Chromium)
- `packages/extension`: Chrome/Firefox extension (WXT). Load `packages/extension/.output/chrome-mv3` as an unpacked extension, or `firefox-mv3` from about:debugging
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

## Check a reproduction

```sh
node packages/cli/dist/cli.js check out.zip ./candidate.html --selector "main section" --out check-result
```

The reference can be a ZIP or a bundle directory. The check uses the reference viewport and pixel ratio. For a component, pass `--selector` if the reference selector does not match the candidate. The output directory must be new.

`report.json` combines pixel similarity (40%), structure (25%), relative geometry (15%), visible text (10%) and extracted styles (10%). `diff.png` highlights changed pixels in the overlapping area; the score also penalizes changed image dimensions without resizing. Use the breakdown and listed differences to diagnose problems. This measures a single captured state, not interactions or behavior across viewport sizes.
