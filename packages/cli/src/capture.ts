import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import type { Analysis } from "@claake-rat/fiche";
import { chromium } from "playwright";

export interface CaptureRequest {
  /** http(s) URL, file URL or path of a local HTML file. */
  input: string;
  selector?: string;
  mode: "component" | "page";
  viewport: { width: number; height: number };
  dpr?: number;
}

export interface Capture {
  analysis: Analysis;
  png: Uint8Array;
  pngSize: { width: number; height: number };
}

export function toUrl(input: string): string {
  return /^(https?|file):/i.test(input) ? input : pathToFileURL(resolve(input)).href;
}

/** Opens the page in Playwright's Chromium, runs the engine and takes the screenshot. */
export async function capture(req: CaptureRequest): Promise<Capture> {
  const engine = await readFile(fileURLToPath(import.meta.resolve("@claake-rat/engine/iife")), "utf8");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: req.viewport,
      deviceScaleFactor: req.dpr ?? (req.mode === "component" ? 2 : 1),
    });
    const page = await context.newPage();
    await page.goto(toUrl(req.input), { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // Late requests (lazy images, fonts) often finish after `load`; do not fail on sites that never go idle.
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => undefined);

    await page.evaluate(engine);
    const analysis: Analysis = await page.evaluate(
      ([selector, mode]) => (globalThis as unknown as { __claakeRat: { analyse: (s: string | undefined, o: object) => Analysis } }).__claakeRat.analyse(selector, { mode }),
      [req.selector, req.mode] as const,
    );

    let png: Buffer;
    if (req.mode === "component") {
      const handle = await page.evaluateHandle((selector) => document.querySelector(selector as string), req.selector);
      const element = handle.asElement();
      if (!element) throw new Error(`No element matches "${req.selector}"`);
      png = await element.screenshot({ animations: "disabled" });
    } else {
      png = await page.screenshot({ fullPage: true, animations: "disabled" });
    }
    return { analysis, png, pngSize: { width: png.readUInt32BE(16), height: png.readUInt32BE(20) } };
  } finally {
    await browser.close();
  }
}
