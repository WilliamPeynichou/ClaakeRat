import type { Analysis, Fiche } from "@claake-rat/fiche";

export type AnalysisMode = "component" | "page" | "dna";

export interface Rect { x: number; y: number; w: number; h: number }

export type PickerMessage =
  | { type: "claake-rat:analysed"; analysis: Analysis; rect: Rect; dpr: number; fullPage?: boolean }
  | { type: "claake-rat:error"; message: string };

/** What the result page reads (raw bytes in IndexedDB, or legacy base64 PNG in storage.session). */
export type LastResult =
  | { fiche: Fiche; imageBytes: Uint8Array; mimeType: string }
  | { fiche: Fiche; png: string }
  | { error: string };

export const LAST_KEY = "last";
