import type { Analysis, AnalysisNode, ImageAsset, SvgAsset } from "@claake-rat/fiche";
import { normalise } from "./color.ts";
import { Defaults } from "./defaults.ts";
import { extractSiteDesign } from "./design-system.ts";
import { fontAssets } from "./fonts.ts";
import { extractMotion } from "./motion.ts";
import { selectorFor } from "./selector.ts";
import { svgMarkup } from "./svg.ts";
import { buildTokens, type TextUse } from "./tokens.ts";
import { shortenDataUris, TreeBuilder } from "./tree.ts";

export type AnalysisMode = "component" | "page" | "dna";

export interface AnalyseOptions {
  /** `component` analyses the given root, `page` analyses document.body, `dna` analyses the entire site design system. */
  mode?: AnalysisMode;
  maxNodes?: number;
}

const DEFAULT_MAX_NODES = 2000;
const FULL_SITE_MAX_NODES = 5000;
const half = (n: number) => Math.round(n * 2) / 2;

function resolveRoot(rootOrSelector: Element | string | null | undefined, mode: AnalysisMode): { root: Element; selector: string } {
  if (mode === "page" || mode === "dna") return { root: document.body, selector: "body" };
  if (!rootOrSelector) throw new Error("claake-rat: component mode needs a root element or a selector");
  if (typeof rootOrSelector !== "string") return { root: rootOrSelector, selector: selectorFor(rootOrSelector) };
  const root = document.querySelector(rootOrSelector);
  if (!root) throw new Error(`claake-rat: no element matches "${rootOrSelector}"`);
  return { root, selector: rootOrSelector };
}

/** Colour behind the root: the first opaque ancestor background, else white. */
function backdropOf(root: Element): string {
  for (let el = root.parentElement; el; el = el.parentElement) {
    const bg = normalise(getComputedStyle(el).backgroundColor);
    if (bg !== "transparent" && !bg.startsWith("rgba")) return bg;
  }
  return "#FFFFFF";
}

function preorder(node: AnalysisNode, visit: (n: AnalysisNode) => void): void {
  visit(node);
  node.children?.forEach((child) => preorder(child, visit));
}

export function analyse(rootOrSelector?: Element | string | null, options: AnalyseOptions = {}): Analysis {
  const mode = options.mode ?? (rootOrSelector ? "component" : "page");
  const { root, selector } = resolveRoot(rootOrSelector, mode);
  const rect = root.getBoundingClientRect();
  const defaults = new Defaults();
  try {
    const defaultLimit = mode === "component" ? DEFAULT_MAX_NODES : FULL_SITE_MAX_NODES;
    const builder = new TreeBuilder(root, defaults, options.maxNodes ?? defaultLimit);
    const tree = builder.build();

    const nodes: AnalysisNode[] = [];
    preorder(tree, (node) => {
      node.id = `n${nodes.length + 1}`;
      nodes.push(node);
    });

    const images: ImageAsset[] = [];
    const svgs = new Map<string, SvgAsset>();
    const texts: TextUse[] = [];
    for (const node of nodes) {
      const info = builder.info.get(node);
      if (info?.text) texts.push(info.text);
      if (node.tag === "img") {
        const img = info?.el as HTMLImageElement;
        images.push({
          nodeId: node.id,
          kind: "img",
          src: shortenDataUris(img.currentSrc || img.src),
          ...(img.naturalWidth > 0 && { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight }),
          ...(img.alt && { alt: img.alt }),
        });
      }
      for (const [, url] of (node.style?.["background-image"] ?? "").matchAll(/url\("?([^")]+)"?\)/g)) {
        if (url) images.push({ nodeId: node.id, kind: "background", src: shortenDataUris(url) });
      }
      if (node.tag === "svg" && info) {
        const markup = svgMarkup(info.el as SVGSVGElement, node.box.w, node.box.h);
        const known = svgs.get(markup);
        if (known) known.nodeIds.push(node.id);
        else svgs.set(markup, { id: node.id, nodeIds: [node.id], width: node.box.w, height: node.box.h, markup });
      }
    }

    return {
      meta: {
        url: location.href,
        title: document.title,
        viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
        mode,
        rootSelector: selector,
        rootBox: { x: half(rect.left + window.scrollX), y: half(rect.top + window.scrollY), w: half(rect.width), h: half(rect.height) },
        backdrop: backdropOf(root),
        nodeCount: nodes.length,
        truncated: builder.truncated,
      },
      tree,
      tokens: buildTokens(nodes, (node) => builder.info.get(node)?.text),
      assets: { images, svgs: [...svgs.values()], fonts: fontAssets(texts) },
      ...(mode === "dna" && { designSystem: extractSiteDesign(nodes) }),
      ...(() => {
        const motion = extractMotion(root, mode !== "component");
        return motion ? { motion } : {};
      })(),
    };
  } finally {
    defaults.dispose();
  }
}
