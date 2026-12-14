const RGB = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/g;
const SRGB = /color\(\s*srgb\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/g;
const LONG_DECIMALS = /(\d)\.(\d{3})\d+/g;

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0").toUpperCase();

function alphaOf(raw: string | undefined): number {
  if (raw === undefined) return 1;
  return raw.endsWith("%") ? parseFloat(raw) / 100 : parseFloat(raw);
}

function format(r: number, g: number, b: number, a: number): string {
  if (a <= 0) return "transparent";
  if (a >= 1) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  const alpha = String(Math.round(a * 1000) / 1000);
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

/** Rewrites every rgb()/rgba()/color(srgb ...) in a CSS value as #RRGGBB or rgba(), and trims long decimals. */
export function normalise(value: string): string {
  return value
    .replace(RGB, (_, r, g, b, a) => format(+r, +g, +b, alphaOf(a)))
    .replace(SRGB, (_, r, g, b, a) => format(+r * 255, +g * 255, +b * 255, alphaOf(a)))
    .replace(LONG_DECIMALS, "$1.$2");
}

const NORMALISED_COLOR = /#[0-9A-F]{6}\b|rgba\([^)]*\)/g;

/** Colours of an already normalised CSS value (gradients, shadows, borders). */
export function colorsIn(value: string): string[] {
  return value.match(NORMALISED_COLOR) ?? [];
}
