import type { Analysis, AnalysisNode } from "./schema.ts";

/** `8px 16px` -> `8 16`. */
export const compact = (value: string): string => value.replace(/(\d)px\b/g, "$1");

export const primaryFamily = (stack: string): string => (stack.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "");

export function walk(node: AnalysisNode, visit: (node: AnalysisNode, depth: number) => void, depth = 0): void {
  visit(node, depth);
  node.children?.forEach((child) => walk(child, visit, depth + 1));
}

export function nodes(analysis: Analysis): AnalysisNode[] {
  const out: AnalysisNode[] = [];
  walk(analysis.tree, (n) => out.push(n));
  return out;
}

export const size = (n: AnalysisNode): string => `${n.box.w}×${n.box.h}`;

/** Where an SVG node's file lives in the bundle, or undefined if it has none. */
export function svgPath(analysis: Analysis, nodeId: string): string | undefined {
  const asset = analysis.assets.svgs.find((s) => s.nodeIds.includes(nodeId));
  return asset ? `svg/${asset.id}.svg` : undefined;
}

export function layoutFacts(n: AnalysisNode): string[] {
  const l = n.layout ?? {};
  const facts: string[] = [];
  const display = l["display"];
  if (display?.endsWith("flex")) facts.push(`${display} ${l["flex-direction"] ?? "row"}`);
  else if (display?.endsWith("grid")) facts.push(display);
  else if (display) facts.push(display);
  if (l["grid-template-columns"]) facts.push(`cols ${compact(l["grid-template-columns"])}`);
  if (l["grid-template-rows"]) facts.push(`rows ${compact(l["grid-template-rows"])}`);
  if (l["flex-wrap"]) facts.push(l["flex-wrap"]);
  if (l["gap"]) facts.push(`gap ${compact(l["gap"])}`);
  if (l["justify-content"]) facts.push(`justify ${l["justify-content"]}`);
  if (l["align-items"]) facts.push(`align ${l["align-items"]}`);
  if (l["position"]) facts.push(l["inset"] ? `${l["position"]} inset ${compact(l["inset"])}` : l["position"]);
  for (const side of ["top", "right", "bottom", "left"]) if (l[side]) facts.push(`${side} ${compact(l[side])}`);
  if (l["flex"]) facts.push(`flex ${l["flex"]}`);
  if (l["grid-column"]) facts.push(`col ${l["grid-column"]}`);
  if (l["grid-row"]) facts.push(`row ${l["grid-row"]}`);
  if (l["align-self"]) facts.push(`self ${l["align-self"]}`);
  if (l["padding"]) facts.push(`pad ${compact(l["padding"])}`);
  if (l["margin"]) facts.push(`margin ${compact(l["margin"])}`);
  const handled = new Set(["display", "flex-direction", "grid-template-columns", "grid-template-rows", "flex-wrap", "gap", "justify-content", "align-items", "position", "inset", "top", "right", "bottom", "left", "flex", "grid-column", "grid-row", "align-self", "padding", "margin", "width", "height", "box-sizing"]);
  for (const [k, v] of Object.entries(l)) if (!handled.has(k)) facts.push(`${k} ${compact(v)}`);
  return facts;
}

const TYPO_KEYS = new Set(["font-family", "font-size", "line-height", "font-weight", "font-style", "letter-spacing", "color", "text-align", "text-transform", "text-decoration"]);
const VISUAL: [string, string][] = [
  ["background-color", "bg"], ["background-image", "bg-image"], ["border", "border"], ["border-top", "border-top"],
  ["border-right", "border-right"], ["border-bottom", "border-bottom"], ["border-left", "border-left"], ["border-radius", "radius"],
  ["box-shadow", "shadow"], ["outline", "outline"], ["opacity", "opacity"], ["overflow", "overflow"], ["z-index", "z"],
  ["transform", "transform"], ["filter", "filter"], ["backdrop-filter", "backdrop"],
];
const VISUAL_KEYS = new Set(VISUAL.map(([k]) => k));
/** Longer values (multi-layer shadows, transitions) are cut in the tree; details/styles.md keeps them whole. */
const MAX_VALUE = 120;

/** `Inter 14/20 500 #A1A1A1 uppercase` */
export function typography(style: Record<string, string>): string {
  const parts: string[] = [];
  if (style["font-family"]) parts.push(primaryFamily(style["font-family"]));
  const fontSize = style["font-size"] && compact(style["font-size"]);
  const lineHeight = style["line-height"] && compact(style["line-height"]);
  if (fontSize && lineHeight) parts.push(`${fontSize}/${lineHeight}`);
  else if (fontSize) parts.push(fontSize);
  else if (lineHeight) parts.push(`lh${lineHeight}`);
  if (style["font-weight"]) parts.push(style["font-weight"]);
  if (style["color"]) parts.push(style["color"]);
  if (style["font-style"]) parts.push(style["font-style"]);
  if (style["text-transform"]) parts.push(style["text-transform"]);
  if (style["text-align"]) parts.push(style["text-align"]);
  if (style["text-decoration"]) parts.push(style["text-decoration"] === "none" ? "no-underline" : style["text-decoration"]);
  if (style["letter-spacing"]) parts.push(`ls ${compact(style["letter-spacing"])}`);
  return parts.join(" ");
}

export function visuals(style: Record<string, string>): string[] {
  const short = (v: string) => (v.length > MAX_VALUE ? `${v.slice(0, MAX_VALUE)}…` : v);
  const out = VISUAL.filter(([k]) => style[k] !== undefined).map(([k, label]) => `${label} ${short(compact(style[k]!))}`);
  for (const [k, v] of Object.entries(style)) if (!TYPO_KEYS.has(k) && !VISUAL_KEYS.has(k)) out.push(`${k} ${short(compact(v))}`);
  return out;
}

const attr = (k: string, v: string) => (/^[\w./:#?&=%@+-]+$/.test(v) ? `${k}=${v}` : `${k}=${JSON.stringify(v)}`);

/** One line per node, e.g. `- nav.n4 [flex row, gap 32, align center] 640×20 · Inter 14/20 500 #A1A1A1 "Docs" href=/docs` */
export function nodeLine(n: AnalysisNode, analysis: Analysis): string {
  const facts = layoutFacts(n);
  let line = `${n.tag}.${n.id}`;
  if (facts.length > 0) line += ` [${facts.join(", ")}]`;
  line += ` ${size(n)}`;
  const typo = typography(n.style ?? {});
  if (typo) line += ` · ${typo}`;
  for (const v of visuals(n.style ?? {})) line += ` · ${v}`;
  const svg = n.tag === "svg" ? svgPath(analysis, n.id) : undefined;
  if (svg) line += ` → ${svg}`;
  if (n.text) line += ` ${JSON.stringify(n.text)}`;
  for (const [k, v] of Object.entries(n.attrs ?? {})) line += ` ${attr(k, v)}`;
  return line;
}

export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "") || u.pathname.split("/").pop() || "local file";
  } catch {
    return url;
  }
}
