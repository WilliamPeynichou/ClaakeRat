import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const build = (path: string) => execFileSync(process.execPath, [fileURLToPath(new URL(path, import.meta.url))]);

export default function setup() {
  build("../../engine/build.mjs");
  build("../build.mjs");
}
