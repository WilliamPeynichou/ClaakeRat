import { normalise } from "./color.ts";
import type { Reader } from "./reader.ts";

export type Decls = Record<string, string>;
export type ContainerKind = "flex" | "grid" | "other";

export interface StyleContext {
  r: Reader;
  /** Clean element of the same tag. */
  d: Reader;
  /** Clean element of the same tag inside the sentinel wrapper, and that wrapper. */
  sentinel: Reader;
  sentinelRoot: Reader;
  /** Nearest kept ancestor; null for the root. */
  parent: Reader | null;
  parentKind: ContainerKind;
  box: { w: number; h: number };
}

const INHERITED = [
  "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing",
  "color", "text-align", "text-transform", "text-indent", "white-space", "text-wrap-style",
  "text-shadow", "font-feature-settings", "font-variant-numeric", "cursor",
];
export const INHERITED_KEYS = new Set([...INHERITED, "list-style-type"]);

/** Style keys that make a box visible on their own. */
const DRAWING_KEYS = [
  "background-color", "background-image", "border", "border-top", "border-right", "border-bottom", "border-left",
  "box-shadow", "outline", "opacity", "transform", "translate", "rotate", "scale", "filter", "backdrop-filter",
  "mix-blend-mode", "clip-path", "mask-image", "overflow",
];

export function drawsNothing(layout: Decls, style: Decls): boolean {
  return !DRAWING_KEYS.some((k) => k in style) && !layout["padding"] && !layout["position"] && !layout["float"];
}

const REPLACED = new Set(["img", "svg", "video", "canvas", "iframe", "input", "textarea", "select"]);
const SIDES = ["top", "right", "bottom", "left"] as const;

function shorthand4(v: string[]): string {
  const [t = "", r = "", b = "", l = ""] = v;
  if (t === r && r === b && b === l) return t;
  if (t === b && r === l) return `${t} ${r}`;
  if (r === l) return `${t} ${r} ${b}`;
  return `${t} ${r} ${b} ${l}`;
}

const px = (n: number) => `${n}px`;

/** Display values the browser rewrites for flex/grid items, floats and absolutely positioned boxes. */
const BLOCKIFIED: Record<string, string> = { inline: "block", "inline-block": "block", "inline-flex": "flex", "inline-grid": "grid", "inline-table": "table" };

export function extract(el: Element, c: StyleContext): { layout: Decls; style: Decls; kind: ContainerKind } {
  const { r, d } = c;
  const layout: Decls = {};
  const style: Decls = {};
  const set = (out: Decls, prop: string, value: string | undefined) => {
    if (value !== undefined && value !== "") out[prop] = normalise(value);
  };
  const diff = (prop: string) => (r.get(prop) !== d.get(prop) ? r.get(prop) : undefined);
  const tag = el.localName;

  // Where the tag's UA rules set an inherited property, it behaves like a plain property: compare with the clean element.
  // Elsewhere it is kept only when it differs from the parent. The root has no parent in the fiche.
  const inherited = (prop: string) => {
    const v = r.get(prop);
    const uaSet = c.sentinel.get(prop) !== c.sentinelRoot.get(prop);
    if (!c.parent || uaSet) return v !== d.get(prop) ? v : undefined;
    return v !== c.parent.get(prop) ? v : undefined;
  };

  // --- layout ---
  const display = r.get("display");
  const kind: ContainerKind = display.includes("flex") ? "flex" : display.includes("grid") ? "grid" : "other";
  const position = r.get("position");
  const blockified = c.parentKind !== "other" || position === "absolute" || position === "fixed" || r.get("float") !== "none";
  const cleanDisplay = d.get("display");
  if (display !== cleanDisplay && !(blockified && display === (BLOCKIFIED[cleanDisplay] ?? cleanDisplay))) set(layout, "display", display);
  set(layout, "position", diff("position"));
  if (position !== "static") {
    const inset = SIDES.map((s) => r.get(s));
    if (inset.every((v) => v !== "auto" && v === inset[0])) set(layout, "inset", inset[0]);
    else SIDES.forEach((s, i) => inset[i] !== "auto" && set(layout, s, inset[i]));
  }
  if (kind !== "other") {
    if (kind === "flex") {
      set(layout, "flex-direction", diff("flex-direction"));
      set(layout, "flex-wrap", diff("flex-wrap"));
    } else {
      set(layout, "grid-template-columns", diff("grid-template-columns"));
      set(layout, "grid-template-rows", diff("grid-template-rows"));
      set(layout, "grid-auto-flow", diff("grid-auto-flow"));
      set(layout, "grid-auto-columns", diff("grid-auto-columns"));
      set(layout, "grid-auto-rows", diff("grid-auto-rows"));
      set(layout, "justify-items", diff("justify-items"));
    }
    set(layout, "justify-content", diff("justify-content"));
    set(layout, "align-items", diff("align-items"));
    set(layout, "align-content", diff("align-content"));
    const rowGap = r.get("row-gap");
    const colGap = r.get("column-gap");
    if (rowGap !== "normal" || colGap !== "normal") set(layout, "gap", rowGap === colGap ? rowGap : `${rowGap} ${colGap}`);
  }
  if (c.parentKind !== "other") {
    set(layout, "order", diff("order"));
    set(layout, "align-self", diff("align-self"));
    set(layout, "justify-self", diff("justify-self"));
    if (c.parentKind === "flex") {
      const flex = ["flex-grow", "flex-shrink", "flex-basis"] as const;
      if (flex.some((p) => r.get(p) !== d.get(p))) set(layout, "flex", flex.map((p) => r.get(p)).join(" "));
    } else {
      set(layout, "grid-column", diff("grid-column"));
      set(layout, "grid-row", diff("grid-row"));
    }
  }
  if (REPLACED.has(tag)) {
    layout["width"] = px(c.box.w);
    layout["height"] = px(c.box.h);
  }
  for (const p of ["min-width", "min-height"]) {
    const value = r.get(p);
    if (value !== (c.parentKind === "other" ? d.get(p) : "auto")) set(layout, p, value);
  }
  for (const p of ["max-width", "max-height", "float"]) set(layout, p, diff(p));
  // Replaced elements get `aspect-ratio: auto W / H` from their width and height attributes.
  const ratio = diff("aspect-ratio");
  if (ratio && !(REPLACED.has(tag) && ratio.startsWith("auto "))) set(layout, "aspect-ratio", ratio);
  // Table parts get their `vertical-align` from the table, which the clean element does not have.
  if (!display.startsWith("table")) set(layout, "vertical-align", diff("vertical-align"));
  for (const kindName of ["padding", "margin"] as const) {
    const now = SIDES.map((s) => r.get(`${kindName}-${s}`));
    const clean = SIDES.map((s) => d.get(`${kindName}-${s}`));
    if (now.join() !== clean.join()) set(layout, kindName, shorthand4(now));
  }

  // --- typography ---
  for (const p of INHERITED) set(style, p, inherited(p));
  if (tag === "ul" || tag === "ol" || tag === "li") set(style, "list-style-type", inherited("list-style-type"));
  set(style, "text-decoration", diff("text-decoration"));
  set(style, "text-overflow", diff("text-overflow"));
  set(style, "-webkit-line-clamp", diff("-webkit-line-clamp"));
  const fill = r.get("-webkit-text-fill-color");
  if (fill !== r.get("color")) set(style, "-webkit-text-fill-color", fill);

  // --- background ---
  set(style, "background-color", diff("background-color"));
  const image = r.get("background-image");
  if (image !== "none") {
    set(style, "background-image", image);
    for (const p of ["background-size", "background-position", "background-repeat", "background-clip", "background-origin", "background-attachment"]) {
      set(style, p, diff(p));
    }
  }

  // --- borders and radius ---
  const sides = SIDES.map((s) => {
    const side = (reader: Reader) =>
      reader.get(`border-${s}-style`) === "none" || reader.get(`border-${s}-style`) === "hidden" || reader.get(`border-${s}-width`) === "0px"
        ? "none"
        : `${reader.get(`border-${s}-width`)} ${reader.get(`border-${s}-style`)} ${reader.get(`border-${s}-color`)}`;
    return [side(r), side(d)] as const;
  });
  if (sides.some(([now, clean]) => now !== clean)) {
    const now = sides.map(([n]) => n);
    if (now.every((v) => v === now[0])) set(style, "border", now[0]);
    else SIDES.forEach((s, i) => sides[i]![0] !== sides[i]![1] && set(style, `border-${s}`, now[i]));
  }
  const corners = ["top-left", "top-right", "bottom-right", "bottom-left"].map((corner) => {
    const [h = "0px", v = h] = r.get(`border-${corner}-radius`).split(" ");
    return [h, v] as const;
  });
  const hasRadius = corners.some(([h, v]) => h !== "0px" || v !== "0px");
  if (hasRadius) {
    const h = shorthand4(corners.map(([x]) => x));
    const v = shorthand4(corners.map(([, y]) => y));
    set(style, "border-radius", h === v ? h : `${h} / ${v}`);
  }

  // --- effects ---
  set(style, "box-shadow", diff("box-shadow"));
  if (r.get("outline-style") !== "none" && r.get("outline-width") !== "0px") {
    set(style, "outline", `${r.get("outline-width")} ${r.get("outline-style")} ${r.get("outline-color")}`);
    set(style, "outline-offset", diff("outline-offset"));
  }
  set(style, "opacity", diff("opacity"));
  const transforms = ["transform", "translate", "rotate", "scale"].filter((p) => r.get(p) !== "none");
  for (const p of transforms) set(style, p, r.get(p));
  if (transforms.length > 0) set(style, "transform-origin", diff("transform-origin"));
  for (const p of ["filter", "backdrop-filter", "mix-blend-mode", "clip-path", "mask-image", "transition", "animation"]) {
    set(style, p, diff(p));
  }
  const objectFit = diff("object-fit");
  if (objectFit) {
    set(style, "object-fit", objectFit);
    set(style, "object-position", diff("object-position"));
  }
  const ox = r.get("overflow-x");
  const oy = r.get("overflow-y");
  if (ox !== d.get("overflow-x") || oy !== d.get("overflow-y")) set(style, "overflow", ox === oy ? ox : `${ox} ${oy}`);
  if (position !== "static" || c.parentKind !== "other") set(style, "z-index", r.get("z-index") === "auto" ? undefined : r.get("z-index"));

  if (layout["padding"] || Object.keys(style).some((k) => k.startsWith("border") && k !== "border-radius")) {
    set(layout, "box-sizing", diff("box-sizing"));
  }
  return { layout, style, kind };
}
