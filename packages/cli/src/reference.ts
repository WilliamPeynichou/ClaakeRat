import { open, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { parseFiche, type Fiche } from "@claake-rat/fiche";
import yauzl, { type ZipFile } from "yauzl";

const MAX_FICHE = 8 * 1024 * 1024;
export const MAX_PNG_BYTES = 16 * 1024 * 1024;
const MAX_ZIP = 32 * 1024 * 1024;
const MAX_NODES = 10_000;

async function readFile(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw new Error(`Not a regular file or too large: ${path}`);
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new Error(`File changed while reading: ${path}`);
      offset += bytesRead;
    }
    return data;
  } finally {
    await file.close();
  }
}

async function zipFiles(path: string): Promise<Map<string, Buffer>> {
  const bytes = await readFile(path, MAX_ZIP);
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true }, (error, file) => error ? reject(error) : resolve(file));
  });
  try {
    if (zip.entryCount > 200) throw new Error("Reference ZIP has more than 200 entries");
    return await new Promise<Map<string, Buffer>>((resolve, reject) => {
      const files = new Map<string, Buffer>();
      zip.on("error", reject);
      zip.once("end", () => resolve(files));
      zip.on("entry", (entry: yauzl.Entry) => {
        const name = entry.fileName;
        const sizeLimit = name === "fiche.json" ? MAX_FICHE : name === "images/capture.png" ? MAX_PNG_BYTES : 0;
        if (!sizeLimit) return zip.readEntry();
        if (entry.uncompressedSize > sizeLimit || files.has(name)) return reject(new Error(`Oversized or duplicate ZIP entry: ${name}`));
        zip.openReadStream(entry, (error, stream) => {
          if (error) return reject(error);
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on("error", reject);
          stream.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > sizeLimit) stream.destroy(new Error(`Oversized ZIP entry: ${name}`));
            else chunks.push(chunk);
          });
          stream.once("end", () => {
            files.set(name, Buffer.concat(chunks, size));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}

function checkTreeDepth(json: unknown): void {
  const root = (json as { analysis?: { tree?: unknown } } | null)?.analysis?.tree;
  const pending = [{ node: root, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    if (++count > MAX_NODES || depth > 128) throw new Error("Reference tree exceeds the check limits (10,000 nodes, 128 levels)");
    const children = (node as { children?: unknown } | null)?.children;
    if (Array.isArray(children)) {
      if (children.length + pending.length + count > MAX_NODES) throw new Error("Reference tree has more than 10,000 nodes");
      for (const child of children) pending.push({ node: child, depth: depth + 1 });
    }
  }
}

export async function readReference(input: string): Promise<{ fiche: Fiche; png: Buffer }> {
  const path = await realpath(input);
  const files = (await stat(path)).isDirectory() ? undefined : await zipFiles(path);
  async function get(name: string, limit: number): Promise<Buffer> {
    if (files) {
      const content = files.get(name);
      if (!content) throw new Error(`Missing ${name} in the reference ZIP`);
      return content;
    }
    const file = await realpath(join(path, name));
    const rel = relative(path, file);
    if (rel.split(sep)[0] === "..") throw new Error(`Reference file leaves the bundle: ${name}`);
    return readFile(file, limit);
  }
  const json: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await get("fiche.json", MAX_FICHE)));
  checkTreeDepth(json);
  const fiche = parseFiche(json);
  if (fiche.kind === "dna") throw new Error("Check supports component or page fiches, not DNA fiches");
  if (!fiche.capture || fiche.capture.path !== "images/capture.png") throw new Error("Reference fiche has no standard images/capture.png capture");
  const { width, height, dpr } = fiche.viewport;
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 4096) || dpr <= 0 || dpr > 3) {
    throw new Error("Reference viewport is out of bounds (maximum 4096 per side, DPR at most 3)");
  }
  return { fiche, png: await get("images/capture.png", MAX_PNG_BYTES) };
}
