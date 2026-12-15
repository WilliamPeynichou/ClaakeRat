import { analyse } from "./analyse.ts";
import { probeMotion } from "./motion-probe.ts";

export type { AnalyseOptions, AnalysisMode } from "./analyse.ts";
export type { ProbeOptions } from "./motion-probe.ts";
export { analyse, probeMotion };

(globalThis as { __claakeRat?: unknown }).__claakeRat = { analyse, probeMotion };
