import { fileURLToPath } from "node:url";
import { build } from "esbuild";

await build({
  entryPoints: [fileURLToPath(new URL("./src/index.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("./dist/engine.iife.js", import.meta.url)),
  bundle: true,
  format: "iife",
  target: "chrome120",
  legalComments: "none",
});
