import type { CursorEffect, KeyframeSpec, MotionAnalysis, MotionRule, ScrollEffect } from "@claake-rat/fiche";
import { normalise } from "./color.ts";
import { selectorFor } from "./selector.ts";

const MAX_KEYFRAMES = 30;
const MAX_TRANSITIONS = 30;
const MAX_ANIMATIONS = 30;
const MAX_SCROLL = 30;
const MAX_CURSOR = 35;

const INTERACTIVE_PROPS = new Set([
  "transform", "translate", "scale", "rotate", "opacity", "clip-path", "filter", "backdrop-filter",
  "background", "background-color", "background-position", "color", "border-color", "box-shadow",
  "outline", "letter-spacing", "gap", "width", "height", "animation-play-state", "cursor",
]);

const EXPRESSIVE_CURSORS = new Set([
  "crosshair", "grab", "grabbing", "col-resize", "row-resize", "ew-resize", "ns-resize",
  "nesw-resize", "nwse-resize", "move", "zoom-in", "zoom-out", "none",
]);

const TIMING_FN_RE = /(?:cubic-bezier\([^)]+\)|steps\([^)]+\)|linear\([^)]+\)|\b(?:ease-in-out|ease-in|ease-out|ease|linear|step-start|step-end)\b)/g;
const DURATION_RE = /\b(\d+(?:\.\d+)?m?s)\b/g;

function tally(map: Map<string, number>, key: string): void {
  const clean = key.trim();
  if (!clean) return;
  map.set(clean, (map.get(clean) ?? 0) + 1);
}

function recordTimings(value: string, easings: Map<string, number>, durations: Map<string, number>): { duration?: string; easing?: string } {
  const ds = [...value.matchAll(DURATION_RE)].map((m) => m[1]!).filter((d) => d !== "0s" && d !== "0ms");
  const es = [...value.matchAll(TIMING_FN_RE)].map((m) => m[0]);
  for (const d of ds) tally(durations, d);
  for (const e of es) tally(easings, e);
  return {
    ...(ds[0] && { duration: ds[0] }),
    ...(es[0] && { easing: es[0] }),
  };
}

function isVisible(el: Element): boolean {
  const cs = getComputedStyle(el);
  if (cs.display === "none" || cs.visibility !== "visible") return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function isTrivialTransition(value: string): boolean {
  const v = value.trim();
  if (!v || v === "none") return true;
  // Default browser computed value: "all 0s ease 0s" or "all"
  return v.split(",").every((part) => /^(?:all|none)\s+0m?s(?:\s+ease(?:\s+0m?s)?)?$/.test(part.trim()) || part.trim() === "none");
}

function isTrivialAnimation(value: string): boolean {
  const v = value.trim();
  if (!v || v === "none") return true;
  return v.split(",").every((part) => /\bnone\b/.test(part) && /\b0m?s\b/.test(part));
}

function matchesScope(selector: string, root: Element, fullDoc: boolean): boolean {
  const cleaned = selector
    .replace(/:(?:hover|active|focus-visible|focus-within|focus)\b/g, "")
    .replace(/::[\w-]+(?:\([^)]*\))?/g, "")
    .trim();
  if (!cleaned) return false;
  try {
    if (fullDoc) return document.querySelector(cleaned) !== null;
    return root.matches(cleaned) || root.querySelector(cleaned) !== null;
  } catch {
    return false;
  }
}

function formatKeyframesBody(kfRule: CSSKeyframesRule): string {
  const steps: string[] = [];
  for (const stop of kfRule.cssRules) {
    const keyframe = stop as CSSKeyframeRule;
    const decls: string[] = [];
    for (let i = 0; i < keyframe.style.length; i++) {
      const prop = keyframe.style[i]!;
      const val = normalise(keyframe.style.getPropertyValue(prop).trim());
      if (val) decls.push(`${prop}: ${val}`);
    }
    if (decls.length > 0) steps.push(`${keyframe.keyText} { ${decls.join("; ")} }`);
  }
  const joined = steps.join(" ");
  return joined.length > 360 ? `${joined.slice(0, 359)}…` : joined;
}

function extractStylesheetMotion(
  root: Element,
  fullDoc: boolean,
  easings: Map<string, number>,
  durations: Map<string, number>,
): {
  keyframes: KeyframeSpec[];
  cursorRules: CursorEffect[];
  scrollRules: ScrollEffect[];
  libraries: Set<string>;
  reducedMotionSupport: boolean;
} {
  const keyframesMap = new Map<string, KeyframeSpec>();
  const cursorSeen = new Set<string>();
  const cursorRules: CursorEffect[] = [];
  const scrollSeen = new Set<string>();
  const scrollRules: ScrollEffect[] = [];
  const libraries = new Set<string>();
  const seenSheets = new Set<CSSStyleSheet>();
  let reducedMotionSupport = false;

  const visitRules = (rules: CSSRuleList): void => {
    for (const rule of rules) {
      try {
        if (rule.type === 7 || ("name" in rule && "cssRules" in rule && !("media" in rule) && !("conditionText" in rule))) {
          const kf = rule as CSSKeyframesRule;
          if (kf.name && keyframesMap.size < MAX_KEYFRAMES) {
            const steps = formatKeyframesBody(kf);
            if (steps) keyframesMap.set(kf.name, { name: kf.name, steps });
          }
        } else if (rule.type === 4 || "media" in rule) {
          const mediaRule = rule as CSSMediaRule;
          const cond = (mediaRule.conditionText || mediaRule.media?.mediaText || "").toLowerCase();
          if (cond.includes("prefers-reduced-motion")) {
            reducedMotionSupport = true;
            libraries.add("prefers-reduced-motion");
          }
          visitRules(mediaRule.cssRules);
        } else if (rule.type === 3 && "styleSheet" in rule) {
          const imported = (rule as CSSImportRule).styleSheet;
          if (imported && !seenSheets.has(imported)) readSheet(imported);
        } else if ("style" in rule && "selectorText" in rule && typeof (rule as CSSStyleRule).selectorText === "string") {
          const styleRule = rule as CSSStyleRule;
          const selText = styleRule.selectorText.trim();
          const st = styleRule.style;

          // CSS scroll-driven animation timelines
          const animTimeline = st.getPropertyValue("animation-timeline").trim();
          const scrollTimeline = st.getPropertyValue("scroll-timeline").trim() || st.getPropertyValue("scroll-timeline-name").trim();
          const viewTimeline = st.getPropertyValue("view-timeline").trim() || st.getPropertyValue("view-timeline-name").trim();
          const animRange = st.getPropertyValue("animation-range").trim();
          if ((animTimeline && animTimeline !== "auto" && animTimeline !== "none") || scrollTimeline || viewTimeline) {
            libraries.add("css-scroll-timeline");
            if (scrollRules.length < MAX_SCROLL && !scrollSeen.has(selText)) {
              scrollSeen.add(selText);
              const parts = [
                animTimeline && `animation-timeline: ${animTimeline}`,
                scrollTimeline && `scroll-timeline: ${scrollTimeline}`,
                viewTimeline && `view-timeline: ${viewTimeline}`,
                animRange && `animation-range: ${animRange}`,
              ].filter(Boolean);
              scrollRules.push({
                selector: selText.slice(0, 80),
                kind: "css-scroll-timeline",
                details: parts.join("; "),
              });
            }
          }

          // Hover / active / focus-visible rules that animate or mutate visual state
          if (/:(?:hover|active|focus-visible)\b/.test(selText) && cursorRules.length < MAX_CURSOR) {
            const trigger: CursorEffect["trigger"] = selText.includes(":hover")
              ? "hover"
              : selText.includes(":active")
                ? "active"
                : "focus-visible";
            const decls: string[] = [];
            for (let i = 0; i < st.length; i++) {
              const prop = st[i]!;
              if (INTERACTIVE_PROPS.has(prop) || prop.startsWith("--")) {
                const val = normalise(st.getPropertyValue(prop).trim());
                if (val) decls.push(`${prop}: ${val}`);
              }
            }
            if (decls.length > 0) {
              const matchingSelectors = selText
                .split(",")
                .map((s) => s.trim())
                .filter((s) => /:(?:hover|active|focus-visible)\b/.test(s) && matchesScope(s, root, fullDoc));
              if (matchingSelectors.length > 0) {
                const label = matchingSelectors.slice(0, 2).join(", ").slice(0, 90);
                const detail = decls.join("; ").slice(0, 160);
                const sig = `${trigger}|${label}|${detail}`;
                if (!cursorSeen.has(sig)) {
                  cursorSeen.add(sig);
                  cursorRules.push({ selector: label, trigger, details: detail });
                }
              }
            }
          }

          // Track transitions/animations declared in CSS too
          const tr = st.getPropertyValue("transition").trim();
          if (tr && !isTrivialTransition(tr)) recordTimings(tr, easings, durations);
          const an = st.getPropertyValue("animation").trim();
          if (an && !isTrivialAnimation(an)) recordTimings(an, easings, durations);
        } else if ("cssRules" in rule) {
          visitRules((rule as CSSGroupingRule).cssRules);
        } else if (typeof rule.cssText === "string" && rule.cssText.trimStart().startsWith("@view-transition")) {
          libraries.add("view-transitions");
        }
      } catch {
        // Ignore cross-origin or unreadable CSS rules.
      }
    }
  };

  const readSheet = (sheet: CSSStyleSheet): void => {
    seenSheets.add(sheet);
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      return;
    }
    visitRules(rules);
  };

  for (const sheet of document.styleSheets) readSheet(sheet);

  return {
    keyframes: [...keyframesMap.values()],
    cursorRules,
    scrollRules,
    libraries,
    reducedMotionSupport,
  };
}

function collectWaapi(
  root: Element,
  fullDoc: boolean,
  easings: Map<string, number>,
  durations: Map<string, number>,
  scroll: ScrollEffect[],
  libraries: Set<string>,
): MotionRule[] {
  const out: MotionRule[] = [];
  if (typeof document.getAnimations !== "function") return out;
  const seen = new Set<string>();
  try {
    for (const anim of document.getAnimations()) {
      if (out.length >= MAX_ANIMATIONS) break;
      const effect = anim.effect as KeyframeEffect | null;
      const target = effect?.target;
      if (!(target instanceof Element)) continue;
      if (!fullDoc && !root.contains(target)) continue;

      const sel = selectorFor(target);
      const timing = effect?.getComputedTiming?.();
      const dur = typeof timing?.duration === "number" && timing.duration > 0 ? `${Math.round(timing.duration)}ms` : undefined;
      const easing = typeof timing?.easing === "string" && timing.easing !== "linear" ? timing.easing : undefined;
      if (dur) tally(durations, dur);
      if (easing) tally(easings, easing);

      const cssAnim = anim as Animation & { animationName?: string; transitionProperty?: string };
      const name = cssAnim.animationName || cssAnim.transitionProperty || anim.id || "waapi";
      let timelineLabel: string | undefined;
      const tl = anim.timeline as (AnimationTimeline & { source?: Element | null; subject?: Element | null; axis?: string }) | null;
      if (tl && ("source" in tl || "subject" in tl)) {
        timelineLabel = "subject" in tl ? `view(${tl.axis ?? "block"})` : `scroll(${tl.axis ?? "block"})`;
        libraries.add("css-scroll-timeline");
        if (scroll.length < MAX_SCROLL) {
          scroll.push({
            selector: sel,
            kind: "css-scroll-timeline",
            details: `${name} driven by ${timelineLabel}${dur ? ` (${dur})` : ""}`,
          });
        }
      }

      const key = `${sel}|${name}|${dur ?? ""}|${easing ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const iter = timing?.iterations === Number.POSITIVE_INFINITY ? "infinite" : timing?.iterations && timing.iterations !== 1 ? `×${timing.iterations}` : "";
      const summary = [name, dur, easing, iter, anim.playState !== "running" ? anim.playState : ""].filter(Boolean).join(" ");
      out.push({
        selector: sel,
        property: cssAnim.animationName ? "animation" : cssAnim.transitionProperty ? "transition" : "waapi",
        value: summary,
        ...(dur && { duration: dur }),
        ...(easing && { easing }),
        ...(timelineLabel && { timeline: timelineLabel }),
      });
    }
  } catch {
    // Ignore WAAPI access errors on exotic nodes.
  }
  return out;
}

function detectLibraries(root: Element, fullDoc: boolean, libraries: Set<string>): void {
  const scope = fullDoc ? document : root;
  if (document.documentElement.classList.contains("lenis") || document.querySelector("[data-lenis-prevent]")) {
    libraries.add("lenis");
  }
  if (scope.querySelector("[data-framer-appear-id], [data-projection-id]")) {
    libraries.add("framer-motion");
  }
  if (scope.querySelector("[data-aos]")) {
    libraries.add("aos");
  }
  if (scope.querySelector("[data-scroll], [data-scroll-speed]")) {
    libraries.add("locomotive-scroll");
  }
  if (getComputedStyle(document.documentElement).scrollBehavior === "smooth") {
    libraries.add("css-smooth-scroll");
  }
}

/** Extracts static motion design, scroll animations/stages and cursor interactions. */
export function extractMotion(root: Element, fullDoc: boolean): MotionAnalysis | undefined {
  const easings = new Map<string, number>();
  const durations = new Map<string, number>();

  const sheetData = extractStylesheetMotion(root, fullDoc, easings, durations);
  const libraries = sheetData.libraries;
  detectLibraries(root, fullDoc, libraries);

  const transitions: MotionRule[] = [];
  const animations: MotionRule[] = [];
  const scroll: ScrollEffect[] = [...sheetData.scrollRules];
  const cursor: CursorEffect[] = [...sheetData.cursorRules];

  const transitionSeen = new Set<string>();
  const animationSeen = new Set<string>();
  const scrollSeen = new Set<string>(scroll.map((s) => `${s.kind}|${s.selector}`));
  const cursorSeen = new Set<string>(cursor.map((c) => `${c.trigger}|${c.selector}|${c.details}`));

  // Active Web Animations API (CSS + JS driven)
  for (const waapi of collectWaapi(root, fullDoc, easings, durations, scroll, libraries)) {
    const key = `${waapi.selector}|${waapi.value}`;
    if (!animationSeen.has(key) && animations.length < MAX_ANIMATIONS) {
      animationSeen.add(key);
      animations.push(waapi);
    }
  }

  // Walk DOM elements in scope for computed transitions, animations, sticky scroll stages, cursors & canvases
  const elements: Element[] = [root, ...root.querySelectorAll("*")];
  const usedKeyframes = new Set<string>();

  for (const el of elements) {
    if (!isVisible(el)) continue;
    const cs = getComputedStyle(el);

    // Computed CSS transitions
    const tr = cs.transition;
    if (tr && !isTrivialTransition(tr) && transitions.length < MAX_TRANSITIONS) {
      const timings = recordTimings(tr, easings, durations);
      const sel = selectorFor(el);
      const key = `${sel}|${tr}`;
      if (!transitionSeen.has(key)) {
        transitionSeen.add(key);
        transitions.push({ selector: sel, property: "transition", value: tr, ...timings });
      }
    }

    // Computed CSS animations
    const anim = cs.animation;
    const animName = cs.animationName;
    if (animName && animName !== "none") {
      for (const n of animName.split(",")) usedKeyframes.add(n.trim());
    }
    if (anim && !isTrivialAnimation(anim) && animations.length < MAX_ANIMATIONS) {
      const timings = recordTimings(anim, easings, durations);
      const sel = selectorFor(el);
      const key = `${sel}|${anim}`;
      if (!animationSeen.has(key)) {
        animationSeen.add(key);
        animations.push({ selector: sel, property: "animation", value: anim, ...timings });
      }
    }

    // Computed scroll-snap
    const snapType = cs.scrollSnapType;
    if (snapType && snapType !== "none" && scroll.length < MAX_SCROLL) {
      libraries.add("css-scroll-snap");
      const sel = selectorFor(el);
      const key = `scroll-snap|${sel}`;
      if (!scrollSeen.has(key)) {
        scrollSeen.add(key);
        scroll.push({ selector: sel, kind: "scroll-snap", details: `scroll-snap-type: ${snapType}` });
      }
    }

    // Sticky pinned scroll stages (full page / site modes)
    if (fullDoc && cs.position === "sticky" && scroll.length < MAX_SCROLL) {
      const rect = el.getBoundingClientRect();
      const parentRect = el.parentElement?.getBoundingClientRect();
      if (rect.height >= 40 && parentRect && parentRect.height > rect.height * 1.2) {
        const sel = selectorFor(el);
        const key = `sticky-stage|${sel}`;
        if (!scrollSeen.has(key)) {
          scrollSeen.add(key);
          const ratio = (parentRect.height / Math.max(1, rect.height)).toFixed(1);
          const heading = el.querySelector("h1, h2, h3")?.textContent?.trim().slice(0, 40);
          scroll.push({
            selector: sel,
            kind: "sticky-stage",
            ...(heading && { label: heading }),
            details: `sticky top:${cs.top}, ${Math.round(rect.height)}px stage inside ${Math.round(parentRect.height)}px runway (${ratio}×)`,
          });
        }
      }
    }

    // Scroll reveal rest sentinels (e.g. Framer Motion / GSAP opacity: 0.001) & data-aos / data-scroll
    if (fullDoc && scroll.length < MAX_SCROLL) {
      const aos = el.getAttribute("data-aos");
      const dataScroll = el.getAttribute("data-scroll-speed") ?? (el.hasAttribute("data-scroll") ? "true" : null);
      if (aos || dataScroll) {
        const sel = selectorFor(el);
        const key = `attribute|${sel}`;
        if (!scrollSeen.has(key)) {
          scrollSeen.add(key);
          scroll.push({
            selector: sel,
            kind: "attribute",
            details: aos ? `data-aos="${aos}"` : `data-scroll${dataScroll !== "true" ? ` speed=${dataScroll}` : ""}`,
          });
        }
      } else {
        const op = Number.parseFloat(cs.opacity);
        if (op > 0 && op <= 0.05) {
          const sel = selectorFor(el);
          const key = `reveal|${sel}`;
          if (!scrollSeen.has(key)) {
            scrollSeen.add(key);
            const heading = el.textContent?.trim().replace(/\s+/g, " ").slice(0, 40);
            scroll.push({
              selector: sel,
              kind: "reveal",
              ...(heading && { label: heading }),
              details: `pre-reveal hidden state at rest (opacity: ${cs.opacity}${cs.transform !== "none" ? `, transform: ${cs.transform}` : ""})`,
            });
          }
        }
      }
    }

    // Expressive cursor styles (crosshair, grab, col-resize, custom url(...), none)
    const cur = cs.cursor;
    if (cur && (EXPRESSIVE_CURSORS.has(cur) || cur.includes("url(")) && cursor.length < MAX_CURSOR) {
      const sel = selectorFor(el);
      const key = `cursor-style|${sel}|${cur}`;
      if (!cursorSeen.has(key)) {
        cursorSeen.add(key);
        cursor.push({ selector: sel, trigger: "cursor-style", details: `cursor: ${cur}` });
      }
    }

    // Interactive canvas stages
    if (el.localName === "canvas" && cursor.length < MAX_CURSOR) {
      const rect = el.getBoundingClientRect();
      if (rect.width >= 80 && rect.height >= 80) {
        const sel = selectorFor(el);
        const parentCur = el.parentElement ? getComputedStyle(el.parentElement).cursor : "auto";
        const effectiveCur = cur !== "auto" ? cur : parentCur;
        const key = `interactive-canvas|${sel}`;
        if (!cursorSeen.has(key)) {
          cursorSeen.add(key);
          cursor.push({
            selector: sel,
            trigger: "interactive-canvas",
            details: `${Math.round(rect.width)}×${Math.round(rect.height)} canvas (cursor: ${effectiveCur})`,
          });
        }
      }
    }
  }

  // In component mode, keep only keyframes actually referenced by the component; in fullDoc mode keep all.
  const keyframes = fullDoc
    ? sheetData.keyframes
    : sheetData.keyframes.filter((kf) => usedKeyframes.has(kf.name));

  const sortCounts = (m: Map<string, number>) =>
    [...m].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count).slice(0, 12);

  const hasContent =
    keyframes.length > 0 ||
    transitions.length > 0 ||
    animations.length > 0 ||
    scroll.length > 0 ||
    cursor.length > 0 ||
    (fullDoc && libraries.size > 0);

  if (!hasContent) return undefined;

  return {
    libraries: [...libraries].sort(),
    easings: sortCounts(easings),
    durations: sortCounts(durations),
    keyframes,
    transitions,
    animations,
    scroll,
    cursor,
    reducedMotionSupport: sheetData.reducedMotionSupport,
  };
}
