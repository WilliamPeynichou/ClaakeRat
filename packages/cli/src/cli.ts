import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { createBundle, ficheFromAnalysis, writeBundle, zipBundle } from "@claake-rat/fiche";
import { capture, toUrl } from "./capture.ts";

const USAGE = `Usage: claake-rat analyse <url-or-html-file> [options]

Options:
  --selector <css>          Component to analyse (component mode)
  --mode component|page     Default: component with --selector, page otherwise
  --viewport <WxH>          Default: 1440x900
  --out <dir>               Output folder. Default: ./claake-rat-<host>
  --zip                     Also write <out>.zip
`;

function parseViewport(value: string): { width: number; height: number } {
  const match = /^(\d{2,5})x(\d{2,5})$/.exec(value);
  if (!match) throw new Error(`Invalid --viewport "${value}", expected WxH like 1440x900`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

function defaultOut(input: string): string {
  const url = new URL(toUrl(input));
  const name = url.protocol === "file:" ? basename(url.pathname).replace(/\.[^.]+$/, "") : url.hostname;
  return `claake-rat-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      selector: { type: "string" },
      mode: { type: "string" },
      viewport: { type: "string", default: "1440x900" },
      out: { type: "string" },
      zip: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, input] = positionals;
  if (values.help || command !== "analyse" || !input) {
    console.log(USAGE);
    process.exit(values.help ? 0 : 1);
  }
  const mode = values.mode ?? (values.selector ? "component" : "page");
  if (mode !== "component" && mode !== "page") throw new Error(`Invalid --mode "${mode}", expected component or page`);
  if (mode === "component" && !values.selector) throw new Error("--mode component needs --selector");
  if (mode === "page" && values.selector) throw new Error("--selector needs component mode");

  const result = await capture({ input, mode, viewport: parseViewport(values.viewport), ...(values.selector && { selector: values.selector }) });
  const fiche = ficheFromAnalysis(result.analysis, {
    capturedAt: new Date().toISOString(),
    capture: { path: "images/capture.png", ...result.pngSize },
  });
  const bundle = createBundle(fiche, { "images/capture.png": result.png });

  const out = values.out ?? defaultOut(input);
  await writeBundle(out, bundle);
  if (values.zip) await writeFile(`${out}.zip`, zipBundle(bundle));

  const chars = (path: string) => `${new TextDecoder().decode(bundle[path]).length} chars`;
  console.log(`${fiche.title}`);
  console.log(`  ${result.analysis.meta.nodeCount} nodes, resume.md ${chars("resume.md")}, fiche.md ${chars("fiche.md")}, ${Object.keys(bundle).length} files`);
  console.log(`  wrote ${out}/${values.zip ? ` and ${out}.zip` : ""}`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(`claake-rat: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
