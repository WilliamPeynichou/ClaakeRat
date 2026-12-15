import { zipSync } from "fflate";
import { renderAssets, renderDesignSystem, renderMotion, renderStructure, renderStyles, renderTokens } from "./details.ts";
import { renderFiche, renderResume } from "./markdown.ts";
import type { Fiche } from "./schema.ts";

/** Bundle files by path, as described in docs/BUNDLE.md. */
export type Bundle = Record<string, Uint8Array>;

export const MAX_FILES = 200;
const MAX_SVG_FILES = 150;
const PATH = /^(?!\/)(?!.*\.\.)[a-z0-9._/-]+$/;
const IMAGE = /^images\/[a-z0-9._-]+\.(png|webp|jpg)$/;

const utf8 = (text: string) => new TextEncoder().encode(text);

/** `images` maps bundle paths (`images/capture.png`) to image bytes. */
export function createBundle(fiche: Fiche, images: Record<string, Uint8Array> = {}): Bundle {
  const svgs = fiche.analysis.assets.svgs.slice(0, MAX_SVG_FILES);
  const files: Bundle = {
    "fiche.json": utf8(JSON.stringify(fiche)),
    "resume.md": utf8(renderResume(fiche)),
    "fiche.md": utf8(renderFiche(fiche)),
    "details/structure.md": utf8(renderStructure(fiche)),
    "details/styles.md": utf8(renderStyles(fiche)),
    "details/tokens.md": utf8(renderTokens(fiche)),
    "details/assets.md": utf8(renderAssets(fiche)),
    ...(fiche.analysis.designSystem && { "details/design-system.md": utf8(renderDesignSystem(fiche)) }),
    ...(fiche.analysis.motion && { "details/motion.md": utf8(renderMotion(fiche)) }),
  };
  for (const [path, bytes] of Object.entries(images)) {
    if (!IMAGE.test(path)) throw new Error(`Bundle image path not allowed: ${path}`);
    files[path] = bytes;
  }
  for (const svg of svgs) files[`svg/${svg.id}.svg`] = utf8(svg.markup);
  for (const path of Object.keys(files)) if (!PATH.test(path)) throw new Error(`Bundle path not allowed: ${path}`);
  if (Object.keys(files).length > MAX_FILES) throw new Error(`Bundle has more than ${MAX_FILES} files`);
  return files;
}

export async function writeBundle(dir: string, bundle: Bundle): Promise<void> {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  for (const [path, bytes] of Object.entries(bundle)) {
    const target = join(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
}

export function zipBundle(bundle: Bundle): Uint8Array {
  return zipSync(bundle);
}
