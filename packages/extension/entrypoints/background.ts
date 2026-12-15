import { ficheFromAnalysis } from "@claake-rat/fiche/build";
import { type LastResult, type PickerMessage, type Rect } from "../lib/messages.ts";
import { saveLastResult } from "../lib/result-store.ts";

const MAX_FULL_PAGE_SLICES = 10;
const MAX_FULL_PAGE_CSS_HEIGHT = 12000;
const MAX_PNG_BYTES = 2_500_000;
const SETTLE_MS = 120;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface EncodedCapture {
  bytes: Uint8Array;
  path: "images/capture.png" | "images/capture.webp" | "images/capture.jpg";
  mimeType: string;
  width: number;
  height: number;
}

async function encodeCanvas(canvas: OffscreenCanvas, preferCompact: boolean): Promise<EncodedCapture> {
  const pngBlob = await canvas.convertToBlob({ type: "image/png" });
  if (!preferCompact || pngBlob.size <= MAX_PNG_BYTES) {
    return {
      bytes: new Uint8Array(await pngBlob.arrayBuffer()),
      path: "images/capture.png",
      mimeType: "image/png",
      width: canvas.width,
      height: canvas.height,
    };
  }
  try {
    const webpBlob = await canvas.convertToBlob({ type: "image/webp", quality: 0.86 });
    if (webpBlob.type === "image/webp" && webpBlob.size < pngBlob.size) {
      return {
        bytes: new Uint8Array(await webpBlob.arrayBuffer()),
        path: "images/capture.webp",
        mimeType: "image/webp",
        width: canvas.width,
        height: canvas.height,
      };
    }
  } catch {
    // WebP encoding unsupported: fall through to JPEG.
  }
  const jpgBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.86 });
  if (jpgBlob.size < pngBlob.size) {
    return {
      bytes: new Uint8Array(await jpgBlob.arrayBuffer()),
      path: "images/capture.jpg",
      mimeType: "image/jpeg",
      width: canvas.width,
      height: canvas.height,
    };
  }
  return {
    bytes: new Uint8Array(await pngBlob.arrayBuffer()),
    path: "images/capture.png",
    mimeType: "image/png",
    width: canvas.width,
    height: canvas.height,
  };
}

async function captureVisible(windowId: number): Promise<string> {
  try {
    return await browser.tabs.captureVisibleTab(windowId, { format: "png" });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND")) {
      await delay(550);
      return browser.tabs.captureVisibleTab(windowId, { format: "png" });
    }
    throw error;
  }
}

async function dataUrlToBitmap(dataUrl: string): Promise<ImageBitmap> {
  return createImageBitmap(await (await fetch(dataUrl)).blob());
}

/** Crops the visible-tab screenshot to the analysed element (CSS pixels × actual capture scale). */
async function crop(dataUrl: string, rect: Rect, viewportWidth: number, dpr: number, preferCompact = false): Promise<EncodedCapture> {
  const bitmap = await dataUrlToBitmap(dataUrl);
  try {
    const scale = viewportWidth > 0 ? bitmap.width / viewportWidth : dpr;
    const x = Math.max(0, Math.round(rect.x * scale));
    const y = Math.max(0, Math.round(rect.y * scale));
    const width = Math.min(bitmap.width - x, Math.round((rect.x + rect.w) * scale) - x);
    const height = Math.min(bitmap.height - y, Math.round((rect.y + rect.h) * scale) - y);
    if (width <= 0 || height <= 0) throw new Error("Le composant n'est pas visible à l'écran.");
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
    return encodeCanvas(canvas, preferCompact);
  } finally {
    bitmap.close();
  }
}

interface PageMetrics {
  scrollX: number;
  scrollY: number;
  scrollHeight: number;
  innerHeight: number;
  innerWidth: number;
}

/** Scrolls through the full page and stitches slices into a single PNG (1x CSS scale when multi-slice). */
async function captureFullPage(tabId: number, windowId: number, dpr: number) {
  const [metricsResult] = await browser.scripting.executeScript({
    target: { tabId },
    func: (): PageMetrics => ({
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      scrollHeight: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0, window.innerHeight),
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
    }),
  });
  const metrics = metricsResult?.result as PageMetrics | undefined;
  if (!metrics || metrics.scrollHeight <= metrics.innerHeight + 2) {
    const shot = await captureVisible(windowId);
    const bitmap = await dataUrlToBitmap(shot);
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
      return encodeCanvas(canvas, true);
    } finally {
      bitmap.close();
    }
  }

  const maxCssHeight = Math.min(metrics.scrollHeight, MAX_FULL_PAGE_CSS_HEIGHT);
  const slices: { bitmap: ImageBitmap; actualY: number }[] = [];
  try {
    let targetY = 0;
    let prevActualY = -1;
    for (let i = 0; i < MAX_FULL_PAGE_SLICES && targetY < maxCssHeight; i++) {
      const [scrollResult] = await browser.scripting.executeScript({
        target: { tabId },
        func: async (y: number, hideFixed: boolean) => {
          const w = window as Window & { __claakeRatHidden?: Array<{ el: HTMLElement; val: string; prio: string }> };
          if (hideFixed && !w.__claakeRatHidden) {
            const hidden: Array<{ el: HTMLElement; val: string; prio: string }> = [];
            for (const el of document.querySelectorAll<HTMLElement>("*")) {
              const pos = getComputedStyle(el).position;
              if (pos === "fixed" || pos === "sticky") {
                hidden.push({ el, val: el.style.getPropertyValue("visibility"), prio: el.style.getPropertyPriority("visibility") });
                el.style.setProperty("visibility", "hidden", "important");
              }
            }
            w.__claakeRatHidden = hidden;
          }
          window.scrollTo({ left: 0, top: y, behavior: "instant" as ScrollBehavior });
          await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
          return window.scrollY;
        },
        args: [targetY, i > 0],
      });
      const actualY = typeof scrollResult?.result === "number" ? scrollResult.result : targetY;
      if (i > 0 && actualY <= prevActualY + 2) break;
      await delay(SETTLE_MS);
      const shot = await captureVisible(windowId);
      slices.push({ bitmap: await dataUrlToBitmap(shot), actualY });
      prevActualY = actualY;
      if (actualY + metrics.innerHeight >= maxCssHeight - 2) break;
      targetY = Math.min(actualY + metrics.innerHeight, Math.max(0, maxCssHeight - metrics.innerHeight));
    }

    const first = slices[0];
    if (!first) throw new Error("Impossible de capturer la page.");
    const last = slices[slices.length - 1]!;
    const captureScale = metrics.innerWidth > 0 ? first.bitmap.width / metrics.innerWidth : dpr;
    // Match CLI 1x full-page scale on multi-slice captures so the PNG fits cleanly in storage.session & ZIP limits.
    const outScale = slices.length > 1 ? Math.min(captureScale, 1) : captureScale;
    const totalCssHeight = Math.min(maxCssHeight, last.actualY + metrics.innerHeight);
    const outWidth = Math.max(1, Math.round(metrics.innerWidth * outScale));
    const outHeight = Math.max(1, Math.round(totalCssHeight * outScale));
    const canvas = new OffscreenCanvas(outWidth, outHeight);
    const ctx = canvas.getContext("2d")!;
    const sliceOutHeight = Math.round(metrics.innerHeight * outScale);

    for (const slice of slices) {
      const destY = Math.round(slice.actualY * outScale);
      ctx.drawImage(slice.bitmap, 0, 0, slice.bitmap.width, slice.bitmap.height, 0, destY, outWidth, sliceOutHeight);
    }
    return encodeCanvas(canvas, true);
  } finally {
    for (const slice of slices) slice.bitmap.close();
    await browser.scripting.executeScript({
      target: { tabId },
      func: (origX: number, origY: number) => {
        const w = window as Window & { __claakeRatHidden?: Array<{ el: HTMLElement; val: string; prio: string }> };
        for (const item of w.__claakeRatHidden ?? []) {
          if (item.val) item.el.style.setProperty("visibility", item.val, item.prio);
          else item.el.style.removeProperty("visibility");
        }
        delete w.__claakeRatHidden;
        window.scrollTo({ left: origX, top: origY, behavior: "instant" as ScrollBehavior });
      },
      args: [metrics.scrollX, metrics.scrollY],
    }).catch(() => undefined);
  }
}

async function show(result: LastResult) {
  await saveLastResult(result);
  await browser.tabs.create({ url: browser.runtime.getURL("/result.html") });
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message: PickerMessage, sender) => {
    const windowId = sender.tab?.windowId;
    const tabId = sender.tab?.id;
    if (message.type === "claake-rat:error") return void show({ error: message.message });
    if (message.type !== "claake-rat:analysed" || windowId === undefined) return;
    void (async () => {
      try {
        let image: EncodedCapture;
        if (message.fullPage && tabId !== undefined) {
          try {
            image = await captureFullPage(tabId, windowId, message.dpr);
          } catch {
            const shot = await captureVisible(windowId);
            image = await crop(shot, message.rect, message.analysis.meta.viewport.width, message.dpr, true);
          }
        } else {
          const shot = await captureVisible(windowId);
          image = await crop(shot, message.rect, message.analysis.meta.viewport.width, message.dpr, false);
        }
        const fiche = ficheFromAnalysis(message.analysis, {
          capturedAt: new Date().toISOString(),
          capture: { path: image.path, width: image.width, height: image.height },
        });
        await show({ fiche, imageBytes: image.bytes, mimeType: image.mimeType });
      } catch (error) {
        await show({ error: error instanceof Error ? error.message : String(error) });
      }
    })();
  });
});
