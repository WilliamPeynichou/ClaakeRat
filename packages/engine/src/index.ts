import { analyse } from "./analyse.ts";

export type { AnalyseOptions } from "./analyse.ts";
export { analyse };

(globalThis as { __claakeRat?: unknown }).__claakeRat = { analyse };
