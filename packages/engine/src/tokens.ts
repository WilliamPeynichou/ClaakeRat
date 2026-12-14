import type { AnalysisNode, Tokens } from "@claake-rat/fiche";
import { colorsIn } from "./color.ts";

export interface TextUse {
  color: string;
  stack: string;
  size: number;
  weight: string;
}

function tally<K>(counts: Map<K, number>, key: K): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

export function buildTokens(nodes: AnalysisNode[], textOf: (node: AnalysisNode) => TextUse | undefined): Tokens {
  const colors = new Map<string, Record<string, number>>();
  const addColor = (value: string, usage: string) => {
    if (value === "transparent") return;
    const entry = colors.get(value) ?? {};
    entry[usage] = (entry[usage] ?? 0) + 1;
    colors.set(value, entry);
  };
  const families = new Map<string, number>();
  const sizes = new Map<number, number>();
  const spacing = new Map<number, number>();
  const radii = new Map<string, number>();
  const shadows = new Map<string, number>();

  for (const node of nodes) {
    const text = textOf(node);
    if (text) {
      addColor(text.color, "text");
      tally(families, text.stack);
      tally(sizes, Math.round(text.size * 100) / 100);
    }
    const style = node.style ?? {};
    const layout = node.layout ?? {};
    const bg = style["background-color"];
    if (bg) addColor(bg, "background");
    for (const [key, value] of Object.entries(style)) {
      if (key.startsWith("border") && key !== "border-radius") colorsIn(value).forEach((c) => addColor(c, "border"));
      else if (["background-image", "box-shadow", "text-shadow", "outline"].includes(key)) colorsIn(value).forEach((c) => addColor(c, "other"));
    }
    if (style["border-radius"]) tally(radii, style["border-radius"]);
    if (style["box-shadow"]) tally(shadows, style["box-shadow"]);
    const lengths = new Set<number>();
    for (const key of ["padding", "margin", "gap"]) {
      for (const [, n] of (layout[key] ?? "").matchAll(/(?<![\w.-])(\d+(?:\.\d+)?)px/g)) if (Number(n) > 0) lengths.add(Number(n));
    }
    lengths.forEach((n) => tally(spacing, n));
  }

  const byCount = <T extends { count: number }>(a: T, b: T) => b.count - a.count;
  const entries = <K extends string | number>(m: Map<K, number>) => [...m].map(([value, count]) => ({ value, count }));
  return {
    colors: [...colors]
      .map(([value, usage]) => ({ value, usage, count: Object.values(usage).reduce((a, b) => a + b, 0) }))
      .sort(byCount)
      .slice(0, 60),
    fontFamilies: entries(families).sort(byCount),
    fontSizes: entries(sizes).sort((a, b) => a.value - b.value),
    spacing: entries(spacing).sort((a, b) => a.value - b.value),
    radii: entries(radii).sort(byCount),
    shadows: entries(shadows).sort(byCount),
  };
}
