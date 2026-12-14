import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";

// Run `npm run build` first: the tests use the built extension.
const OUT = fileURLToPath(new URL("../.output/chrome-mv3", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../../engine/test/fixtures/pricing.html", import.meta.url));

/** Injects the built picker into a normal page, with a stub runtime that records the messages. */
async function injectPicker(page: Page, mode: "component" | "page") {
  await page.evaluate((m) => {
    const w = window as unknown as Record<string, unknown>;
    w.__messages = [];
    w.__claakeRatMode = m;
    w.chrome = { runtime: { id: "test", sendMessage: async (msg: unknown) => void (w.__messages as unknown[]).push(msg) } };
  }, mode);
  await page.addScriptTag({ path: join(OUT, "picker.js") });
}

it("picks a component, cancels with Escape, and analyses the page", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`file://${FIXTURE}`);
    const card = (await page.locator("#card").boundingBox())!;

    await injectPicker(page, "component");
    await page.mouse.move(card.x + 4, card.y + card.height - 4);
    await page.keyboard.press("Escape");
    await page.mouse.click(card.x + 4, card.y + card.height - 4);
    expect(await page.evaluate(() => (window as unknown as { __messages: unknown[] }).__messages)).toEqual([]);

    await injectPicker(page, "component");
    await page.mouse.move(card.x + card.width / 2, card.y + 2);
    await page.mouse.click(card.x + card.width / 2, card.y + 2);
    await page.waitForFunction(() => (window as unknown as { __messages: unknown[] }).__messages.length === 1);
    const [picked] = await page.evaluate(() => (window as unknown as { __messages: any[] }).__messages);
    expect(picked.type).toBe("claake-rat:analysed");
    expect(picked.analysis.meta.mode).toBe("component");
    expect(picked.rect.w).toBeGreaterThan(0);
    expect(JSON.stringify(picked.analysis)).not.toContain("Échap pour annuler");

    await injectPicker(page, "page");
    await page.waitForFunction(() => (window as unknown as { __messages: unknown[] }).__messages.length === 1);
    const [whole] = await page.evaluate(() => (window as unknown as { __messages: any[] }).__messages);
    expect(whole.analysis.meta.mode).toBe("page");
  } finally {
    await browser.close();
  }
});

it("loads in Chromium and the result page shows, copies and zips the fiche", async () => {
  const profile = await mkdtemp(join(tmpdir(), "rat-ext-"));
  const context = await chromium.launchPersistentContext(profile, {
    // Extensions need the full Chromium build (new headless), not the headless shell.
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${OUT}`, `--load-extension=${OUT}`],
    acceptDownloads: true,
    permissions: ["clipboard-read", "clipboard-write"],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;

    // A real analysis from the picker, stored the way the background stores it.
    const page = await context.newPage();
    await page.goto(`file://${FIXTURE}`);
    await injectPicker(page, "component");
    const card = (await page.locator("#card").boundingBox())!;
    await page.mouse.click(card.x + card.width / 2, card.y + 2);
    await page.waitForFunction(() => (window as unknown as { __messages: unknown[] }).__messages.length === 1);
    const [msg] = await page.evaluate(() => (window as unknown as { __messages: any[] }).__messages);
    const png = (await page.locator("#card").screenshot()).toString("base64");
    await worker.evaluate(async ({ analysis, png }) => {
      const fiche = { schemaVersion: 1, kind: "component", title: "Test card", source: { url: analysis.meta.url, title: analysis.meta.title, capturedAt: new Date().toISOString() },
        viewport: analysis.meta.viewport, capture: { path: "images/capture.png", width: 10, height: 10 }, analysis };
      await (globalThis as any).chrome.storage.session.set({ last: { fiche, png } });
    }, { analysis: msg.analysis, png });

    const result = await context.newPage();
    await result.goto(`chrome-extension://${id}/result.html`);
    await expect.poll(() => result.locator("#title").textContent()).toBe("Test card");
    expect(await result.locator("#resume").textContent()).toContain("#");
    await result.click("#copy-resume");
    await expect.poll(() => result.evaluate(() => navigator.clipboard.readText())).toContain("#");
    const [download] = await Promise.all([result.waitForEvent("download"), result.click("#zip")]);
    const files = Object.keys(unzipSync(new Uint8Array(await (await import("node:fs/promises")).readFile((await download.path())!))));
    expect(files).toEqual(expect.arrayContaining(["fiche.json", "resume.md", "fiche.md", "images/capture.png"]));
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
