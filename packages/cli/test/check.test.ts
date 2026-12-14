import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const html = (inside: string, width = 300) => `<!doctype html><meta charset="utf-8"><style>section{width:${width}px;height:120px;background:#eee}p{margin:0;padding:4px}</style><section id="sample">${inside}</section>`;

it("checks a real CLI ZIP and a directory, with pixel, style and structure diagnostics", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rat-check-"));
  try {
    const source = join(dir, "source.html");
    const candidate = join(dir, "candidate.html");
    const bundle = join(dir, "bundle");
    await writeFile(source, html("<p>First</p><p>Second</p>"));
    const invoke = (...args: string[]) => run(process.execPath, [cli, ...args]);
    await invoke("analyse", source, "--selector", "#sample", "--viewport", "800x600", "--out", bundle, "--zip");
    const same = join(dir, "same");
    await invoke("check", `${bundle}.zip`, source, "--out", same);
    expect(JSON.parse(await readFile(join(same, "report.json"), "utf8"))).toMatchObject({ score: 100, differenceCount: 0 });
    const changed = join(dir, "changed");
    await writeFile(candidate, html('<p>Inserted</p><p style="color:red">First</p><p>Second</p>', 260).replace('id="sample"', 'id="candidate"'));
    await invoke("check", bundle, candidate, "--selector", "#candidate", "--out", changed);
    const report = JSON.parse(await readFile(join(changed, "report.json"), "utf8"));
    expect(report.score).toBeLessThan(100);
    expect(report.scores.text).toBe(100);
    expect(report.scores.visual).toBeLessThan(100);
    expect(report.differences).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: "structure", message: expect.stringContaining("Added p") }),
      expect.objectContaining({ category: "visual", message: expect.stringContaining("Dimensions") }),
      expect.objectContaining({ category: "style", message: expect.stringContaining("color:") }),
    ]));
    expect((await readFile(join(changed, "diff.png"))).subarray(1, 4).toString()).toBe("PNG");
    const bad = join(dir, "bad.zip");
    await writeFile(bad, "not a ZIP");
    await expect(invoke("check", bad, source)).rejects.toThrow(/central directory|invalid zip/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
