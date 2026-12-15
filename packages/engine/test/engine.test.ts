import type { Analysis, AnalysisNode } from "@claake-rat/fiche";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { all, analyseFixture, find, withFixture } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(() => browser.close());

const byText = (a: Analysis, text: string) => find(a.tree, (n) => n.text === text);
const FIXTURES: [string, string][] = [
  ["hero", "#hero"],
  ["navbar", "#site-header"],
  ["pricing", "#card"],
  ["bento", "#bento"],
  ["buttons", "#buttons"],
];

describe("hero (gradient, CTA, privacy)", () => {
  let a: Analysis;
  beforeAll(async () => {
    a = await analyseFixture(browser, "hero", "#hero");
  });

  it("prunes display:none, visibility:hidden and zero-size nodes", () => {
    const texts = all(a.tree).map((n) => n.text);
    expect(texts).not.toContain("Not visible");
    expect(texts).not.toContain("Ghost text");
    expect(all(a.tree).filter((n) => n !== a.tree && (n.box.w === 0 || n.box.h === 0))).toEqual([]);
  });

  it("collapses wrappers that draw nothing", () => {
    const [first] = a.tree.children ?? [];
    expect(first?.tag).toBe("h1");
    expect(all(a.tree).filter((n) => n.tag === "div")).toEqual([]);
  });

  it("never reads input values and skips password fields", () => {
    const json = JSON.stringify(a);
    expect(json).not.toContain("secret@example.com");
    expect(json).not.toContain("hunter2");
    const inputs = all(a.tree).filter((n) => n.tag === "input");
    expect(inputs.map((n) => n.attrs)).toEqual([{ type: "email", placeholder: "you@company.com" }]);
  });

  it("extracts the gradient, the CTA style and the palette", () => {
    expect(a.tree.style?.["background-image"]).toMatch(/^linear-gradient\(135deg, #5E6AD2 0%, #1B1B2F 60%, #0B0B0F 100%\)$/);
    const cta = byText(a, "Get started");
    expect(cta.attrs?.["href"]).toBe("/signup");
    expect(cta.style).toMatchObject({ "background-color": "#5E6AD2", "border-radius": "8px", "box-shadow": "rgba(94, 106, 210, 0.45) 0px 8px 24px 0px" });
    expect(a.tokens.colors.map((c) => c.value)).toEqual(expect.arrayContaining(["#5E6AD2", "#F4F4F5", "#18181B"]));
  });

  it("keeps declared values such as auto margins", () => {
    expect(a.tree.layout?.["margin"]).toBe("0px auto");
  });

  it("exports the SVG with currentColor resolved", () => {
    expect(a.assets.svgs).toHaveLength(1);
    const [svg] = a.assets.svgs;
    expect(svg?.markup).toContain('stroke="#FFFFFF"');
    expect(svg?.markup).not.toMatch(/currentColor/i);
    expect(svg?.markup).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  it("records images with their natural size and alt text", () => {
    const shot = find(a.tree, (n) => n.tag === "img");
    expect(shot.style).toMatchObject({ "object-fit": "cover", "border-radius": "12px" });
    expect(a.assets.images).toEqual([
      expect.objectContaining({ nodeId: shot.id, kind: "img", naturalWidth: 64, naturalHeight: 32, alt: "Product screenshot", src: expect.stringContaining("data:image/svg+xml") }),
    ]);
  });

  it("reads Google Fonts stylesheet links", async () => {
    const link = "https://fonts.googleapis.com/css2?family=Fixture+Sans:wght@400;600&display=swap";
    const withLink = await withFixture(browser, "hero", async (page) => {
      await page.evaluate((href) => document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href })), link);
      return page.evaluate(() => (globalThis as unknown as { __claakeRat: { analyse: (s: string) => Analysis } }).__claakeRat.analyse("#hero"));
    });
    const sources = withLink.assets.fonts.find((f) => f.family === "Fixture Sans")?.sources;
    expect(sources).toContainEqual({ url: link, via: "google-fonts" });
  });

  it("reads @font-face sources", () => {
    const font = a.assets.fonts.find((f) => f.family === "Fixture Sans");
    expect(font?.sources[0]).toMatchObject({ via: "font-face", format: "woff2", weight: "400 700" });
    expect(font?.sources[0]?.url).toMatch(/fonts\/fixture-sans\.woff2$/);
  });
});

describe("navbar (flex, inheritance, boxes)", () => {
  let a: Analysis;
  beforeAll(async () => {
    a = await analyseFixture(browser, "navbar", "#site-header");
  });

  it("keeps flex settings and drops the default direction", () => {
    const nav = find(a.tree, (n) => n.tag === "nav");
    expect(nav.layout).toMatchObject({ display: "flex", gap: "32px", "align-items": "center" });
    expect(nav.layout).not.toHaveProperty("flex-direction");
    expect(nav.attrs).toEqual({ "aria-label": "Main" });
  });

  it("drops inherited values and keeps overrides", () => {
    const nav = find(a.tree, (n) => n.tag === "nav");
    expect(nav.style).toMatchObject({ "font-size": "14px", "font-weight": "500", "line-height": "20px", color: "#A1A1A1" });
    const pricing = byText(a, "Pricing");
    expect(pricing.style).not.toHaveProperty("font-size");
    expect(pricing.style).not.toHaveProperty("font-weight");
    expect(byText(a, "Product").style?.["color"]).toBe("#F7F8F8");
    // Links keep `color: inherit`: without it the browser paints its own link colour.
    expect(pricing.style?.["color"]).toBe("#A1A1A1");
    const brand = find(a.tree, (n) => n.text === "Acme");
    expect(brand.style ?? {}).not.toHaveProperty("color");
    expect(brand.style ?? {}).not.toHaveProperty("font-family");
  });

  it("measures boxes from the root's top-left, rounded to 0.5px", async () => {
    expect(a.tree.box).toMatchObject({ x: 0, y: 0 });
    expect(a.meta.rootBox).toMatchObject({ x: 24, y: 24 });
    const expected = await withFixture(browser, "navbar", (page) =>
      page.evaluate(() => {
        const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        return { x: rect("nav").left - rect("header").left, y: rect("nav").top - rect("header").top };
      }),
    );
    const nav = find(a.tree, (n) => n.tag === "nav");
    expect(Math.abs(nav.box.x - expected.x)).toBeLessThanOrEqual(0.25);
    expect(Math.abs(nav.box.y - expected.y)).toBeLessThanOrEqual(0.25);
    for (const n of all(a.tree)) for (const v of Object.values(n.box)) expect((v * 2) % 1).toBe(0);
  });

  it("extracts the inline SVG logo with its colour", () => {
    expect(a.assets.svgs[0]?.markup).toContain('fill="#F7F8F8"');
  });
});

describe("pricing card (radius, shadow, tokens)", () => {
  let a: Analysis;
  beforeAll(async () => {
    a = await analyseFixture(browser, "pricing", "#card");
  });

  it("reads radius, border and the two-layer shadow", () => {
    expect(a.tree.style).toMatchObject({
      "border-radius": "16px",
      border: "1px solid #E5E7EB",
      "box-shadow": "rgba(16, 24, 40, 0.06) 0px 1px 2px 0px, rgba(16, 24, 40, 0.14) 0px 12px 32px -8px",
    });
    expect(a.tokens.radii.map((r) => r.value)).toEqual(expect.arrayContaining(["16px", "10px", "999px"]));
    expect(a.tokens.shadows).toHaveLength(1);
  });

  it("builds the palette, type scale and spacing scale", () => {
    expect(a.tokens.colors[0]).toMatchObject({ value: "#111827" });
    expect(a.tokens.colors.map((c) => c.value)).toEqual(expect.arrayContaining(["#FFFFFF", "#4338CA", "#6B7280", "#EEF2FF"]));
    expect(a.tokens.fontSizes.map((s) => s.value)).toEqual([12, 14, 20, 48]);
    expect(a.tokens.spacing.map((s) => s.value)).toEqual(expect.arrayContaining([4, 10, 12, 20, 32]));
    expect(a.tokens.fontFamilies[0]?.value).toBe("Inter, system-ui, sans-serif");
  });

  it("deduplicates identical SVGs", () => {
    expect(a.assets.svgs).toHaveLength(1);
    expect(a.assets.svgs[0]?.nodeIds).toHaveLength(3);
  });
});

describe("bento grid", () => {
  it("keeps declared grid tracks and item spans", async () => {
    const a = await analyseFixture(browser, "bento", "#bento");
    expect(a.tree.layout).toMatchObject({ display: "grid", "grid-template-columns": "repeat(4, 1fr)", "grid-template-rows": "160px 160px 120px", gap: "16px" });
    const tile = (title: string) => find(a.tree, (n) => n.children?.some((c) => c.text === title) ?? false);
    expect(tile("Fast by default").layout?.["grid-column"]).toBe("span 2");
    expect(tile("Automations").layout?.["grid-row"]).toBe("span 2");
    expect(tile("Start today").layout?.["grid-column"]).toBe("1 / -1");
    expect(tile("Start today").style?.["background-image"]).toBe("linear-gradient(90deg, #0EA5E9, #6366F1)");
  });

  it("keeps position, inset, z-index, opacity and transform of a positioned badge", async () => {
    const a = await analyseFixture(browser, "bento", "#bento");
    const pin = find(a.tree, (n) => n.text === "New");
    expect(pin.layout).toMatchObject({ position: "absolute", top: "12px", right: "12px" });
    expect(pin.style).toMatchObject({ "z-index": "3", opacity: "0.8", transform: "translate(0px, -2px)" });
  });

  it("lists CSS background images as assets", async () => {
    const a = await analyseFixture(browser, "bento", "#bento");
    expect(a.assets.images).toEqual([expect.objectContaining({ kind: "background", src: expect.stringMatching(/pattern\.svg$/) })]);
  });
});

describe("button group", () => {
  it("reads per-side borders, per-corner radius and states", async () => {
    const a = await analyseFixture(browser, "buttons", "#buttons");
    const day = byText(a, "Day");
    const week = byText(a, "Week");
    const month = byText(a, "Month");
    expect(day.style).toMatchObject({ border: "1px solid #A5B4FC", "border-radius": "8px 0px 0px 8px", "background-color": "#EEF2FF" });
    expect(week.style).not.toHaveProperty("border");
    expect(week.style).toMatchObject({ "border-top": "1px solid #D1D5DB", "border-left": "none" });
    expect(month.style).toMatchObject({ opacity: "0.5", cursor: "not-allowed", "border-radius": "0px 8px 8px 0px" });
  });
});

describe("page mode and limits", () => {
  it("analyses document.body in page mode", async () => {
    const a = await analyseFixture(browser, "pricing", undefined, { mode: "page" });
    expect(a.meta).toMatchObject({ mode: "page", rootSelector: "body" });
    expect(a.tree.tag).toBe("body");
    expect(a.tree.style?.["background-color"]).toBe("#F6F6F7");
  });

  it("stops at maxNodes and says so", async () => {
    const a = await analyseFixture(browser, "bento", "#bento", { maxNodes: 4 });
    expect(a.meta).toMatchObject({ truncated: true, nodeCount: 4 });
  });

  it("survives Firefox SecurityError when document.open() throws on the defaults iframe", async () => {
    const a = await withFixture(browser, "pricing", async (page) =>
      page.evaluate(() => {
        const origOpen = Document.prototype.open;
        Document.prototype.open = function () {
          throw new DOMException("The operation is insecure.", "SecurityError");
        };
        try {
          return (globalThis as unknown as { __claakeRat: { analyse: (s: string) => Analysis } }).__claakeRat.analyse("#card");
        } finally {
          Document.prototype.open = origOpen;
        }
      }),
    );
    expect(a.meta.mode).toBe("component");
    expect(a.tree.style?.["border-radius"]).toBe("16px");
  });

  it("extracts the full site design system in dna mode", async () => {
    const a = await withFixture(browser, "hero", async (page) => {
      await page.addStyleTag({
        content: `
          :root { --brand: #6b7c5c; --space-md: 16px; }
          @media (prefers-color-scheme: dark) { :root { --brand: #8fa17e; } }
          @media (min-width: 768px) { body { padding: 24px; } }
          @keyframes fadePulse { from { opacity: 0.5; } to { opacity: 1; } }
        `,
      });
      return page.evaluate(() =>
        (globalThis as unknown as { __claakeRat: { analyse: (s?: string, o?: object) => Analysis } }).__claakeRat.analyse(undefined, { mode: "dna" }),
      );
    });
    expect(a.meta).toMatchObject({ mode: "dna", rootSelector: "body" });
    expect(a.designSystem).toBeDefined();
    expect(a.designSystem?.cssVariables).toContainEqual(expect.objectContaining({ name: "--brand", value: "#6b7c5c" }));
    expect(a.designSystem?.themes).toContainEqual(expect.objectContaining({ name: "prefers-color-scheme: dark" }));
    expect(a.designSystem?.breakpoints).toContain("(min-width: 768px)");
    expect(a.designSystem?.motion.keyframes).toContain("fadePulse");
    expect(a.designSystem?.typography.map((t) => t.role)).toEqual(expect.arrayContaining(["body", "h1"]));
    expect(a.designSystem?.sections.length).toBeGreaterThan(0);
    expect(a.designSystem?.components.length).toBeGreaterThan(0);
  });

  it("extracts keyframes, hover rules, sticky stages, and live scroll + pointermove reactions", async () => {
    const a = await withFixture(browser, "hero", async (page) => {
      await page.setViewportSize({ width: 1280, height: 500 });
      await page.addStyleTag({
        content: `
          @keyframes pingWave { 0% { transform: scale(1); opacity: 0.9; } 100% { transform: scale(2.6); opacity: 0; } }
          @media (prefers-reduced-motion: reduce) { .anim-dot { animation: none; } }
          .hover-cta { transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1); cursor: grab; }
          .hover-cta:hover { transform: translateY(-4px); }
          .anim-dot { width: 10px; height: 10px; animation: pingWave 1.8s ease infinite; }
          .runway { height: 1800px; position: relative; }
          .pinned { position: sticky; top: 0; height: 300px; }
          .reveal-box { opacity: 0.01; transform: translateY(24px); height: 120px; }
          .cursor-stage { position: relative; width: 300px; height: 200px; cursor: crosshair; }
          .cursor-follower { position: absolute; pointer-events: none; top: 0; left: 0; transform: translate(0px, 0px); }
        `,
      });
      await page.evaluate(() => {
        const container = document.createElement("div");
        container.innerHTML = `
          <div class="cursor-stage" id="stage">
            <canvas width="300" height="200" style="width:300px;height:200px"></canvas>
            <div class="cursor-follower" id="follower">Click &amp; hold</div>
          </div>
          <button class="hover-cta" id="cta">Hover me</button>
          <span class="anim-dot"></span>
          <div class="runway">
            <div class="pinned" id="pinned"><h2>Pinned Stage</h2></div>
            <div class="reveal-box" id="reveal">Revealed on scroll</div>
          </div>
        `;
        document.body.append(container);
        const follower = document.getElementById("follower")!;
        document.getElementById("stage")!.addEventListener("pointermove", (e) => {
          follower.style.transform = `translate(${Math.round(e.clientX)}px, ${Math.round(e.clientY)}px)`;
        });
        const reveal = document.getElementById("reveal")!;
        window.addEventListener("scroll", () => {
          const p = Math.min(1, window.scrollY / 600);
          reveal.style.opacity = String(0.01 + p * 0.99);
          reveal.style.transform = `translateY(${Math.round((1 - p) * 24)}px)`;
        });
      });
      return page.evaluate(async () => {
        const api = (globalThis as unknown as {
          __claakeRat: {
            analyse: (s?: string, o?: object) => Analysis;
            probeMotion: (a: Analysis) => Promise<Analysis>;
          };
        }).__claakeRat;
        const base = api.analyse(undefined, { mode: "dna" });
        return api.probeMotion(base);
      });
    });

    expect(a.motion).toBeDefined();
    expect(a.motion?.reducedMotionSupport).toBe(true);
    expect(a.motion?.keyframes).toContainEqual(expect.objectContaining({ name: "pingWave" }));
    expect(a.motion?.keyframes.find((k) => k.name === "pingWave")?.steps).toContain("scale(2.6)");
    expect(a.motion?.cursor).toContainEqual(expect.objectContaining({ trigger: "hover", selector: ".hover-cta:hover" }));
    expect(a.motion?.cursor).toContainEqual(expect.objectContaining({ trigger: "cursor-style", details: "cursor: grab" }));
    expect(a.motion?.cursor).toContainEqual(expect.objectContaining({ trigger: "interactive-canvas" }));
    expect(a.motion?.cursor).toContainEqual(expect.objectContaining({ trigger: "pointer-move", selector: "#follower" }));
    expect(a.motion?.scroll).toContainEqual(expect.objectContaining({ kind: "sticky-stage", selector: "#pinned" }));
    expect(a.motion?.scroll.some((s) => s.selector === "#reveal" && (s.kind === "scrub" || s.kind === "reveal"))).toBe(true);
  });
});

describe.each(FIXTURES)("%s: browser defaults are dropped", (name, selector) => {
  it("keeps no default value", async () => {
    const a = await analyseFixture(browser, name, selector);
    const defaults = [
      ["background-color", "transparent"], ["opacity", "1"], ["font-style", "normal"], ["font-weight", "400"],
      ["letter-spacing", "normal"], ["text-transform", "none"], ["box-shadow", "none"], ["border-radius", "0px"],
    ] as const;
    const uaStyled = new Set(["a", "button", "input", "textarea", "select"]); // resetting a UA style is information
    for (const n of all(a.tree) as AnalysisNode[]) {
      if (!uaStyled.has(n.tag)) for (const [prop, value] of defaults) expect(n.style?.[prop], `${n.id} ${prop}`).not.toBe(value);
      if (n.tag === "div" || n.tag === "span") expect(["block", "inline"]).not.toContain(n.layout?.["display"]);
      expect(n.layout?.["position"]).not.toBe("static");
    }
  });
});
