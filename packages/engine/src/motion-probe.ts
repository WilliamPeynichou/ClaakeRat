import type { Analysis, CursorEffect, MotionAnalysis, ScrollEffect } from "@claake-rat/fiche";
import { selectorFor } from "./selector.ts";

const waitFrames = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface StyleSnap {
  opacity: string;
  transform: string;
  translate: string;
  scale: string;
  rotate: string;
  clipPath: string;
  filter: string;
}

function readSnap(el: Element): StyleSnap {
  const cs = getComputedStyle(el);
  return {
    opacity: cs.opacity,
    transform: cs.transform,
    translate: cs.translate || "none",
    scale: cs.scale || "none",
    rotate: cs.rotate || "none",
    clipPath: cs.clipPath || "none",
    filter: cs.filter || "none",
  };
}

function collectScrollCandidates(): Element[] {
  const set = new Set<Element>();
  const priority = document.querySelectorAll(
    "main section, main article, main figure, h1, h2, [data-aos], [data-scroll], [data-framer-appear-id], [data-projection-id]",
  );
  for (const el of priority) {
    if (set.size >= 80) break;
    const cs = getComputedStyle(el);
    if (cs.display !== "none") set.add(el);
  }
  for (const el of document.querySelectorAll("main *")) {
    if (set.size >= 130) break;
    const cs = getComputedStyle(el);
    if (cs.display === "none") continue;
    const op = Number.parseFloat(cs.opacity);
    if (
      op < 0.99 ||
      cs.transform !== "none" ||
      (cs.clipPath && cs.clipPath !== "none") ||
      (cs.scale && cs.scale !== "none") ||
      (cs.translate && cs.translate !== "none") ||
      cs.position === "sticky" ||
      (cs.willChange && cs.willChange !== "auto")
    ) {
      set.add(el);
    }
  }
  return [...set];
}

/** Non-destructively scrolls through 4 stops across the page to observe live reveal & scrub scroll animations. */
async function probeScrollMotion(): Promise<ScrollEffect[]> {
  const scrollHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
  const maxScroll = scrollHeight - window.innerHeight;
  if (maxScroll < 80) return [];

  const origX = window.scrollX;
  const origY = window.scrollY;
  const candidates = collectScrollCandidates();
  if (candidates.length === 0) return [];

  const stops = [0, 0.25, 0.55, 0.85, 1].map((p) => Math.round(maxScroll * p));
  const uniqueStops = [...new Set(stops)];
  const history = new Map<Element, Array<{ y: number; snap: StyleSnap }>>();

  try {
    for (const targetY of uniqueStops) {
      window.scrollTo({ left: 0, top: targetY, behavior: "instant" as ScrollBehavior });
      await waitFrames();
      await sleep(90);
      const actualY = Math.round(window.scrollY);
      for (const el of candidates) {
        const list = history.get(el) ?? [];
        list.push({ y: actualY, snap: readSnap(el) });
        history.set(el, list);
      }
    }
  } finally {
    window.scrollTo({ left: origX, top: origY, behavior: "instant" as ScrollBehavior });
    await waitFrames();
  }

  const effects: ScrollEffect[] = [];
  const seen = new Set<string>();
  const props: (keyof StyleSnap)[] = ["opacity", "transform", "translate", "scale", "rotate", "clipPath", "filter"];

  for (const [el, samples] of history) {
    if (effects.length >= 18) break;
    if (samples.length < 2) continue;
    const changes: { prop: string; distinct: string[]; firstY: number; lastY: number }[] = [];

    for (const prop of props) {
      const values: string[] = [];
      let firstY = samples[0]!.y;
      let lastY = samples[0]!.y;
      for (const s of samples) {
        const v = s.snap[prop];
        if (values.length === 0 || values[values.length - 1] !== v) {
          values.push(v);
          if (values.length === 2) firstY = s.y;
          lastY = s.y;
        }
      }
      const unique = [...new Set(values)];
      if (unique.length >= 2) {
        const cssName = prop === "clipPath" ? "clip-path" : prop;
        changes.push({ prop: cssName, distinct: unique, firstY, lastY });
      }
    }

    if (changes.length === 0) continue;
    const sel = selectorFor(el);
    if (seen.has(sel)) continue;
    seen.add(sel);

    const isScrub = changes.some((c) => c.distinct.length >= 3);
    const kind: ScrollEffect["kind"] = isScrub ? "scrub" : "reveal";
    const summary = changes
      .slice(0, 3)
      .map((c) => `${c.prop}: ${c.distinct[0]} → ${c.distinct[c.distinct.length - 1]}`)
      .join(", ");
    const firstChange = changes[0]!;
    const label = el.textContent?.trim().replace(/\s+/g, " ").slice(0, 40) || undefined;
    effects.push({
      selector: sel,
      kind,
      ...(label && { label }),
      details: `${summary} (scroll y≈${firstChange.firstY}–${firstChange.lastY}px)`,
    });
  }

  return effects;
}

interface PointerSnap {
  transform: string;
  translate: string;
  left: string;
  top: string;
  opacity: string;
}

function readPointerSnap(el: Element): PointerSnap {
  const cs = getComputedStyle(el);
  return {
    transform: cs.transform,
    translate: cs.translate || "none",
    left: cs.left,
    top: cs.top,
    opacity: cs.opacity,
  };
}

/** Dispatches non-destructive pointermove/mousemove sweeps to detect custom cursors, floating badges and magnetic elements. */
async function probePointerMotion(root: Element, fullDoc: boolean): Promise<CursorEffect[]> {
  const scope = fullDoc ? document.body : root;
  const candidates = new Set<Element>();

  for (const el of scope.querySelectorAll("*")) {
    if (candidates.size >= 80) break;
    const cs = getComputedStyle(el);
    if (cs.display === "none") continue;
    const isFollower =
      (cs.pointerEvents === "none" && (cs.position === "fixed" || cs.position === "absolute")) ||
      (cs.willChange && cs.willChange.includes("transform")) ||
      el.hasAttribute("data-cursor") ||
      /cursor|follower|magnetic|spotlight/i.test(String(el.className || "") + " " + el.id);
    if (isFollower) candidates.add(el);
  }

  // Also include siblings of any visible <canvas> (e.g. "Click & hold" floating badge)
  const stages: Element[] = [];
  for (const canvas of scope.querySelectorAll("canvas")) {
    const r = canvas.getBoundingClientRect();
    if (r.width >= 80 && r.height >= 80) {
      const stage = canvas.parentElement ?? canvas;
      stages.push(stage);
      for (const child of stage.children) {
        if (child !== canvas && candidates.size < 90) candidates.add(child);
      }
    }
  }
  if (stages.length === 0) stages.push(scope);

  const list = [...candidates];
  if (list.length === 0) return [];

  const dispatchSweep = (target: Element, rx: number, ry: number) => {
    const rect = target.getBoundingClientRect();
    const w = Math.min(rect.width || window.innerWidth, window.innerWidth);
    const h = Math.min(rect.height || window.innerHeight, window.innerHeight);
    const clientX = Math.max(4, Math.min(window.innerWidth - 4, (rect.left >= 0 ? rect.left : 0) + w * rx));
    const clientY = Math.max(4, Math.min(window.innerHeight - 4, (rect.top >= 0 ? rect.top : 0) + h * ry));
    const init = { bubbles: true, cancelable: false, clientX, clientY };
    try {
      target.dispatchEvent(new PointerEvent("pointermove", { ...init, pointerType: "mouse" }));
    } catch {
      // Fallback if PointerEvent constructor is restricted.
    }
    target.dispatchEvent(new MouseEvent("mousemove", init));
  };

  for (const stage of stages.slice(0, 3)) dispatchSweep(stage, 0.25, 0.35);
  await waitFrames();
  const snapA = new Map<Element, PointerSnap>(list.map((el) => [el, readPointerSnap(el)]));

  for (const stage of stages.slice(0, 3)) dispatchSweep(stage, 0.72, 0.65);
  await waitFrames();
  const snapB = new Map<Element, PointerSnap>(list.map((el) => [el, readPointerSnap(el)]));

  const effects: CursorEffect[] = [];
  const seen = new Set<string>();
  const keys: (keyof PointerSnap)[] = ["transform", "translate", "left", "top", "opacity"];

  for (const el of list) {
    if (effects.length >= 12) break;
    const a = snapA.get(el)!;
    const b = snapB.get(el)!;
    const diffs = keys.filter((k) => a[k] !== b[k]).map((k) => `${k}: ${a[k]} → ${b[k]}`);
    if (diffs.length === 0) continue;
    const sel = selectorFor(el);
    if (seen.has(sel)) continue;
    seen.add(sel);
    const label = el.textContent?.trim().replace(/\s+/g, " ").slice(0, 32);
    effects.push({
      selector: sel,
      trigger: "pointer-move",
      details: `tracks pointermove${label ? ` (${JSON.stringify(label)})` : ""}: ${diffs.slice(0, 2).join(", ")}`,
    });
  }

  return effects;
}

export interface ProbeOptions {
  /** Whether to run the scroll sweep (true for page/dna, false for component). */
  scroll?: boolean;
  /** Whether to run the non-destructive pointermove sweep. */
  pointer?: boolean;
}

/** Runs non-destructive live scroll and pointer probes and merges observed effects into an existing Analysis. */
export async function probeMotion(analysis: Analysis, root: Element = document.body, options: ProbeOptions = {}): Promise<Analysis> {
  const fullDoc = analysis.meta.mode !== "component";
  const doScroll = options.scroll ?? fullDoc;
  const doPointer = options.pointer ?? true;

  // Run pointer probe before scroll sweep so viewport coordinates stay stable during pointermove.
  const probedCursor = doPointer ? await probePointerMotion(root, fullDoc) : [];
  const probedScroll = doScroll ? await probeScrollMotion() : [];

  if (probedScroll.length === 0 && probedCursor.length === 0) return analysis;

  const base: MotionAnalysis = analysis.motion ?? {
    libraries: [],
    easings: [],
    durations: [],
    keyframes: [],
    transitions: [],
    animations: [],
    scroll: [],
    cursor: [],
    reducedMotionSupport: false,
  };

  // Merge probed scroll effects (prioritise live-observed scrub/reveal over static rest-state hints on same selector)
  const probedSelectors = new Set(probedScroll.map((s) => s.selector));
  const mergedScroll = [
    ...probedScroll,
    ...base.scroll.filter((s) => !(s.kind === "reveal" && probedSelectors.has(s.selector))),
  ].slice(0, 40);

  // Merge probed pointer-move followers ahead of static cursor styles
  const existingCursor = new Set(base.cursor.map((c) => `${c.trigger}|${c.selector}`));
  const mergedCursor = [
    ...probedCursor.filter((c) => !existingCursor.has(`${c.trigger}|${c.selector}`)),
    ...base.cursor,
  ].slice(0, 40);

  return {
    ...analysis,
    motion: {
      ...base,
      scroll: mergedScroll,
      cursor: mergedCursor,
    },
  };
}
