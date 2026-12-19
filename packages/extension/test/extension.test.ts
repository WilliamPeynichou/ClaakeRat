import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";

// Run `npm run build` first: the tests use the built extension.
const OUT = fileURLToPath(new URL("../.output/chrome-mv3", import.meta.url));
const FIREFOX_OUT = fileURLToPath(new URL("../.output/firefox-mv3", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../../engine/test/fixtures/pricing.html", import.meta.url));

/** Injects the built picker into a normal page, with a stub runtime that records the messages. */
async function injectPicker(page: Page, mode: "component" | "page" | "dna") {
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
    expect(whole.fullPage).toBe(true);

    await injectPicker(page, "dna");
    await page.waitForFunction(() => (window as unknown as { __messages: unknown[] }).__messages.length === 1);
    const [dna] = await page.evaluate(() => (window as unknown as { __messages: any[] }).__messages);
    expect(dna.analysis.meta.mode).toBe("dna");
    expect(dna.fullPage).toBe(true);
    expect(dna.analysis.designSystem).toBeDefined();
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
    const files = Object.keys(unzipSync(new Uint8Array(await readFile((await download.path())!))));
    expect(files).toEqual(expect.arrayContaining(["fiche.json", "resume.md", "fiche.md", "images/capture.png"]));
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

it("sends a private fiche to Claake with one-time pairing without exposing the personal key", async () => {
  const requests: { method: string; url: string; auth?: string; bodyBytes: number }[] = [];
  let keyCounter = 0;
  let ficheCounter = 0;
  let paired = false;
  let activeCode: string | null = null;
  let lastUploadedZip: Uint8Array | null = null;
  const issuedKey = "rat_secretkey1234567890abcdefghijkl";

  const readBody = (req: IncomingMessage) =>
    new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    const body = await readBody(req);
    requests.push({
      method: req.method ?? "",
      url: req.url ?? "",
      auth: req.headers.authorization,
      bodyBytes: body.length,
    });
    const sendJson = (status: number, payload: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(payload));
    };

    if (req.method === "POST" && req.url === "/v1/keys") {
      keyCounter += 1;
      return sendJson(201, { key: issuedKey });
    }
    if (req.method === "POST" && req.url === "/v1/private/fiches") {
      if (req.headers.authorization !== `Bearer ${issuedKey}`) return sendJson(401, { error: "unauthorized" });
      lastUploadedZip = new Uint8Array(body);
      ficheCounter += 1;
      return sendJson(201, { id: `privfiche000000${ficheCounter}` });
    }
    if (req.method === "GET" && req.url === "/v1/pairings/status") {
      if (req.headers.authorization !== `Bearer ${issuedKey}`) return sendJson(401, { error: "unauthorized" });
      return sendJson(200, { paired });
    }
    if (req.method === "POST" && req.url === "/v1/pairings") {
      if (req.headers.authorization !== `Bearer ${issuedKey}`) return sendJson(401, { error: "unauthorized" });
      activeCode = "ABCD-EFGH-2345";
      return sendJson(201, { code: activeCode, expires_at: "2026-12-14T15:00:00Z" });
    }
    return sendJson(404, { error: "not found" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as { port: number };
  const serverUrl = `http://127.0.0.1:${port}`;

  // Verify manifest adds no extra permissions beyond activeTab, scripting and storage.
  const manifest = JSON.parse(await readFile(join(OUT, "manifest.json"), "utf8")) as {
    permissions?: string[];
    host_permissions?: string[];
    action?: { default_area?: string };
  };
  expect(manifest.permissions?.slice().sort()).toEqual(["activeTab", "scripting", "storage"]);
  expect(manifest.host_permissions ?? []).toEqual([]);
  expect(manifest.action?.default_area).toBeUndefined();

  const firefoxManifest = JSON.parse(await readFile(join(FIREFOX_OUT, "manifest.json"), "utf8")) as {
    permissions?: string[];
    host_permissions?: string[];
    action?: { default_area?: string };
  };
  expect(firefoxManifest.permissions?.slice().sort()).toEqual(["activeTab", "scripting", "storage"]);
  expect(firefoxManifest.host_permissions ?? []).toEqual([]);
  expect(firefoxManifest.action?.default_area).toBe("navbar");

  const profile = await mkdtemp(join(tmpdir(), "rat-ext-send-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${OUT}`, `--load-extension=${OUT}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;

    const page = await context.newPage();
    await page.goto(`file://${FIXTURE}`);
    await injectPicker(page, "component");
    const card = (await page.locator("#card").boundingBox())!;
    await page.mouse.click(card.x + card.width / 2, card.y + 2);
    await page.waitForFunction(() => (window as unknown as { __messages: unknown[] }).__messages.length === 1);
    const [msg] = await page.evaluate(() => (window as unknown as { __messages: any[] }).__messages);
    const png = (await page.locator("#card").screenshot()).toString("base64");
    await worker.evaluate(
      async ({ analysis, png }) => {
        const fiche = {
          schemaVersion: 1,
          kind: "component",
          title: "Private card",
          source: { url: analysis.meta.url, title: analysis.meta.title, capturedAt: new Date().toISOString() },
          viewport: analysis.meta.viewport,
          capture: { path: "images/capture.png", width: 10, height: 10 },
          analysis,
        };
        await (globalThis as any).chrome.storage.session.set({ last: { fiche, png } });
      },
      { analysis: msg.analysis, png },
    );

    const result = await context.newPage();
    await result.goto(`chrome-extension://${id}/result.html`);
    await expect.poll(() => result.locator("#title").textContent()).toBe("Private card");

    // Privacy: zero network requests before an explicit user click.
    expect(requests).toEqual([]);

    // Configure local test server URL and capture automatic claake:// link triggers.
    await result.click(".server-config summary");
    await result.fill("#server-url", serverUrl);
    await result.click("#save-server");
    await expect.poll(() => result.locator("#status").textContent()).toContain(serverUrl);
    await result.evaluate(() => {
      const w = window as unknown as { __opened: string[] };
      w.__opened = [];
      const link = document.getElementById("open-claake") as HTMLAnchorElement;
      link.addEventListener("click", (ev) => {
        ev.preventDefault();
        w.__opened.push(link.href);
      });
    });

    // First send: creates key, uploads private ZIP, creates one-time pairing code, opens Claake.
    await result.click("#send-claake");
    await expect.poll(async () => ({
      code: await result.locator("#pair-code").textContent(),
      status: await result.locator("#status").textContent(),
    })).toMatchObject({ code: "ABCD-EFGH-2345" });
    expect(keyCounter).toBe(1);
    expect(ficheCounter).toBe(1);
    expect(requests.some((r) => r.url === "/v1/fiches")).toBe(false);
    expect(Object.keys(unzipSync(lastUploadedZip!))).toEqual(
      expect.arrayContaining(["fiche.json", "resume.md", "fiche.md", "images/capture.png"]),
    );

    // Personal key is never rendered anywhere in the page.
    expect(await result.locator("body").innerText()).not.toContain(issuedKey);

    const openedFirst = await result.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
    expect(openedFirst).toHaveLength(1);
    const firstUrl = new URL(openedFirst[0]!);
    expect(firstUrl.protocol).toBe("claake:");
    expect(firstUrl.searchParams.get("fiche")).toBe("privfiche0000001");
    expect(firstUrl.searchParams.get("pair")).toBe("ABCD-EFGH-2345");
    expect(firstUrl.searchParams.get("server")).toBe(serverUrl);

    // Once Claake claims the one-time code, a second send skips pairing and opens Claake directly.
    paired = true;
    activeCode = null;
    await result.click("#send-claake");
    await expect.poll(() => result.evaluate(() => (window as unknown as { __opened: string[] }).__opened.length)).toBe(2);
    expect(keyCounter).toBe(1);
    expect(ficheCounter).toBe(2);
    expect(await result.locator("#pair-box").isHidden()).toBe(true);
    const openedSecond = await result.evaluate(() => (window as unknown as { __opened: string[] }).__opened[1]!);
    const secondUrl = new URL(openedSecond);
    expect(secondUrl.searchParams.get("fiche")).toBe("privfiche0000002");
    expect(secondUrl.searchParams.get("pair")).toBeNull();
    expect(secondUrl.searchParams.get("server")).toBe(serverUrl);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
