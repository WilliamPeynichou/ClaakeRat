import { normalise } from "./color.ts";

const NS = "http://www.w3.org/2000/svg";
const INHERITED_PAINT: Record<string, string> = {
  fill: "rgb(0, 0, 0)", stroke: "none", "stroke-width": "1px", "stroke-linecap": "butt", "stroke-linejoin": "miter",
  "fill-opacity": "1", "stroke-opacity": "1",
};

/** Standalone, minified markup of an inline SVG: computed paint is written as attributes, currentColor is resolved. */
export function svgMarkup(svg: SVGSVGElement, width: number, height: number): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const color = normalise(getComputedStyle(svg).color);
  const keepClasses = clone.querySelector("style") !== null;
  const sources = [svg, ...svg.querySelectorAll("*")];
  const targets = [clone, ...clone.querySelectorAll("*")];

  sources.forEach((src, i) => {
    const dst = targets[i];
    if (!dst) return;
    const cs = getComputedStyle(src);
    const parent = src === svg ? undefined : getComputedStyle(src.parentElement!);
    for (const [prop, initial] of Object.entries(INHERITED_PAINT)) {
      const value = cs.getPropertyValue(prop);
      if (value !== (parent ? parent.getPropertyValue(prop) : initial)) {
        dst.setAttribute(prop, normalise(value));
        (dst as SVGElement).style.removeProperty(prop);
      }
    }
    if (cs.opacity !== "1") {
      dst.setAttribute("opacity", cs.opacity);
      (dst as SVGElement).style.removeProperty("opacity");
    }
    if (!keepClasses) dst.removeAttribute("class");
    for (const name of dst.getAttributeNames()) {
      if (name.startsWith("data-") || name === "aria-hidden" || name === "focusable") dst.removeAttribute(name);
    }
    const inline = (dst as SVGElement).style;
    for (const name of [...inline]) if (name.startsWith("--")) inline.removeProperty(name);
    if (dst.getAttribute("style") === "") dst.removeAttribute("style");
  });

  clone.setAttribute("xmlns", NS);
  if (!clone.hasAttribute("width")) clone.setAttribute("width", String(width));
  if (!clone.hasAttribute("height")) clone.setAttribute("height", String(height));
  inlineSpriteSymbols(svg, clone);

  return clone.outerHTML
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/currentColor/gi, color)
    .replace(/>\s+</g, "><")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+(\/?>)/g, "$1");
}

/** `<use href="#icon">` pointing at a sprite elsewhere in the page only works inside that page; copy the target in. */
function inlineSpriteSymbols(svg: SVGSVGElement, clone: SVGSVGElement): void {
  const copied = new Set<string>();
  for (const use of clone.querySelectorAll("use")) {
    const href = use.getAttribute("href") ?? use.getAttribute("xlink:href") ?? "";
    const id = href.startsWith("#") ? href.slice(1) : "";
    if (!id || copied.has(id) || [...svg.querySelectorAll("[id]")].some((e) => e.id === id)) continue;
    const target = document.getElementById(id);
    if (!target) continue;
    copied.add(id);
    let defs = clone.querySelector(":scope > defs");
    if (!defs) {
      defs = document.createElementNS(NS, "defs");
      clone.prepend(defs);
    }
    defs.append(target.cloneNode(true));
  }
}
