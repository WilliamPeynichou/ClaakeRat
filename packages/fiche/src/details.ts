import { assetsMarkdown } from "./markdown.ts";
import { size, walk } from "./notation.ts";
import type { Fiche } from "./schema.ts";

export function renderStructure(fiche: Fiche): string {
  const out = [
    `# Structure: ${fiche.title}`,
    "",
    "One line per element: `tag.id (role) x,y W×H`, then own text and attributes. Positions are px from the top-left of the root. Children are indented.",
    "",
  ];
  walk(fiche.analysis.tree, (n, depth) => {
    let line = `${"  ".repeat(depth)}- ${n.tag}.${n.id} (${n.role}) ${n.box.x},${n.box.y} ${size(n)}`;
    if (n.text) line += ` ${JSON.stringify(n.text)}`;
    for (const [k, v] of Object.entries(n.attrs ?? {})) line += ` ${k}=${JSON.stringify(v)}`;
    out.push(line);
  });
  out.push("");
  return out.join("\n");
}

export function renderStyles(fiche: Fiche): string {
  const out = [
    `# Styles: ${fiche.title}`,
    "",
    "One CSS rule per element. `.nN` is the element id used in `fiche.md`, not a class in the original page. Values are exact computed values: colours as hex or rgba, lengths in px. Only values that differ from the browser default (and, for inherited properties, from the parent) are listed, so a child inherits what its parent sets. Sizes are in the comments.",
    "",
    "```css",
  ];
  walk(fiche.analysis.tree, (n) => {
    const decls = Object.entries({ ...n.layout, ...n.style });
    if (decls.length === 0) return;
    out.push(`/* ${n.tag} ${n.role} ${size(n)} at ${n.box.x},${n.box.y}${n.text ? ` "${n.text.slice(0, 40).replace(/\*\//g, "")}"` : ""} */`);
    out.push(`.${n.id} { ${decls.map(([k, v]) => `${k}: ${v}`).join("; ")}; }`);
  });
  out.push("```", "");
  return out.join("\n");
}

const slug = (value: string) => value.replace(/px$/, "").replace(/%$/, "pct").replace(/\./g, "_");

/** The group a colour mostly serves, used to name its custom property. */
function mainUsage(usage: Record<string, number>): string {
  const order = ["background", "text", "border", "other"];
  return Object.entries(usage).sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0]))[0]?.[0] ?? "other";
}

export function renderTokens(fiche: Fiche): string {
  const { tokens } = fiche.analysis;
  const css: string[] = [":root {"];
  const seen = new Map<string, number>();
  css.push("  /* colours */");
  for (const c of tokens.colors) {
    const usage = mainUsage(c.usage);
    if (usage === "other") continue; // shadow and gradient colours live inside their own tokens
    const label = usage === "background" ? "bg" : usage;
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    css.push(`  --color-${label}-${n}: ${c.value}; /* ${Object.entries(c.usage).map(([u, k]) => `${u} ×${k}`).join(", ")} */`);
  }
  css.push("", "  /* typography */");
  tokens.fontFamilies.forEach((f, i) => css.push(`  --font-${i + 1}: ${f.value}; /* ×${f.count} */`));
  for (const s of tokens.fontSizes) css.push(`  --font-size-${slug(String(s.value))}: ${s.value}px; /* ×${s.count} */`);
  css.push("", "  /* spacing */");
  for (const s of tokens.spacing) css.push(`  --space-${slug(String(s.value))}: ${s.value}px; /* ×${s.count} */`);
  css.push("", "  /* radii */");
  const radiusNames = new Set<string>();
  tokens.radii.forEach((r, i) => {
    const simple = /^[\d.]+(px|%)$/.test(r.value);
    const name = simple && !radiusNames.has(slug(r.value)) ? slug(r.value) : String(i + 1);
    radiusNames.add(name);
    css.push(`  --radius-${name}: ${r.value}; /* ×${r.count} */`);
  });
  css.push("", "  /* shadows */");
  tokens.shadows.forEach((s, i) => css.push(`  --shadow-${i + 1}: ${s.value}; /* ×${s.count} */`));
  css.push("}");
  return [
    `# Tokens: ${fiche.title}`,
    "",
    "A proposal, built from the values the component uses most. Use the variables in your own CSS, or map them to your design system. Counts are in the comments.",
    "",
    "```css",
    ...css,
    "```",
    "",
  ].join("\n");
}

export function renderAssets(fiche: Fiche): string {
  return [`# Assets: ${fiche.title}`, "", ...assetsMarkdown(fiche, true)].join("\n");
}
