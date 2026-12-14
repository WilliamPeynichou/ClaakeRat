import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { capture } from "./capture.ts";
import { compare } from "./compare.ts";
import { readReference } from "./reference.ts";

export async function check(reference: string, input: string, options: { selector?: string; out?: string }) {
  const { fiche, png } = await readReference(reference);
  const mode = fiche.kind === "component" ? "component" : "page";
  if (mode === "page" && options.selector !== undefined) throw new Error("--selector is only valid for component fiches");
  const selector = options.selector ?? (mode === "component" ? fiche.analysis.meta.rootSelector : undefined);
  if (mode === "component" && !selector) throw new Error("The reference has no component selector; pass --selector");
  const result = await capture({ input, mode, viewport: { width: fiche.viewport.width, height: fiche.viewport.height }, dpr: fiche.viewport.dpr, selector });
  const { report, diffPng } = compare(fiche.analysis, result.analysis, png, result.png);
  const out = options.out ?? "claake-rat-check";
  await mkdir(out);
  await writeFile(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(out, "diff.png"), diffPng);
  return { report, out };
}
