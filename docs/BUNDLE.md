# Fiche bundle, version 1

A fiche ships as a bundle: a folder or a ZIP with these files.

| Path | Required | Content |
|---|---|---|
| `fiche.json` | yes | The full fiche (JSON, UTF-8) |
| `resume.md` | yes | Level 1: summary for the agent, about 1,000 tokens |
| `fiche.md` | yes | Level 2: the full spec |
| `details/<section>.md` | no | Level 3: one file per section (structure, styles, tokens, assets) |
| `images/<name>.png\|webp\|jpg` | no | Screenshots; `images/capture.png` is the main capture |
| `svg/<name>.svg` | no | SVG markup taken from the page |

## Rules
- Paths use lowercase letters, digits, `.`, `_`, `-` and `/`. No leading `/`, no `..`.
- At most 200 files and 10 MB zipped (server limit). Text files are UTF-8.
- Links between files are relative (`details/styles.md`, `images/capture.png`), so one bundle works from disk, from a ZIP and from the server (`<server>/f/<id>/<path>`).

## `fiche.json` envelope
The server reads only these fields; `packages/fiche` defines the rest.

```json
{
  "schemaVersion": 1,
  "kind": "component",
  "title": "Pricing card, linear.app",
  "source": { "url": "https://linear.app/pricing", "title": "Linear – Pricing", "capturedAt": "2026-12-14T13:00:00Z" },
  "viewport": { "width": 1440, "height": 900, "dpr": 2 }
}
```
`kind` is `component`, `page` or `dna`.
