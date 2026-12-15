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
  const { tokens, designSystem } = fiche.analysis;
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

  const out = [
    `# Tokens: ${fiche.title}`,
    "",
    "A proposal, built from the values the component uses most. Use the variables in your own CSS, or map them to your design system. Counts are in the comments.",
    "",
    "```css",
    ...css,
    "```",
    "",
  ];

  if (designSystem && designSystem.cssVariables.length > 0) {
    out.push("## Site CSS custom properties", "", "```css", ":root {");
    for (const v of designSystem.cssVariables) {
      out.push(`  ${v.name}: ${v.value};${v.resolved ? ` /* resolved: ${v.resolved} */` : ""}`);
    }
    out.push("}", "```", "");
  }

  if (designSystem && designSystem.themes.length > 0) {
    out.push("## Theme overrides", "");
    for (const theme of designSystem.themes) {
      out.push(`### ${theme.name}`, "", "```css", `${theme.selector} {`);
      for (const [k, v] of Object.entries(theme.variables)) out.push(`  ${k}: ${v};`);
      out.push("}", "```", "");
    }
  }

  return out.join("\n");
}

export function renderDesignSystem(fiche: Fiche): string {
  const ds = fiche.analysis.designSystem;
  const out = [`# Design system: ${fiche.title}`, ""];
  if (!ds) {
    out.push("No site-wide design system metadata was captured for this fiche.", "");
    return out.join("\n");
  }

  if (ds.cssVariables.length > 0) {
    out.push("## CSS custom properties", "", "| Variable | Declared | Resolved | Scope |", "|---|---|---|---|");
    for (const v of ds.cssVariables) {
      out.push(`| \`${v.name}\` | \`${v.value}\` | ${v.resolved ? `\`${v.resolved}\`` : "—"} | \`${v.scope}\` |`);
    }
    out.push("");
  }

  if (ds.themes.length > 0) {
    out.push("## Themes", "");
    for (const theme of ds.themes) {
      out.push(`### ${theme.name}`, "", "```css", `${theme.selector} {`);
      for (const [k, v] of Object.entries(theme.variables)) out.push(`  ${k}: ${v};`);
      out.push("}", "```", "");
    }
  }

  if (ds.breakpoints.length > 0) {
    out.push("## Responsive breakpoints", "");
    for (const bp of ds.breakpoints) out.push(`- \`@media ${bp}\``);
    out.push("");
  }

  if (ds.typography.length > 0) {
    out.push("## Typography hierarchy", "", "| Role | Font | Size / Line-height | Weight | Colour | Count | Sample |", "|---|---|---|---|---|---|---|");
    for (const t of ds.typography) {
      const sample = t.sample ? JSON.stringify(t.sample) : "";
      out.push(`| ${t.role} (\`${t.tag}\`) | \`${t.fontFamily}\` | ${t.fontSize} / ${t.lineHeight}${t.letterSpacing ? ` (ls ${t.letterSpacing})` : ""} | ${t.fontWeight} | \`${t.color}\` | ${t.count} | ${sample} |`);
    }
    out.push("");
  }

  if (ds.sections.length > 0) {
    out.push("## Page sections", "", "| Section | Selector | Position & Size | Background | Layout | Label |", "|---|---|---|---|---|---|");
    for (const s of ds.sections) {
      out.push(`| ${s.tag} (${s.role}) | \`${s.selector}\` | ${s.box.x},${s.box.y} ${s.box.w}×${s.box.h} | ${s.background ? `\`${s.background}\`` : "—"} | ${s.layout ?? "—"} | ${s.label ? JSON.stringify(s.label) : ""} |`);
    }
    out.push("");
  }

  if (ds.components.length > 0) {
    out.push("## Recurring UI components", "");
    for (const c of ds.components) {
      const decls = Object.entries(c.style).map(([k, v]) => `${k}: ${v}`).join("; ");
      out.push(`- **${c.kind}** (×${c.count}${c.sample ? `, e.g. ${JSON.stringify(c.sample)}` : ""}): \`${decls}\``);
    }
    out.push("");
  }

  if (ds.motion.keyframes.length > 0 || ds.motion.transitions.length > 0 || ds.motion.animations.length > 0) {
    out.push("## Motion", "");
    if (ds.motion.keyframes.length > 0) out.push(`- Keyframes: ${ds.motion.keyframes.map((k) => `\`${k}\``).join(", ")}`);
    for (const t of ds.motion.transitions) out.push(`- Transition (×${t.count}): \`${t.value}\``);
    for (const a of ds.motion.animations) out.push(`- Animation (×${a.count}): \`${a.value}\``);
    out.push("");
  }

  if (ds.navigation.length > 0) {
    out.push("## Site navigation", "", "| Zone | Label | Path |", "|---|---|---|");
    for (const nav of ds.navigation) out.push(`| ${nav.zone} | ${nav.label} | \`${nav.href}\` |`);
    out.push("");
  }

  return out.join("\n");
}

export function renderMotion(fiche: Fiche): string {
  const m = fiche.analysis.motion;
  const out = [`# Motion, scroll & cursor: ${fiche.title}`, ""];
  if (!m) {
    out.push("No motion, scroll or cursor interactions were captured for this fiche.", "");
    return out.join("\n");
  }

  out.push(
    `- Reduced motion support (\`prefers-reduced-motion\`): ${m.reducedMotionSupport ? "yes" : "not detected"}`,
    ...(m.libraries.length > 0 ? [`- Detected motion signals/libraries: ${m.libraries.map((l) => `\`${l}\``).join(", ")}`] : []),
    ...(m.durations.length > 0 ? [`- Durations: ${m.durations.map((d) => `\`${d.value}\` (×${d.count})`).join(", ")}`] : []),
    ...(m.easings.length > 0 ? [`- Easing curves: ${m.easings.map((e) => `\`${e.value}\` (×${e.count})`).join(", ")}`] : []),
    "",
  );

  if (m.scroll.length > 0) {
    out.push("## Scroll animations & pinned stages", "", "| Kind | Target | Details |", "|---|---|---|");
    for (const s of m.scroll) {
      const label = s.label ? ` (${JSON.stringify(s.label)})` : "";
      out.push(`| ${s.kind} | \`${s.selector}\`${label} | ${s.details} |`);
    }
    out.push("");
  }

  if (m.cursor.length > 0) {
    out.push("## Cursor & pointer interactions", "", "| Trigger | Target | Effect |", "|---|---|---|");
    for (const c of m.cursor) {
      out.push(`| ${c.trigger} | \`${c.selector}\` | \`${c.details}\` |`);
    }
    out.push("");
  }

  if (m.keyframes.length > 0) {
    out.push("## Keyframes", "", "```css");
    for (const kf of m.keyframes) {
      out.push(`@keyframes ${kf.name} { ${kf.steps} }`);
    }
    out.push("```", "");
  }

  if (m.animations.length > 0) {
    out.push("## Active & CSS animations", "", "| Source | Target | Declaration |", "|---|---|---|");
    for (const a of m.animations) {
      const extra = [a.duration && `duration ${a.duration}`, a.easing && `easing ${a.easing}`, a.timeline && `timeline ${a.timeline}`].filter(Boolean).join(", ");
      out.push(`| ${a.property} | \`${a.selector}\` | \`${a.value}\`${extra ? ` (${extra})` : ""} |`);
    }
    out.push("");
  }

  if (m.transitions.length > 0) {
    out.push("## CSS transitions", "", "| Target | Transition |", "|---|---|");
    for (const t of m.transitions) {
      out.push(`| \`${t.selector}\` | \`${t.value}\` |`);
    }
    out.push("");
  }

  return out.join("\n");
}

export function renderAssets(fiche: Fiche): string {
  return [`# Assets: ${fiche.title}`, "", ...assetsMarkdown(fiche, true)].join("\n");
}
