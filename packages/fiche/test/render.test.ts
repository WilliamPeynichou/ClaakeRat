import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { createBundle, renderFiche, renderResume, renderStructure, renderStyles, renderTokens, writeBundle, zipBundle } from "../src/index.ts";
import { fiche } from "./sample.ts";

describe("renderers", () => {
  it("writes one compact line per node", () => {
    const md = renderFiche(fiche);
    expect(md).toContain("  - nav.n4 [flex row, gap 32, align center] 640×20 · 14/20 500 #A1A1A1 aria-label=Main");
    expect(md).toContain('    - a.n5 34×20 · no-underline "Docs" href=/docs');
    expect(md).toContain("  - svg.n2 20×20 → svg/n2.svg");
  });

  it("keeps resume.md short and complete", () => {
    const md = renderResume(fiche);
    expect(md.length).toBeLessThan(4500);
    for (const part of ["# #site-header, example.com", "## Outline", "## Key tokens", "## Files", "details/styles.md", "images/capture.png"]) {
      expect(md).toContain(part);
    }
    expect(md).toContain("Layout: a horizontal flex");
  });

  it("writes exact CSS, one rule per node with declarations", () => {
    const css = renderStyles(fiche);
    expect(css).toContain(".n4 { display: flex; flex-direction: row; gap: 32px; align-items: center; font-size: 14px; line-height: 20px; font-weight: 500; color: #A1A1A1; }");
    expect(css.match(/^\.n\d+ \{/gm)).toHaveLength(6);
  });

  it("proposes custom properties from the tokens", () => {
    const css = renderTokens(fiche);
    expect(css).toContain("--color-text-1: #A1A1A1;");
    expect(css).toContain("--space-24: 24px;");
    expect(css).toContain("--radius-6: 6px;");
  });

  it("lists every node in structure.md with its position", () => {
    expect(renderStructure(fiche)).toContain('- nav.n4 (nav) 458.5,22 640×20 aria-label="Main"');
  });
});

describe("bundle", () => {
  const png = new Uint8Array([137, 80, 78, 71]);
  const bundle = createBundle(fiche, { "images/capture.png": png });

  it("contains the files of docs/BUNDLE.md", () => {
    expect(Object.keys(bundle).sort()).toEqual([
      "details/assets.md", "details/structure.md", "details/styles.md", "details/tokens.md",
      "fiche.json", "fiche.md", "images/capture.png", "resume.md", "svg/n2.svg",
    ]);
  });

  it("rejects paths the contract forbids", () => {
    expect(() => createBundle(fiche, { "images/../x.png": png })).toThrow();
    expect(() => createBundle(fiche, { "images/Capture.PNG": png })).toThrow();
  });

  it("zips and writes the same files", async () => {
    expect(Object.keys(unzipSync(zipBundle(bundle))).sort()).toEqual(Object.keys(bundle).sort());
    const dir = await mkdtemp(join(tmpdir(), "rat-bundle-"));
    await writeBundle(dir, bundle);
    expect((await readdir(join(dir, "details"))).sort()).toEqual(["assets.md", "structure.md", "styles.md", "tokens.md"]);
    expect(JSON.parse(await readFile(join(dir, "fiche.json"), "utf8")).schemaVersion).toBe(1);
  });

  it("includes details/design-system.md and site design summary for dna fiches", () => {
    const dnaFiche = {
      ...fiche,
      kind: "dna" as const,
      title: "Design system, example.com",
      analysis: {
        ...fiche.analysis,
        meta: { ...fiche.analysis.meta, mode: "dna" as const },
        designSystem: {
          cssVariables: [{ name: "--brand", value: "#6B7C5C", scope: ":root" }],
          themes: [{ name: "prefers-color-scheme: dark", selector: "(prefers-color-scheme: dark) { :root }", variables: { "--brand": "#8FA17E" } }],
          breakpoints: ["(min-width: 768px)"],
          typography: [{ role: "h1", tag: "h1", sample: "Hello", fontFamily: "Inter", fontSize: "32px", fontWeight: "700", lineHeight: "40px", color: "#111111", count: 1 }],
          sections: [{ tag: "header", role: "banner", selector: "#site-header", box: { x: 0, y: 0, w: 1200, h: 64 }, background: "#0B0B0F" }],
          components: [{ kind: "button" as const, count: 2, sample: "Start", style: { "background-color": "#6B7C5C", color: "#FFFFFF" } }],
          motion: { keyframes: ["fadeIn"], transitions: [], animations: [] },
          navigation: [{ label: "Docs", href: "/docs", zone: "nav" as const }],
        },
      },
    };
    const dnaBundle = createBundle(dnaFiche, { "images/capture.png": png });
    expect(Object.keys(dnaBundle)).toContain("details/design-system.md");
    const resume = new TextDecoder().decode(dnaBundle["resume.md"]);
    expect(resume).toContain("## Site design system");
    expect(resume).toContain("details/design-system.md");
    const ds = new TextDecoder().decode(dnaBundle["details/design-system.md"]);
    expect(ds).toContain("--brand");
    expect(ds).toContain("(min-width: 768px)");
    expect(ds).toContain("fadeIn");
    const tokens = new TextDecoder().decode(dnaBundle["details/tokens.md"]);
    expect(tokens).toContain("Site CSS custom properties");
  });

  it("includes details/motion.md and motion summary when motion data is present", () => {
    const motionFiche = {
      ...fiche,
      analysis: {
        ...fiche.analysis,
        motion: {
          libraries: ["lenis", "prefers-reduced-motion"],
          easings: [{ value: "cubic-bezier(0.22, 1, 0.36, 1)", count: 3 }],
          durations: [{ value: "180ms", count: 4 }],
          keyframes: [{ name: "statusPing", steps: "0% { opacity: 0.9 } 100% { opacity: 0 }" }],
          transitions: [{ selector: ".btn", property: "transition" as const, value: "transform 180ms ease", duration: "180ms", easing: "ease" }],
          animations: [],
          scroll: [{ selector: "#pinned", kind: "sticky-stage" as const, details: "sticky top:0px, 600px stage in 1800px runway" }],
          cursor: [{ selector: "#follower", trigger: "pointer-move" as const, details: "tracks pointermove: transform" }],
          reducedMotionSupport: true,
        },
      },
    };
    const motionBundle = createBundle(motionFiche, { "images/capture.png": png });
    expect(Object.keys(motionBundle)).toContain("details/motion.md");
    const resume = new TextDecoder().decode(motionBundle["resume.md"]);
    expect(resume).toContain("## Motion, scroll & cursor");
    expect(resume).toContain("details/motion.md");
    const motionMd = new TextDecoder().decode(motionBundle["details/motion.md"]);
    expect(motionMd).toContain("@keyframes statusPing");
    expect(motionMd).toContain("sticky-stage");
    expect(motionMd).toContain("pointer-move");
  });
});
