import { ficheFromAnalysis } from "@claake-rat/fiche/build";
import { LAST_KEY, type LastResult, type PickerMessage, type Rect } from "../lib/messages.ts";

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Crops the visible-tab screenshot to the analysed element (CSS pixels × device pixel ratio). */
async function crop(dataUrl: string, rect: Rect, dpr: number) {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const x = Math.max(0, Math.round(rect.x * dpr));
  const y = Math.max(0, Math.round(rect.y * dpr));
  const width = Math.min(bitmap.width - x, Math.round((rect.x + rect.w) * dpr) - x);
  const height = Math.min(bitmap.height - y, Math.round((rect.y + rect.h) * dpr) - y);
  if (width <= 0 || height <= 0) throw new Error("Le composant n'est pas visible à l'écran.");
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return { png: new Uint8Array(await blob.arrayBuffer()), width, height };
}

async function show(result: LastResult) {
  await browser.storage.session.set({ [LAST_KEY]: result });
  await browser.tabs.create({ url: browser.runtime.getURL("/result.html") });
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message: PickerMessage, sender) => {
    const windowId = sender.tab?.windowId;
    if (message.type === "claake-rat:error") return void show({ error: message.message });
    if (message.type !== "claake-rat:analysed" || windowId === undefined) return;
    void (async () => {
      try {
        const shot = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
        const image = await crop(shot, message.rect, message.dpr);
        const fiche = ficheFromAnalysis(message.analysis, {
          capturedAt: new Date().toISOString(),
          capture: { path: "images/capture.png", width: image.width, height: image.height },
        });
        await show({ fiche, png: toBase64(image.png) });
      } catch (error) {
        await show({ error: error instanceof Error ? error.message : String(error) });
      }
    })();
  });
});
