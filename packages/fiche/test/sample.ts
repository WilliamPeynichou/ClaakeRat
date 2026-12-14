import { type Analysis, ficheFromAnalysis, type Fiche } from "../src/index.ts";

export const analysis: Analysis = {
  meta: {
    url: "https://example.com/pricing",
    title: "Pricing",
    viewport: { width: 1440, height: 900, dpr: 2 },
    mode: "component",
    rootSelector: "#site-header",
    rootBox: { x: 0, y: 0, w: 1200, h: 64 },
    backdrop: "#08090A",
    nodeCount: 6,
    truncated: false,
  },
  tree: {
    id: "n1",
    tag: "header",
    role: "header",
    box: { x: 0, y: 0, w: 1200, h: 64 },
    layout: { display: "flex", "justify-content": "space-between", "align-items": "center", padding: "0px 24px" },
    style: { "font-family": "Inter, system-ui, sans-serif", color: "#F7F8F8", "background-color": "#08090A", "border-bottom": "1px solid #23252A" },
    children: [
      { id: "n2", tag: "svg", role: "svg", box: { x: 24, y: 22, w: 20, h: 20 }, layout: { width: "20px", height: "20px" } },
      { id: "n3", tag: "span", role: "text", text: "Acme", box: { x: 52, y: 23, w: 43, h: 18 }, style: { "font-weight": "600" } },
      {
        id: "n4",
        tag: "nav",
        role: "nav",
        attrs: { "aria-label": "Main" },
        box: { x: 458.5, y: 22, w: 640, h: 20 },
        layout: { display: "flex", "flex-direction": "row", gap: "32px", "align-items": "center" },
        style: { "font-size": "14px", "line-height": "20px", "font-weight": "500", color: "#A1A1A1" },
        children: [
          { id: "n5", tag: "a", role: "link", text: "Docs", attrs: { href: "/docs" }, box: { x: 458.5, y: 22, w: 34, h: 20 }, style: { "text-decoration": "none" } },
          { id: "n6", tag: "a", role: "link", text: "Pricing", attrs: { href: "/pricing" }, box: { x: 524.5, y: 22, w: 46, h: 20 }, style: { color: "#F7F8F8", "text-decoration": "none" } },
        ],
      },
    ],
  },
  tokens: {
    colors: [
      { value: "#A1A1A1", count: 3, usage: { text: 3 } },
      { value: "#F7F8F8", count: 3, usage: { text: 2, background: 1 } },
      { value: "#23252A", count: 1, usage: { border: 1 } },
    ],
    fontFamilies: [{ value: "Inter, system-ui, sans-serif", count: 4 }],
    fontSizes: [{ value: 14, count: 4 }],
    spacing: [{ value: 24, count: 1 }, { value: 32, count: 1 }],
    radii: [{ value: "6px", count: 1 }],
    shadows: [{ value: "rgba(0, 0, 0, 0.08) 0px 1px 2px 0px", count: 1 }],
  },
  assets: {
    images: [],
    svgs: [{ id: "n2", nodeIds: ["n2"], width: 20, height: 20, markup: '<svg width="20" height="20" xmlns="http://www.w3.org/2000/svg"></svg>' }],
    fonts: [{ family: "Inter", stack: "Inter, system-ui, sans-serif", weights: [400, 500, 600], count: 4, sources: [{ url: "https://example.com/inter.woff2", via: "font-face", format: "woff2" }] }],
  },
};

export const fiche: Fiche = ficheFromAnalysis(analysis, {
  capturedAt: "2026-12-14T13:00:00Z",
  capture: { path: "images/capture.png", width: 2400, height: 128 },
});
