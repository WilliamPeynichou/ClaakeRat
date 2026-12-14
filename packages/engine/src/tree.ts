import type { AnalysisNode } from "@claake-rat/fiche";
import { normalise } from "./color.ts";
import type { Defaults } from "./defaults.ts";
import { Reader } from "./reader.ts";
import { roleOf } from "./roles.ts";
import { type ContainerKind, type Decls, drawsNothing, extract, INHERITED_KEYS } from "./style.ts";
import type { TextUse } from "./tokens.ts";

const SKIP = new Set(["script", "style", "noscript", "template", "link", "meta", "head", "title", "base", "br", "wbr", "source", "track", "datalist", "param"]);
/** Elements whose content is not read: SVG is exported whole, form controls hold user data. */
const LEAF = new Set(["svg", "img", "input", "textarea", "select", "video", "audio", "canvas", "iframe", "object", "embed"]);
const BUTTON_INPUTS = new Set(["button", "submit", "reset"]);
const MAX_TEXT = 500;
const MAX_DATA_URI = 600;

const half = (n: number) => Math.round(n * 2) / 2;

export function shortenDataUris(value: string): string {
  return value.replace(/data:[^"')\s]{600,}/g, (uri) => `${uri.slice(0, uri.indexOf(","))},…[${uri.length} chars omitted]`);
}

interface ParentContext {
  reader: Reader;
  kind: ContainerKind;
}

export class TreeBuilder {
  /** Per kept node: its element and, for text nodes, the effective typography (used for tokens and fonts). */
  readonly info = new WeakMap<AnalysisNode, { el: Element; text?: TextUse }>();
  count = 0;
  truncated = false;
  private defaultReaders = new Map<Element, Reader>();
  private sentinelRoot: Reader;
  private rootRect: DOMRect;

  constructor(
    private root: Element,
    private defaults: Defaults,
    private maxNodes: number,
  ) {
    this.sentinelRoot = this.readerFor(defaults.sentinelRoot);
    this.rootRect = root.getBoundingClientRect();
  }

  build(): AnalysisNode {
    const [node] = this.visit(this.root, null);
    if (!node) throw new Error("claake-rat: the root element is not visible");
    return node;
  }

  private readerFor(clean: Element): Reader {
    let reader = this.defaultReaders.get(clean);
    if (!reader) this.defaultReaders.set(clean, (reader = new Reader(clean)));
    return reader;
  }

  private visitChildren(el: Element, parent: ParentContext | null): AnalysisNode[] {
    return childElements(el).flatMap((child) => this.visit(child, parent));
  }

  private visit(el: Element, parent: ParentContext | null): AnalysisNode[] {
    const tag = el.localName;
    const isRoot = el === this.root;
    if (SKIP.has(tag)) return [];
    if (tag === "input" && ["password", "hidden"].includes((el as HTMLInputElement).type)) return [];
    const r = new Reader(el);
    const display = r.get("display");
    if (display === "none") return [];
    if (!isRoot && (display === "contents" || r.get("visibility") !== "visible")) return this.visitChildren(el, parent);
    if (this.count >= this.maxNodes) {
      this.truncated = true;
      return [];
    }
    this.count++;

    const rect = el.getBoundingClientRect();
    const box = {
      x: half(rect.left - this.rootRect.left),
      y: half(rect.top - this.rootRect.top),
      w: half(rect.width),
      h: half(rect.height),
    };
    const clean = this.defaults.forElement(el);
    const { layout, style, kind } = extract(el, {
      r,
      d: this.readerFor(clean),
      sentinel: this.readerFor(this.defaults.forElement(el, true)),
      sentinelRoot: this.sentinelRoot,
      parent: parent?.reader ?? null,
      parentKind: parent?.kind ?? "other",
      box,
    });

    const children = LEAF.has(tag) ? [] : this.visitChildren(el, { reader: r, kind });
    const invisibleBox = box.w === 0 || box.h === 0 || (box.w <= 1 && box.h <= 1);
    if (!isRoot && invisibleBox && children.length === 0) return [];

    const text = this.textOf(el);
    const attrs = this.attrsOf(el);
    const role = roleOf(el, Boolean(text), children.length > 0);

    const only = children[0];
    if (!isRoot && only && children.length === 1 && !text && !attrs && role === "container" && sameBox(box, only.box) && drawsNothing(layout, style)) {
      const inheritedStyle = Object.fromEntries(Object.entries(style).filter(([k]) => INHERITED_KEYS.has(k)));
      if (Object.keys(inheritedStyle).length > 0) only.style = { ...inheritedStyle, ...only.style };
      return [only];
    }

    const node: AnalysisNode = { id: "", tag, role, box };
    if (text) node.text = text;
    if (attrs) node.attrs = attrs;
    if (Object.keys(layout).length > 0) node.layout = layout;
    if (Object.keys(style).length > 0) node.style = style;
    if (children.length > 0) node.children = children;
    this.info.set(node, {
      el,
      ...(text && { text: { color: normalise(r.get("color")), stack: r.get("font-family"), size: Number.parseFloat(r.get("font-size")), weight: r.get("font-weight") } }),
    });
    return [node];
  }

  private textOf(el: Element): string | undefined {
    const tag = el.localName;
    if (LEAF.has(tag)) {
      const input = el as HTMLInputElement;
      return tag === "input" && BUTTON_INPUTS.has(input.type) ? input.getAttribute("value")?.trim() || undefined : undefined;
    }
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (!own) return undefined;
    return own.length > MAX_TEXT ? `${own.slice(0, MAX_TEXT)}…` : own;
  }

  private attrsOf(el: Element): Decls | undefined {
    const attrs: Decls = {};
    const put = (name: string, value: string | null | undefined) => {
      if (value) attrs[name] = shortenDataUris(value.trim());
    };
    const tag = el.localName;
    put("aria-label", el.getAttribute("aria-label"));
    if (tag === "a") put("href", el.getAttribute("href"));
    if (tag === "img") {
      put("alt", el.getAttribute("alt"));
      put("src", (el as HTMLImageElement).currentSrc || el.getAttribute("src"));
    }
    if (tag === "video") put("src", (el as HTMLVideoElement).currentSrc);
    if (tag === "input") {
      put("type", (el as HTMLInputElement).type);
      put("placeholder", el.getAttribute("placeholder"));
    }
    if (tag === "textarea") put("placeholder", el.getAttribute("placeholder"));
    return Object.keys(attrs).length > 0 ? attrs : undefined;
  }
}

/** Children as rendered: an open shadow root replaces the light children, a slot shows what is assigned to it. */
function childElements(el: Element): Element[] {
  if (el instanceof HTMLSlotElement) {
    const assigned = el.assignedElements({ flatten: true });
    return assigned.length > 0 ? assigned : [...el.children];
  }
  return [...(el.shadowRoot ?? el).children];
}

function sameBox(a: AnalysisNode["box"], b: AnalysisNode["box"]): boolean {
  return Math.abs(a.x - b.x) <= 0.5 && Math.abs(a.y - b.y) <= 0.5 && Math.abs(a.w - b.w) <= 0.5 && Math.abs(a.h - b.h) <= 0.5;
}
