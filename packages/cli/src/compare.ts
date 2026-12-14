import type { Analysis, AnalysisNode } from "@claake-rat/fiche";
import pixelmatch from "pixelmatch";
import pngjs from "pngjs";

const { PNG } = pngjs;
const LOOKAHEAD = 12;
const MAX_DIFFERENCES = 25;
const MAX_PIXELS = 16_000_000;
type Category = "structure" | "text" | "style" | "layout" | "visual";
interface Difference {
  category: Category;
  at: string;
  message: string;
}

const round = (n: number) => Math.round(n * 100) / 100;
const score = (agree: number, total: number) => total ? (100 * agree) / total : 100;
const kind = (node: AnalysisNode) => `${node.tag}:${node.role}`;
const anchor = (node: AnalysisNode) => `${kind(node)}|${node.text ?? node.attrs?.["aria-label"] ?? node.attrs?.alt ?? ""}`;
const describe = (node: AnalysisNode) => `${node.tag}${node.text ? ` ${JSON.stringify(node.text.slice(0, 100))}` : ""}`;

function countTree(root: AnalysisNode): number {
  const pending = [root];
  let count = 0;
  while (pending.length) {
    const node = pending.pop()!;
    count++;
    for (const child of node.children ?? []) pending.push(child);
  }
  return count;
}

function readPng(bytes: Uint8Array, label: string) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length < 33 || data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || data.readUInt32BE(8) !== 13 || data.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error(`${label} is not a PNG`);
  }
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (!width || !height || width * height > MAX_PIXELS) throw new Error(`${label} exceeds 16 megapixels or has invalid dimensions`);
  try {
    return PNG.sync.read(data);
  } catch {
    throw new Error(`${label} is not a readable PNG`);
  }
}

export function compare(reference: Analysis, candidate: Analysis, referencePng: Uint8Array, candidatePng: Uint8Array) {
  const diff: Difference[] = [];
  let differenceCount = 0;
  function record(category: Category, at: string, message: string) {
    differenceCount++;
    if (diff.length < MAX_DIFFERENCES) diff.push({ category, at, message });
  }

  const left = readPng(referencePng, "Reference capture");
  const right = readPng(candidatePng, "Candidate capture");
  const width = Math.min(left.width, right.width);
  const height = Math.min(left.height, right.height);
  const sameSize = left.width === right.width && left.height === right.height;
  function overlap(image: typeof left) {
    if (image.width === width && image.height === height) return image.data;
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      const start = y * image.width * 4;
      image.data.copy(data, y * width * 4, start, start + width * 4);
    }
    return data;
  }
  const pixels = new PNG({ width, height });
  const changedPixels = pixelmatch(overlap(left), overlap(right), pixels.data, width, height, { threshold: 0.1 });
  const overlapArea = width * height;
  const unionArea = left.width * left.height + right.width * right.height - overlapArea;
  if (!sameSize) record("visual", "capture", `Dimensions ${left.width}×${left.height} → ${right.width}×${right.height}; diff shows the common area only`);
  if (changedPixels) record("visual", "capture", `${round(100 * changedPixels / overlapArea)}% of pixels differ in the common area`);

  let matches = 0, textTests = 0, textMatches = 0, styleTests = 0, styleMatches = 0, layoutMatches = 0;
  function compareNode(a: AnalysisNode, b: AnalysisNode, at: string) {
    if (kind(a) !== kind(b)) {
      record("structure", at, `${describe(a)} replaced by ${describe(b)}`);
      return;
    }
    matches++;
    if (a.text || b.text) {
      textTests++;
      if (a.text === b.text) textMatches++;
      else record("text", at, `${describe(a)} → ${describe(b)}`);
    }
    const props = { ...a.layout, ...a.style };
    const next = { ...b.layout, ...b.style };
    for (const prop of Array.from(new Set([...Object.keys(props), ...Object.keys(next)])).sort()) {
      styleTests++;
      if (props[prop] === next[prop]) styleMatches++;
      else record("style", at, `${prop}: ${props[prop]?.slice(0, 150) ?? "(default)"} → ${next[prop]?.slice(0, 150) ?? "(default)"}`);
    }
    const moved = (["x", "y", "w", "h"] as const).filter((key) => Math.abs(a.box[key] - b.box[key]) > 1);
    if (!moved.length) layoutMatches++;
    else record("layout", at, moved.map((key) => `${key}: ${a.box[key]} → ${b.box[key]} px`).join(", "));

    const before = a.children ?? [];
    const after = b.children ?? [];
    let i = 0;
    let j = 0;
    while (i < before.length || j < after.length) {
      const old = before[i];
      const current = after[j];
      const path = `${at}/${old?.tag ?? current!.tag}[${i + 1}]`;
      if (old && current && anchor(old) !== anchor(current)) {
        // Look for a nearby identical sibling before treating a change as a replacement.
        const ins = after.slice(j + 1, j + 1 + LOOKAHEAD).findIndex((n) => anchor(n) === anchor(old));
        const del = before.slice(i + 1, i + 1 + LOOKAHEAD).findIndex((n) => anchor(n) === anchor(current));
        if (ins >= 0 && (del < 0 || ins <= del)) {
          record("structure", path, `Added ${describe(current)}`);
          j++;
          continue;
        }
        if (del >= 0) {
          record("structure", path, `Removed ${describe(old)}`);
          i++;
          continue;
        }
      }
      if (old && current) compareNode(old, current, path);
      else if (old) record("structure", path, `Removed ${describe(old)}`);
      else if (current) record("structure", path, `Added ${describe(current)}`);
      if (old) i++;
      if (current) j++;
    }
  }
  compareNode(reference.tree, candidate.tree, reference.tree.tag);

  const raw = {
    structure: score(matches * 2, countTree(reference.tree) + countTree(candidate.tree)),
    text: score(textMatches, textTests),
    style: score(styleMatches, styleTests),
    layout: score(layoutMatches, matches),
    visual: score(overlapArea - changedPixels, unionArea),
  };
  const overall = raw.structure * 0.25 + raw.text * 0.10 + raw.style * 0.10 + raw.layout * 0.15 + raw.visual * 0.40;
  return {
    report: {
      score: round(overall),
      scores: { structure: round(raw.structure), text: round(raw.text), style: round(raw.style), layout: round(raw.layout), visual: round(raw.visual) },
      images: { reference: { width: left.width, height: left.height }, candidate: { width: right.width, height: right.height }, changedPixels, outsideOverlap: unionArea - overlapArea },
      differences: diff,
      differenceCount,
      truncatedAnalysis: reference.meta.truncated || candidate.meta.truncated,
    },
    diffPng: PNG.sync.write(pixels),
  };
}
