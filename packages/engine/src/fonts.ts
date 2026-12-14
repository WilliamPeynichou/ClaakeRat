import type { FontAsset, FontSource } from "@claake-rat/fiche";
import type { TextUse } from "./tokens.ts";

/** First family of a `font-family` stack, without quotes. */
export function primaryFamily(stack: string): string {
  const first = stack.split(",")[0] ?? "";
  return first.trim().replace(/^["']|["']$/g, "");
}

/** Family names requested by a Google Fonts (or compatible) CSS URL. */
export function googleFontsFamilies(href: string): string[] {
  const families = new URL(href).searchParams.getAll("family");
  return families.flatMap((value) => value.split("|")).map((part) => (part.split(":")[0] ?? "").trim()).filter(Boolean);
}

const GOOGLE_HOSTS = /fonts\.googleapis\.com|fonts\.bunny\.net/;

function fromRules(rules: CSSRuleList, base: string, out: Map<string, FontSource[]>, seen: Set<CSSStyleSheet>): void {
  for (const rule of rules) {
    if (rule instanceof CSSFontFaceRule) {
      const family = primaryFamily(rule.style.getPropertyValue("font-family"));
      const weight = rule.style.getPropertyValue("font-weight") || undefined;
      const list = out.get(family) ?? [];
      for (const m of rule.style.getPropertyValue("src").matchAll(/url\((["']?)(.*?)\1\)(?:\s*format\((["']?)(.*?)\3\))?/g)) {
        const [, , url, , format] = m;
        if (url) list.push({ url: new URL(url, base).href, via: "font-face", ...(format && { format }), ...(weight && { weight }) });
      }
      out.set(family, list);
    } else if (rule instanceof CSSImportRule) {
      if (GOOGLE_HOSTS.test(rule.href)) addGoogle(rule.href, out);
      else if (rule.styleSheet && !seen.has(rule.styleSheet)) readSheet(rule.styleSheet, out, seen);
    } else if ("cssRules" in rule) {
      fromRules((rule as CSSGroupingRule).cssRules, base, out, seen);
    }
  }
}

function addGoogle(href: string, out: Map<string, FontSource[]>): void {
  for (const family of googleFontsFamilies(href)) out.set(family, [...(out.get(family) ?? []), { url: href, via: "google-fonts" }]);
}

function readSheet(sheet: CSSStyleSheet, out: Map<string, FontSource[]>, seen: Set<CSSStyleSheet>): void {
  seen.add(sheet);
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch {
    return; // cross-origin stylesheet without CORS: not readable
  }
  fromRules(rules, sheet.href ?? document.baseURI, out, seen);
}

/** Font sources found in readable stylesheets and in Google Fonts links, by family. */
function collectSources(): Map<string, FontSource[]> {
  const out = new Map<string, FontSource[]>();
  const seen = new Set<CSSStyleSheet>();
  for (const sheet of document.styleSheets) readSheet(sheet, out, seen);
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]')) {
    if (GOOGLE_HOSTS.test(link.href)) addGoogle(link.href, out);
  }
  return out;
}

export function fontAssets(uses: TextUse[]): FontAsset[] {
  const sources = collectSources();
  const byFamily = new Map<string, FontAsset>();
  for (const use of uses) {
    const family = primaryFamily(use.stack);
    const asset = byFamily.get(family) ?? { family, stack: use.stack, weights: [], count: 0, sources: dedupe(sources.get(family) ?? []) };
    asset.count++;
    const weight = Number.parseFloat(use.weight);
    if (!asset.weights.includes(weight)) asset.weights.push(weight);
    byFamily.set(family, asset);
  }
  return [...byFamily.values()].map((f) => ({ ...f, weights: f.weights.sort((a, b) => a - b) })).sort((a, b) => b.count - a.count);
}

function dedupe(list: FontSource[]): FontSource[] {
  const seen = new Set<string>();
  return list.filter((s) => !seen.has(s.url + (s.weight ?? "")) && seen.add(s.url + (s.weight ?? "")));
}
