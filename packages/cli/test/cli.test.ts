import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createBundle, ficheFromAnalysis, parseFiche } from "@claake-rat/fiche";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { capture } from "../src/capture.ts";

const run = promisify(execFile);
const fixture = (name: string) => fileURLToPath(new URL(`../../engine/test/fixtures/${name}.html`, import.meta.url));
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const BUNDLE_DOC = fileURLToPath(new URL("../../../docs/BUNDLE.md", import.meta.url));

const FIXTURES: [string, string][] = [
  ["hero", "#hero"],
  ["navbar", "#site-header"],
  ["pricing", "#card"],
  ["bento", "#bento"],
  ["buttons", "#buttons"],
];

/** Paths marked "Required: yes" in the contract table. */
async function requiredPaths(): Promise<string[]> {
  const doc = await readFile(BUNDLE_DOC, "utf8");
  return [...doc.matchAll(/^\| `([^`|]+)` \| yes \|/gm)].map((m) => m[1]!);
}

const ALLOWED = [/^fiche\.json$/, /^resume\.md$/, /^fiche\.md$/, /^details\/[a-z0-9._-]+\.md$/, /^images\/[a-z0-9._-]+\.(png|webp|jpg)$/, /^svg\/[a-z0-9._-]+\.svg$/];

describe.each(FIXTURES)("%s: bundle", (name, selector) => {
  it("follows docs/BUNDLE.md and keeps resume.md short", async () => {
    const result = await capture({ input: fixture(name), selector, mode: "component", viewport: { width: 1280, height: 800 } });
    const fiche = ficheFromAnalysis(result.analysis, { capturedAt: "2026-12-14T13:00:00Z", capture: { path: "images/capture.png", ...result.pngSize } });
    const bundle = createBundle(fiche, { "images/capture.png": result.png });
    const paths = Object.keys(bundle);

    for (const required of await requiredPaths()) expect(paths).toContain(required);
    for (const path of paths) expect(ALLOWED.some((re) => re.test(path)), path).toBe(true);
    const expectedDetails = ["details/assets.md", "details/structure.md", "details/styles.md", "details/tokens.md"];
    if (fiche.analysis.motion) expectedDetails.push("details/motion.md");
    expect(paths.filter((p) => p.startsWith("details/")).sort()).toEqual(expectedDetails.sort());
    expect(paths.length).toBeLessThanOrEqual(200);

    const resume = new TextDecoder().decode(bundle["resume.md"]);
    expect(resume.length).toBeLessThan(4500);
    expect(parseFiche(JSON.parse(new TextDecoder().decode(bundle["fiche.json"]))).title).toBe(fiche.title);
    expect([...bundle["images/capture.png"]!.slice(0, 4)]).toEqual([137, 80, 78, 71]);
  });
});

describe("capture", () => {
  it("shoots the element at 2x in component mode", async () => {
    const result = await capture({ input: fixture("pricing"), selector: "#card", mode: "component", viewport: { width: 1280, height: 800 } });
    expect(result.analysis.meta.viewport.dpr).toBe(2);
    expect(result.pngSize).toEqual({ width: result.analysis.tree.box.w * 2, height: result.analysis.tree.box.h * 2 });
  });

  it("shoots the full page at 1x in page mode", async () => {
    const result = await capture({ input: fixture("bento"), mode: "page", viewport: { width: 1280, height: 400 } });
    expect(result.analysis.meta.viewport.dpr).toBe(1);
    expect(result.pngSize.width).toBe(1280);
    expect(result.pngSize.height).toBeGreaterThan(400);
  });
});

describe("claake-rat analyse", () => {
  it("writes the folder and the zip", async () => {
    const out = join(await mkdtemp(join(tmpdir(), "claake-rat-")), "fiche");
    const { stdout } = await run(process.execPath, [CLI, "analyse", fixture("pricing"), "--selector", "#card", "--viewport", "1280x800", "--out", out, "--zip"]);
    expect(stdout).toContain("resume.md");
    expect((await readdir(out)).sort()).toEqual(["details", "fiche.json", "fiche.md", "images", "resume.md", "svg"]);
    const zipped = unzipSync(new Uint8Array(await readFile(`${out}.zip`)));
    expect(Object.keys(zipped)).toContain("images/capture.png");
    expect(Object.keys(zipped)).toContain("svg/n9.svg");
  });

  it("explains a missing selector", async () => {
    await expect(run(process.execPath, [CLI, "analyse", fixture("pricing"), "--mode", "component"])).rejects.toMatchObject({ stderr: expect.stringContaining("needs --selector") });
  });
});
