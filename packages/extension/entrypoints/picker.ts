import { analyse, probeMotion } from "@claake-rat/engine";
import type { AnalysisMode, PickerMessage } from "../lib/messages.ts";

type PickerWindow = Window & { __claakeRatMode?: AnalysisMode; __claakeRatActive?: boolean };

export default defineUnlistedScript(() => {
  const w = window as PickerWindow;
  if (w.__claakeRatActive) return;
  const mode: AnalysisMode = w.__claakeRatMode ?? "component";
  const send = (message: PickerMessage) => void browser.runtime.sendMessage(message);

  function finish(root: Element | null) {
    // Two frames so the page repaints without the picker before probing and taking the screenshot.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void (async () => {
        try {
          const r = root?.getBoundingClientRect() ?? { x: 0, y: 0, width: innerWidth, height: innerHeight };
          const base = root ? analyse(root, { mode: "component" }) : analyse(undefined, { mode });
          const analysis = await probeMotion(base, root ?? document.body, {
            scroll: mode !== "component",
            pointer: true,
          });
          send({
            type: "claake-rat:analysed",
            analysis,
            rect: { x: r.x, y: r.y, w: r.width, h: r.height },
            dpr: devicePixelRatio,
            ...(mode !== "component" && { fullPage: true }),
          });
        } catch (error) {
          send({ type: "claake-rat:error", message: error instanceof Error ? error.message : String(error) });
        }
      })();
    }));
  }
  if (mode === "page" || mode === "dna") return finish(null);

  w.__claakeRatActive = true;
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #6b7c5c;background:rgba(107,124,92,.14);border-radius:3px;display:none";
  const tip = document.createElement("div");
  tip.textContent = "Cliquez sur un composant · ↑ parent · Échap pour annuler";
  tip.style.cssText = "position:fixed;left:50%;bottom:20px;transform:translateX(-50%);pointer-events:none;z-index:2147483647;background:#1c1f18;color:#faf9f5;font:500 13px/1.4 system-ui,sans-serif;padding:8px 14px;border-radius:999px";
  document.documentElement.append(box, tip);

  let current: Element | null = null;
  function place(el: Element) {
    current = el;
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }
  const block = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
  const move = (e: MouseEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el && el !== document.documentElement) place(el);
  };
  const click = (e: MouseEvent) => {
    block(e);
    const el = current;
    stop();
    if (el) {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      finish(el);
    }
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") { block(e); stop(); }
    if (e.key === "ArrowUp" && current?.parentElement && current.parentElement !== document.documentElement) { block(e); place(current.parentElement); }
  };
  const listeners: [string, EventListener][] = [["mousemove", move as EventListener], ["click", click as EventListener],
    ["mousedown", block], ["pointerdown", block], ["mouseup", block], ["keydown", key as EventListener]];
  function stop() {
    for (const [type, fn] of listeners) removeEventListener(type, fn, true);
    box.remove();
    tip.remove();
    w.__claakeRatActive = false;
  }
  for (const [type, fn] of listeners) addEventListener(type, fn, true);
});
