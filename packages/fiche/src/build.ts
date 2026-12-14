import { ficheTitle } from "./markdown.ts";
import { type Analysis, type Fiche, SCHEMA_VERSION } from "./schema.ts";

export interface FicheOptions {
  capturedAt: string;
  capture?: Fiche["capture"];
}

/** Wraps an engine analysis in the fiche envelope read by the server (docs/BUNDLE.md). */
export function ficheFromAnalysis(analysis: Analysis, options: FicheOptions): Fiche {
  const { meta } = analysis;
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: meta.mode,
    title: ficheTitle(analysis),
    source: { url: meta.url, title: meta.title, capturedAt: options.capturedAt },
    viewport: meta.viewport,
    ...(options.capture && { capture: options.capture }),
    analysis,
  };
}
