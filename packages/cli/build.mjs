import { fileURLToPath } from "node:url";
import { build } from "esbuild";

await build({
  entryPoints: [fileURLToPath(new URL("./src/cli.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("./dist/cli.js", import.meta.url)),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["playwright", "pngjs", "yauzl"],
  banner: { js: "#!/usr/bin/env node" },
  legalComments: "none",
});
