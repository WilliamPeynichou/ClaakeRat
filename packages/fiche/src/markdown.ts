import { compact, hostOf, layoutFacts, nodeLine, nodes, size, walk } from "./notation.ts";
import type { Analysis, AnalysisNode, Fiche } from "./schema.ts";

const times = (n: number) => `×${n}`;

export function ficheTitle(analysis: Analysis): string {
  const { meta, tree } = analysis;
  const host = hostOf(meta.url);
  if (meta.mode === "page") return `${meta.title || host}, ${host}`;
  let name = tree.attrs?.["aria-label"];
  walk(tree, (n) => {
    if (name || n.role !== "heading") return;
    walk(n, (inner) => {
      name ||= inner.text;
    });
  });
  return `${(name ?? meta.rootSelector).slice(0, 60)}, ${host}`;
}

// ---------- resume.md ----------

function layoutSentence(root: AnalysisNode): string {
  const l = root.layout ?? {};
  const kids = root.children ?? [];
  const count = `${kids.length} ${kids.length === 1 ? "child" : "children"}`;
  const clauses: string[] = [];
  if (l["gap"]) clauses.push(`gap ${compact(l["gap"])}`);
  if (l["padding"]) clauses.push(`padding ${compact(l["padding"])}`);
  if (l["align-items"]) clauses.push(`align ${l["align-items"]}`);
  if (l["justify-content"]) clauses.push(`justify ${l["justify-content"]}`);
  const extra = clauses.length > 0 ? ` (${clauses.join(", ")})` : "";
  if (l["display"]?.endsWith("flex")) {
    const dir = l["flex-direction"]?.startsWith("column") ? "vertical" : "horizontal";
    return `Layout: a ${dir} flex container${l["flex-wrap"] ? " that wraps" : ""}${extra} with ${count}.`;
  }
  if (l["display"]?.endsWith("grid")) {
    return `Layout: a grid, columns ${compact(l["grid-template-columns"] ?? "auto")}${l["grid-template-rows"] ? `, rows ${compact(l["grid-template-rows"])}` : ""}${extra}, with ${count}.`;
  }
  return `Layout: a ${l["display"] ?? "block"} stack${extra} with ${count}.`;
}

function outline(analysis: Analysis, budget: number): string {
  const lines = (maxDepth: number) => {
    const out: string[] = [];
    walk(analysis.tree, (n, depth) => {
      if (depth > maxDepth) return;
      const facts = layoutFacts(n).slice(0, 3);
      const text = n.text ? ` ${JSON.stringify(n.text.length > 48 ? `${n.text.slice(0, 47)}…` : n.text)}` : "";
      out.push(`${"  ".repeat(depth)}- ${n.tag}.${n.id}${facts.length > 0 ? ` [${facts.join(", ")}]` : ""} ${size(n)}${text}`);
    });
    return out;
  };
  let chosen = lines(0);
  for (const depth of [1, 2, 3, 4]) {
    const next = lines(depth);
    if (next.join("\n").length > budget) break;
    chosen = next;
  }
  const hidden = analysis.meta.nodeCount - chosen.length;
  if (hidden > 0) chosen.push(`- … ${hidden} more nodes in fiche.md`);
  return chosen.join("\n");
}

function keyTokens(analysis: Analysis): string[] {
  const { tokens, assets } = analysis;
  const out: string[] = [];
  const colors = tokens.colors.filter((c) => Object.keys(c.usage).some((u) => u !== "other")).slice(0, 6).map((c) => `${c.value} (${Object.entries(c.usage).map(([u, n]) => `${u} ${times(n)}`).join(", ")})`);
  if (colors.length > 0) out.push(`- Colours: ${colors.join("; ")}`);
  const fonts = assets.fonts.slice(0, 3).map((f) => `${f.family} ${f.weights.join("/")}`);
  if (fonts.length > 0) out.push(`- Fonts: ${fonts.join("; ")}`);
  if (tokens.fontSizes.length > 0) out.push(`- Font sizes (px): ${tokens.fontSizes.map((s) => s.value).join(", ")}`);
  if (tokens.spacing.length > 0) out.push(`- Spacing (px): ${tokens.spacing.map((s) => s.value).join(", ")}`);
  if (tokens.radii.length > 0) out.push(`- Radii: ${tokens.radii.slice(0, 4).map((r) => compact(r.value)).join(", ")}`);
  if (tokens.shadows.length > 0) out.push(`- Shadow: ${compact(tokens.shadows[0]!.value).slice(0, 160)}${tokens.shadows.length > 1 ? ` (+${tokens.shadows.length - 1} more)` : ""}`);
  return out;
}

function fileList(fiche: Fiche): string[] {
  const { analysis } = fiche;
  const files = [
    "- `fiche.md`: full node tree (one line per node) and token tables",
    "- `details/structure.md`: hierarchy with roles, positions and texts",
    "- `details/styles.md`: one CSS rule per node with exact values",
    "- `details/tokens.md`: proposed CSS custom properties",
    "- `details/assets.md`: images, SVG files, fonts and their sources",
  ];
  if (fiche.capture) files.push(`- \`${fiche.capture.path}\`: screenshot of the original`);
  if (analysis.assets.svgs.length > 0) files.push(`- \`svg/\`: ${analysis.assets.svgs.length} SVG file(s), exact markup`);
  files.push("- `fiche.json`: the same data as JSON");
  return files;
}

export function renderResume(fiche: Fiche): string {
  const { analysis } = fiche;
  const { meta, tree } = analysis;
  const roleCounts = new Map<string, number>();
  nodes(analysis).forEach((n) => !["container", "text"].includes(n.role) && roleCounts.set(n.role, (roleCounts.get(n.role) ?? 0) + 1));
  const parts = [...roleCounts].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([role, n]) => `${n} ${role}`);
  const what = meta.mode === "page" ? "Page" : "Component";
  const intro =
    `${what} \`${tree.tag}\` (\`${meta.rootSelector}\`) from ${hostOf(meta.url)}, ${size(tree)} px, ${meta.nodeCount} elements` +
    `${parts.length > 0 ? ` (${parts.join(", ")})` : ""}. Captured at ${meta.viewport.width}×${meta.viewport.height}, ${meta.viewport.dpr}x. It sits on ${meta.backdrop}.`;
  return [
    `# ${fiche.title}`,
    "",
    intro,
    layoutSentence(tree),
    "",
    "## Outline",
    "```text",
    outline(analysis, 1800),
    "```",
    "",
    "## Key tokens",
    ...keyTokens(analysis),
    "",
    "## Files",
    ...fileList(fiche),
    "",
  ].join("\n");
}

// ---------- fiche.md ----------

function table(head: string[], rows: string[][]): string[] {
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)];
}

const usageText = (usage: Record<string, number>) => Object.entries(usage).map(([u, n]) => `${u} ${times(n)}`).join(", ");

export function assetsMarkdown(fiche: Fiche, detailed: boolean): string[] {
  const { assets } = fiche.analysis;
  const out: string[] = [];
  if (assets.images.length > 0) {
    out.push("### Images", "");
    out.push(...table(["Node", "Kind", "Source", "Natural size", "Alt"], assets.images.map((i) => [i.nodeId, i.kind, i.src, i.naturalWidth ? `${i.naturalWidth}×${i.naturalHeight}` : "?", i.alt ?? ""])), "");
  }
  if (assets.svgs.length > 0) {
    out.push("### SVG", "");
    out.push(...table(["File", "Size", "Nodes"], assets.svgs.map((s) => [`\`svg/${s.id}.svg\``, `${s.width}×${s.height}`, s.nodeIds.join(", ")])), "");
  }
  if (assets.fonts.length > 0) {
    out.push("### Fonts", "");
    for (const f of assets.fonts) {
      out.push(`- **${f.family}**, weights ${f.weights.join(", ")}, stack \`${f.stack}\`, used by ${f.count} text node(s)`);
      const sources = detailed ? f.sources : f.sources.slice(0, 1);
      if (sources.length === 0) out.push("  - no readable source (system font, or stylesheet not readable)");
      for (const s of sources) out.push(`  - ${s.via === "google-fonts" ? "Google Fonts" : "@font-face"}: ${s.url}${s.format ? ` (${s.format})` : ""}${s.weight ? ` weight ${s.weight}` : ""}`);
      if (!detailed && f.sources.length > 1) out.push(`  - … ${f.sources.length - 1} more source(s) in details/assets.md`);
    }
    out.push("");
  }
  if (out.length === 0) out.push("No images, SVG or fonts.", "");
  return out;
}

export function renderFiche(fiche: Fiche): string {
  const { analysis } = fiche;
  const { meta, tokens } = analysis;
  const tree: string[] = [];
  walk(analysis.tree, (n, depth) => tree.push(`${"  ".repeat(depth)}- ${nodeLine(n, analysis)}`));
  const out = [
    `# ${fiche.title}`,
    "",
    `Source: ${meta.url} · ${meta.mode} · root \`${meta.rootSelector}\` · viewport ${meta.viewport.width}×${meta.viewport.height} @${meta.viewport.dpr}x · backdrop ${meta.backdrop}${meta.truncated ? " · TRUNCATED (node limit reached)" : ""}`,
    ...(fiche.capture ? [`Screenshot: ${fiche.capture.path}`] : []),
    "",
    "## How to read",
    "",
    "`tag.id [layout] W×H · typography · visual properties \"own text\" attributes`. Lengths are px. A value is listed only if it differs from the browser default of the tag and, for inherited properties (font, colour, text), from the parent: children inherit what their parent shows. Box sizes are the rendered ones, relative to the root. Exact CSS per node: `details/styles.md`.",
    "",
    "## Tree",
    "",
    ...tree,
    "",
    "## Tokens",
    "",
    "### Colours",
    "",
    ...table(["Colour", "Uses", "Where"], tokens.colors.map((c) => [`\`${c.value}\``, String(c.count), usageText(c.usage)])),
    "",
    "### Typography",
    "",
    ...table(["Font family", "Text nodes"], tokens.fontFamilies.map((f) => [`\`${f.value}\``, String(f.count)])),
    "",
    `Font sizes (px, count): ${tokens.fontSizes.map((s) => `${s.value} (${s.count})`).join(", ") || "none"}`,
    "",
    "### Spacing, radii, shadows",
    "",
    `Spacing from padding, margin and gap (px, count): ${tokens.spacing.map((s) => `${s.value} (${s.count})`).join(", ") || "none"}`,
    "",
    `Radii: ${tokens.radii.map((r) => `\`${r.value}\` (${r.count})`).join(", ") || "none"}`,
    "",
    "Shadows:",
    ...(tokens.shadows.length > 0 ? tokens.shadows.map((s) => `- \`${s.value}\` (${s.count})`) : ["- none"]),
    "",
    "## Assets",
    "",
    ...assetsMarkdown(fiche, false),
  ];
  return out.join("\n");
}
