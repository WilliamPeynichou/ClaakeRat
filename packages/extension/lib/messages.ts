import type { Analysis, Fiche } from "@claake-rat/fiche";

export interface Rect { x: number; y: number; w: number; h: number }

export type PickerMessage =
  | { type: "claake-rat:analysed"; analysis: Analysis; rect: Rect; dpr: number }
  | { type: "claake-rat:error"; message: string };

/** What the result page reads from storage.session (the capture is base64 PNG). */
export type LastResult = { fiche: Fiche; png: string } | { error: string };

export const LAST_KEY = "last";
