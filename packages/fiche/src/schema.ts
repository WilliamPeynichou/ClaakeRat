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

export const CssVariable = z.object({
  name: z.string(),
  value: z.string(),
  resolved: z.string().optional(),
  scope: z.string(),
});
export type CssVariable = z.infer<typeof CssVariable>;

export const ThemeVariant = z.object({
  name: z.string(),
  selector: z.string(),
  variables: z.record(z.string(), z.string()),
});
export type ThemeVariant = z.infer<typeof ThemeVariant>;

export const TypographyRole = z.object({
  role: z.string(),
  tag: z.string(),
  sample: z.string().optional(),
  fontFamily: z.string(),
  fontSize: z.string(),
  fontWeight: z.string(),
  lineHeight: z.string(),
  letterSpacing: z.string().optional(),
  color: z.string(),
  count: z.number(),
});
export type TypographyRole = z.infer<typeof TypographyRole>;

export const PageSection = z.object({
  tag: z.string(),
  role: z.string(),
  selector: z.string(),
  label: z.string().optional(),
  box: Box,
  background: z.string().optional(),
  layout: z.string().optional(),
});
export type PageSection = z.infer<typeof PageSection>;

export const ComponentRecipe = z.object({
  kind: z.enum(["button", "input", "link", "card", "nav"]),
  count: z.number(),
  sample: z.string().optional(),
  style: Declarations,
});
export type ComponentRecipe = z.infer<typeof ComponentRecipe>;

export const NavigationLink = z.object({
  label: z.string(),
  href: z.string(),
  zone: z.enum(["header", "nav", "footer"]),
});
export type NavigationLink = z.infer<typeof NavigationLink>;

export const KeyframeSpec = z.object({
  name: z.string(),
  steps: z.string(),
});
export type KeyframeSpec = z.infer<typeof KeyframeSpec>;

export const MotionRule = z.object({
  selector: z.string(),
  property: z.enum(["transition", "animation", "waapi"]),
  value: z.string(),
  duration: z.string().optional(),
  easing: z.string().optional(),
  timeline: z.string().optional(),
});
export type MotionRule = z.infer<typeof MotionRule>;

export const ScrollEffect = z.object({
  selector: z.string(),
  kind: z.enum(["css-scroll-timeline", "sticky-stage", "scrub", "reveal", "scroll-snap", "attribute"]),
  label: z.string().optional(),
  details: z.string(),
});
export type ScrollEffect = z.infer<typeof ScrollEffect>;

export const CursorEffect = z.object({
  selector: z.string(),
  trigger: z.enum(["hover", "active", "focus-visible", "pointer-move", "cursor-style", "interactive-canvas"]),
  details: z.string(),
});
export type CursorEffect = z.infer<typeof CursorEffect>;

export const MotionAnalysis = z.object({
  libraries: z.array(z.string()),
  easings: z.array(Counted),
  durations: z.array(Counted),
  keyframes: z.array(KeyframeSpec),
  transitions: z.array(MotionRule),
  animations: z.array(MotionRule),
  scroll: z.array(ScrollEffect),
  cursor: z.array(CursorEffect),
  reducedMotionSupport: z.boolean(),
});
export type MotionAnalysis = z.infer<typeof MotionAnalysis>;

export const SiteDesign = z.object({
  cssVariables: z.array(CssVariable),
  themes: z.array(ThemeVariant),
  breakpoints: z.array(z.string()),
  typography: z.array(TypographyRole),
  sections: z.array(PageSection),
  components: z.array(ComponentRecipe),
  motion: z.object({
    keyframes: z.array(z.string()),
    transitions: z.array(Counted),
    animations: z.array(Counted),
  }),
  navigation: z.array(NavigationLink),
});
export type SiteDesign = z.infer<typeof SiteDesign>;

export const Meta = z.object({
  url: z.string(),
  title: z.string(),
  viewport: z.object({ width: z.number(), height: z.number(), dpr: z.number() }),
  mode: z.enum(["component", "page", "dna"]),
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
  designSystem: SiteDesign.optional(),
  motion: MotionAnalysis.optional(),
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
