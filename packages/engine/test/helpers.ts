import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Analysis, AnalysisNode } from "@claake-rat/fiche";
import type { Browser } from "playwright";

const ENGINE = readFileSync(fileURLToPath(new URL("../dist/engine.iife.js", import.meta.url)), "utf8");

export const fixtureUrl = (name: string) => new URL(`./fixtures/${name}.html`, import.meta.url).href;

type Page = Awaited<ReturnType<Browser["newPage"]>>;

/** Opens a fixture, injects the engine bundle and hands the page to `run`. */
export async function withFixture<T>(browser: Browser, name: string, run: (page: Page) => Promise<T>): Promise<T> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(fixtureUrl(name));
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.evaluate(ENGINE);
    return await run(page);
  } finally {
    await page.close();
  }
}

export function analyseFixture(browser: Browser, name: string, selector?: string, options: object = {}): Promise<Analysis> {
  return withFixture(browser, name, (page) =>
    page.evaluate(
      ([sel, opts]) => (globalThis as unknown as { __claakeRat: { analyse: (s?: string, o?: object) => Analysis } }).__claakeRat.analyse(sel, opts),
      [selector, options] as const,
    ),
  );
}

export function all(node: AnalysisNode): AnalysisNode[] {
  return [node, ...(node.children ?? []).flatMap(all)];
}

export function find(node: AnalysisNode, predicate: (n: AnalysisNode) => boolean): AnalysisNode {
  const found = all(node).find(predicate);
  if (!found) throw new Error("node not found");
  return found;
}
