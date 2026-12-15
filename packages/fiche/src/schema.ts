import { z } from "zod";
import { SCHEMA_VERSION } from "./version.ts";

export { SCHEMA_VERSION };

export const Box = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
export type Box = z.infer<typeof Box>;

/** CSS declarations as `property -> value`, values already normalised (hex colours, px). */
const Declarations = z.record(z.string(), z.string());

export const AnalysisNode = z.object({
  id: z.string(),
  tag: z.string(),
  role: z.string(),
  text: z.string().optional(),
  attrs: z.record(z.string(), z.string()).optional(),
  box: Box,
  layout: Declarations.optional(),
  style: Declarations.optional(),
  get children() {
    return z.array(AnalysisNode).optional();
  },
});
export type AnalysisNode = z.infer<typeof AnalysisNode>;

const Counted = z.object({ value: z.string(), count: z.number() });
const CountedPx = z.object({ value: z.number(), count: z.number() });

export const Tokens = z.object({
  colors: z.array(
    z.object({
      value: z.string(),
      count: z.number(),
      usage: z.record(z.string(), z.number()),
    }),
  ),
  fontFamilies: z.array(Counted),
  fontSizes: z.array(CountedPx),
  spacing: z.array(CountedPx),
  radii: z.array(Counted),
  shadows: z.array(Counted),
});
export type Tokens = z.infer<typeof Tokens>;

export const ImageAsset = z.object({
  nodeId: z.string(),
  kind: z.enum(["img", "background"]),
  src: z.string(),
  naturalWidth: z.number().optional(),
  naturalHeight: z.number().optional(),
  alt: z.string().optional(),
});
export type ImageAsset = z.infer<typeof ImageAsset>;

export const SvgAsset = z.object({
  /** Id of the first node using this markup; the file is `svg/<id>.svg`. */
  id: z.string(),
  nodeIds: z.array(z.string()),
  width: z.number(),
  height: z.number(),
  markup: z.string(),
});
export type SvgAsset = z.infer<typeof SvgAsset>;

export const FontSource = z.object({
  url: z.string(),
  via: z.enum(["font-face", "google-fonts"]),
  format: z.string().optional(),
  weight: z.string().optional(),
});
export type FontSource = z.infer<typeof FontSource>;

export const FontAsset = z.object({
  family: z.string(),
  stack: z.string(),
  weights: z.array(z.number()),
  count: z.number(),
  sources: z.array(FontSource),
});
export type FontAsset = z.infer<typeof FontAsset>;

export const Meta = z.object({
  url: z.string(),
  title: z.string(),
  viewport: z.object({ width: z.number(), height: z.number(), dpr: z.number() }),
  mode: z.enum(["component", "page"]),
  rootSelector: z.string(),
  /** Root box in page coordinates (scroll included). */
  rootBox: Box,
  /** Colour behind the root (first opaque ancestor background). */
  backdrop: z.string(),
  nodeCount: z.number(),
  truncated: z.boolean(),
});
export type Meta = z.infer<typeof Meta>;

export const Analysis = z.object({
  meta: Meta,
  tree: AnalysisNode,
  tokens: Tokens,
  assets: z.object({
    images: z.array(ImageAsset),
    svgs: z.array(SvgAsset),
    fonts: z.array(FontAsset),
  }),
});
export type Analysis = z.infer<typeof Analysis>;

export const Fiche = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  kind: z.enum(["component", "page", "dna"]),
  title: z.string(),
  source: z.object({ url: z.string(), title: z.string(), capturedAt: z.string() }),
  viewport: z.object({ width: z.number(), height: z.number(), dpr: z.number() }),
  capture: z.object({ path: z.string(), width: z.number(), height: z.number() }).optional(),
  analysis: Analysis,
});
export type Fiche = z.infer<typeof Fiche>;

export function parseFiche(json: unknown): Fiche {
  return Fiche.parse(json);
}
