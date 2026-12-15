import type {
  AnalysisNode,
  ComponentRecipe,
  CssVariable,
  NavigationLink,
  PageSection,
  SiteDesign,
  ThemeVariant,
  TypographyRole,
} from "@claake-rat/fiche";
import { normalise } from "./color.ts";
import { selectorFor } from "./selector.ts";

const half = (n: number) => Math.round(n * 2) / 2;
const MAX_VARS = 160;
const MAX_THEME_VARS = 60;
const MAX_SECTIONS = 40;
const MAX_NAV_LINKS = 40;
const MAX_SAMPLE = 60;

const ROOT_SELECTOR = /(?:^|,)\s*(?::root|html|body)\s*(?:,|$)/i;
const THEME_SELECTOR = /(?:prefers-color-scheme|data-theme|data-color-scheme|data-mode|\.(?:dark|light|theme-[\w-]+))\b/i;

function trimText(value: string | null | undefined, max = MAX_SAMPLE): string | undefined {
  const clean = (value ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function isVisible(el: Element): boolean {
  const cs = getComputedStyle(el);
  if (cs.display === "none" || cs.visibility !== "visible" || cs.opacity === "0") return false;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1;
}

function parseMinWidth(query: string): number {
  const match = query.match(/(\d+(?:\.\d+)?)\s*(px|em|rem)/i);
  if (!match) return Number.POSITIVE_INFINITY;
  const n = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  return unit === "px" ? n : n * 16;
}

function extractStylesheets(): {
  cssVariables: CssVariable[];
  themes: ThemeVariant[];
  breakpoints: string[];
  keyframes: string[];
} {
  const vars = new Map<string, CssVariable>();
  const themes = new Map<string, ThemeVariant>();
  const breakpoints = new Set<string>();
  const keyframes = new Set<string>();
  const seen = new Set<CSSStyleSheet>();
  const rootComputed = getComputedStyle(document.documentElement);

  const recordRootVar = (name: string, raw: string, scope: string) => {
    if (vars.size >= MAX_VARS && !vars.has(name)) return;
    const value = normalise(raw.trim());
    if (!value) return;
    const computed = normalise(rootComputed.getPropertyValue(name).trim());
    vars.set(name, {
      name,
      value,
      ...(computed && computed !== value && { resolved: computed }),
      scope,
    });
  };

  const recordTheme = (name: string, selector: string, decls: CSSStyleDeclaration) => {
    const key = `${name}|${selector}`;
    let entry = themes.get(key);
    for (let i = 0; i < decls.length; i++) {
      const prop = decls[i]!;
      if (!prop.startsWith("--")) continue;
      const val = normalise(decls.getPropertyValue(prop).trim());
      if (!val) continue;
      if (!entry) {
        entry = { name, selector, variables: {} };
        themes.set(key, entry);
      }
      if (Object.keys(entry.variables).length < MAX_THEME_VARS) entry.variables[prop] = val;
    }
  };

  const visitRules = (rules: CSSRuleList, mediaContext?: string): void => {
    for (const rule of rules) {
      try {
        if ("style" in rule && "selectorText" in rule && typeof (rule as CSSStyleRule).selectorText === "string") {
          const styleRule = rule as CSSStyleRule;
          const sel = styleRule.selectorText.trim();
          const inColorScheme = mediaContext && /prefers-color-scheme\s*:\s*(dark|light)/i.exec(mediaContext);
          if (inColorScheme) {
            recordTheme(`prefers-color-scheme: ${inColorScheme[1]!.toLowerCase()}`, `${mediaContext} { ${sel} }`, styleRule.style);
          } else if (THEME_SELECTOR.test(sel)) {
            const label = sel.length > 64 ? `${sel.slice(0, 63)}…` : sel;
            recordTheme(label, sel, styleRule.style);
          } else if (ROOT_SELECTOR.test(sel)) {
            for (let i = 0; i < styleRule.style.length; i++) {
              const prop = styleRule.style[i]!;
              if (prop.startsWith("--")) recordRootVar(prop, styleRule.style.getPropertyValue(prop), sel);
            }
          }
        } else if (rule.type === 4 || "media" in rule) {
          const mediaRule = rule as CSSMediaRule;
          const condition = mediaRule.conditionText || mediaRule.media?.mediaText || "";
          if (condition && /\b(?:min|max)-width\b|\bwidth\s*[<>]=?/i.test(condition)) {
            breakpoints.add(condition.replace(/\s+/g, " ").trim());
          }
          visitRules(mediaRule.cssRules, condition || mediaContext);
        } else if (rule.type === 7 || ("name" in rule && "cssRules" in rule && !("media" in rule) && !("conditionText" in rule))) {
          const kf = rule as CSSKeyframesRule;
          if (kf.name) keyframes.add(kf.name);
        } else if (rule.type === 3 && "styleSheet" in rule) {
          const imported = (rule as CSSImportRule).styleSheet;
          if (imported && !seen.has(imported)) readSheet(imported);
        } else if ("cssRules" in rule) {
          visitRules((rule as CSSGroupingRule).cssRules, mediaContext);
        }
      } catch {
        // Ignore cross-origin or unreadable CSS rules.
      }
    }
  };

  const readSheet = (sheet: CSSStyleSheet): void => {
    seen.add(sheet);
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      return;
    }
    visitRules(rules);
  };

  for (const sheet of document.styleSheets) readSheet(sheet);

  // Also read inline custom properties on <html> and <body>.
  for (const [scope, el] of [[":root (inline)", document.documentElement], ["body (inline)", document.body]] as const) {
    if (!el) continue;
    const inline = (el as HTMLElement).style;
    for (let i = 0; i < inline.length; i++) {
      const prop = inline[i]!;
      if (prop.startsWith("--")) recordRootVar(prop, inline.getPropertyValue(prop), scope);
    }
  }

  return {
    cssVariables: [...vars.values()],
    themes: [...themes.values()].slice(0, 12),
    breakpoints: [...breakpoints].sort((a, b) => parseMinWidth(a) - parseMinWidth(b) || a.localeCompare(b)).slice(0, 24),
    keyframes: [...keyframes].sort().slice(0, 40),
  };
}

function extractTypography(): TypographyRole[] {
  const targets: { role: string; selector: string }[] = [
    { role: "body", selector: "body" },
    { role: "h1", selector: "h1" },
    { role: "h2", selector: "h2" },
    { role: "h3", selector: "h3" },
    { role: "h4", selector: "h4" },
    { role: "h5", selector: "h5" },
    { role: "h6", selector: "h6" },
    { role: "paragraph", selector: "p" },
    { role: "link", selector: "a[href]" },
    { role: "button", selector: 'button, [role="button"]' },
    { role: "code", selector: "code, pre" },
  ];

  const out: TypographyRole[] = [];
  for (const { role, selector } of targets) {
    const els = [...document.querySelectorAll(selector)].filter((el) => role === "body" || isVisible(el));
    if (els.length === 0) continue;

    const groups = new Map<string, { entry: TypographyRole; count: number }>();
    for (const el of els) {
      const cs = getComputedStyle(el);
      const fontFamily = cs.fontFamily;
      const fontSize = cs.fontSize;
      const fontWeight = cs.fontWeight;
      const lineHeight = cs.lineHeight;
      const letterSpacing = cs.letterSpacing !== "normal" && cs.letterSpacing !== "0px" ? cs.letterSpacing : undefined;
      const color = normalise(cs.color);
      const sig = `${fontFamily}|${fontSize}|${fontWeight}|${lineHeight}|${letterSpacing ?? ""}|${color}`;
      const existing = groups.get(sig);
      if (existing) {
        existing.count++;
      } else {
        const sample = role === "body" ? undefined : trimText(el.textContent, 48);
        groups.set(sig, {
          count: 1,
          entry: {
            role,
            tag: el.localName,
            ...(sample && { sample }),
            fontFamily,
            fontSize,
            fontWeight,
            lineHeight,
            ...(letterSpacing && { letterSpacing }),
            color,
            count: 1,
          },
        });
      }
    }

    const top = [...groups.values()].sort((a, b) => b.count - a.count)[0];
    if (top) out.push({ ...top.entry, count: els.length });
  }
  return out;
}

function extractSections(): PageSection[] {
  const candidates = new Set<Element>(
    document.querySelectorAll('header, nav, main, section, article, aside, footer, [role="banner"], [role="navigation"], [role="main"], [role="contentinfo"]'),
  );
  // If <main> exists and has no semantic <section> children, include its direct visual blocks.
  const main = document.querySelector("main") ?? document.body;
  if (main && main.querySelectorAll("section").length === 0) {
    for (const child of main.children) {
      const r = child.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 48) candidates.add(child);
    }
  }

  const sections: PageSection[] = [];
  for (const el of candidates) {
    if (!isVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 24) continue;
    const cs = getComputedStyle(el);
    const bg = normalise(cs.backgroundColor);
    const bgImg = cs.backgroundImage !== "none" ? normalise(cs.backgroundImage) : "";
    const heading = el.querySelector("h1, h2, h3");
    const label = trimText(el.getAttribute("aria-label") || heading?.textContent);
    const layoutParts: string[] = [];
    if (cs.display.includes("grid")) {
      layoutParts.push("grid");
      if (cs.gridTemplateColumns && cs.gridTemplateColumns !== "none") layoutParts.push(`cols ${cs.gridTemplateColumns}`);
    } else if (cs.display.includes("flex")) {
      layoutParts.push(cs.flexDirection.startsWith("column") ? "flex column" : "flex row");
    }
    if (cs.gap && cs.gap !== "normal" && cs.gap !== "0px") layoutParts.push(`gap ${cs.gap}`);
    if (cs.padding && cs.padding !== "0px") layoutParts.push(`pad ${cs.padding}`);

    sections.push({
      tag: el.localName,
      role: el.getAttribute("role") || el.localName,
      selector: selectorFor(el),
      ...(label && { label }),
      box: {
        x: half(rect.left + window.scrollX),
        y: half(rect.top + window.scrollY),
        w: half(rect.width),
        h: half(rect.height),
      },
      ...(bg !== "transparent" && { background: bg }),
      ...(!bg || bg === "transparent" ? (bgImg ? { background: bgImg.slice(0, 120) } : {}) : {}),
      ...(layoutParts.length > 0 && { layout: layoutParts.join(", ") }),
    });
  }

  return sections
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
    .slice(0, MAX_SECTIONS);
}

function styleSnapshot(el: Element, props: string[]): Record<string, string> {
  const cs = getComputedStyle(el);
  const out: Record<string, string> = {};
  for (const prop of props) {
    const raw = cs.getPropertyValue(prop);
    if (!raw || raw === "none" || raw === "normal" || raw === "0px" || raw === "auto") continue;
    if (prop === "background-color" && normalise(raw) === "transparent") continue;
    if (prop.startsWith("border") && (raw.includes(" 0px ") || raw.startsWith("0px ") || raw.includes("none"))) continue;
    out[prop] = normalise(raw);
  }
  return out;
}

function extractComponents(): ComponentRecipe[] {
  const recipes: ComponentRecipe[] = [];

  const collect = (
    kind: ComponentRecipe["kind"],
    elements: Element[],
    props: string[],
    limit: number,
  ) => {
    const groups = new Map<string, { count: number; sample?: string; style: Record<string, string> }>();
    for (const el of elements) {
      if (!isVisible(el)) continue;
      const style = styleSnapshot(el, props);
      if (Object.keys(style).length === 0) continue;
      const sig = JSON.stringify(style);
      const existing = groups.get(sig);
      if (existing) {
        existing.count++;
      } else {
        // Never read form input values; only read placeholder or visible non-form text.
        const tag = el.localName;
        const sample =
          tag === "input" || tag === "textarea"
            ? trimText(el.getAttribute("placeholder") || el.getAttribute("aria-label"), 36)
            : tag === "select"
              ? trimText(el.getAttribute("aria-label"), 36)
              : trimText(el.textContent, 36);
        groups.set(sig, { count: 1, ...(sample && { sample }), style });
      }
    }
    const sorted = [...groups.values()].sort((a, b) => b.count - a.count).slice(0, limit);
    for (const item of sorted) recipes.push({ kind, ...item });
  };

  const buttonProps = ["background-color", "color", "font-family", "font-size", "font-weight", "padding", "border", "border-radius", "box-shadow"];
  const inputProps = ["background-color", "color", "font-size", "padding", "border", "border-radius", "box-shadow", "height"];
  const linkProps = ["color", "font-size", "font-weight", "text-decoration", "background-color", "padding", "border-radius"];
  const cardProps = ["background-color", "border", "border-radius", "box-shadow", "padding"];
  const navProps = ["background-color", "border-bottom", "padding", "gap", "height", "backdrop-filter"];

  const buttons = [...document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]')];
  // Also include styled CTA links that look like buttons (non-transparent bg or border + padding).
  for (const a of document.querySelectorAll("a[href]")) {
    if (!isVisible(a)) continue;
    const cs = getComputedStyle(a);
    const hasBg = normalise(cs.backgroundColor) !== "transparent";
    const hasBorder = cs.borderTopStyle !== "none" && cs.borderTopWidth !== "0px";
    if ((hasBg || hasBorder) && Number.parseFloat(cs.paddingLeft) >= 8) buttons.push(a);
  }
  collect("button", buttons, buttonProps, 5);

  const inputs = [...document.querySelectorAll('input:not([type="hidden"]):not([type="password"]):not([type="submit"]):not([type="button"]), textarea, select')];
  collect("input", inputs, inputProps, 3);

  const links = [...document.querySelectorAll("a[href]")].filter((a) => !buttons.includes(a));
  collect("link", links, linkProps, 3);

  // Cards/surfaces: elements with a visible background/border/shadow and reasonable dimensions.
  const cards: Element[] = [];
  for (const el of document.querySelectorAll("article, section > div, li, [class*='card' i]")) {
    if (!isVisible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 120 || r.height < 60 || r.width > window.innerWidth * 0.95) continue;
    const cs = getComputedStyle(el);
    const hasBorder = cs.borderTopStyle !== "none" && cs.borderTopWidth !== "0px";
    const hasShadow = cs.boxShadow !== "none";
    const hasRadius = cs.borderRadius !== "0px";
    const hasBg = normalise(cs.backgroundColor) !== "transparent";
    if ((hasBorder || hasShadow) && (hasRadius || hasBg)) cards.push(el);
  }
  collect("card", cards, cardProps, 4);

  const navs = [...document.querySelectorAll("header, nav")];
  collect("nav", navs, navProps, 2);

  return recipes;
}

function extractMotion(nodes: AnalysisNode[], keyframes: string[]): SiteDesign["motion"] {
  const transitions = new Map<string, number>();
  const animations = new Map<string, number>();
  for (const node of nodes) {
    const t = node.style?.["transition"];
    if (t && t !== "none" && !t.startsWith("all 0s")) transitions.set(t, (transitions.get(t) ?? 0) + 1);
    const a = node.style?.["animation"];
    if (a && a !== "none" && !a.startsWith("none ")) animations.set(a, (animations.get(a) ?? 0) + 1);
  }
  const sortEntries = (m: Map<string, number>) =>
    [...m].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count).slice(0, 12);
  return {
    keyframes,
    transitions: sortEntries(transitions),
    animations: sortEntries(animations),
  };
}

function extractNavigation(): NavigationLink[] {
  const seen = new Set<string>();
  const out: NavigationLink[] = [];
  const origin = location.origin;

  const zones: { zone: NavigationLink["zone"]; selector: string }[] = [
    { zone: "header", selector: "header a[href]" },
    { zone: "nav", selector: "nav a[href]" },
    { zone: "footer", selector: "footer a[href]" },
  ];

  for (const { zone, selector } of zones) {
    for (const el of document.querySelectorAll<HTMLAnchorElement>(selector)) {
      if (out.length >= MAX_NAV_LINKS) return out;
      if (!isVisible(el)) continue;
      const rawHref = el.getAttribute("href")?.trim();
      if (!rawHref || rawHref.startsWith("javascript:") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:")) continue;
      let path: string;
      try {
        const parsed = new URL(el.href, location.href);
        if (origin !== "null" && parsed.origin !== origin) continue;
        path = parsed.pathname + parsed.search + parsed.hash;
      } catch {
        continue;
      }
      const label = trimText(el.textContent || el.getAttribute("aria-label"), 48);
      if (!label) continue;
      const key = `${zone}|${path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ label, href: path, zone });
    }
  }
  return out;
}

/** Extracts the site-wide design system: CSS variables, themes, breakpoints, typography, sections, components, motion and navigation. */
export function extractSiteDesign(nodes: AnalysisNode[]): SiteDesign {
  const sheets = extractStylesheets();
  return {
    cssVariables: sheets.cssVariables,
    themes: sheets.themes,
    breakpoints: sheets.breakpoints,
    typography: extractTypography(),
    sections: extractSections(),
    components: extractComponents(),
    motion: extractMotion(nodes, sheets.keyframes),
    navigation: extractNavigation(),
  };
}
