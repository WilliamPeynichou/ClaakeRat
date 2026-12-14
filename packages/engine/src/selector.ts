const tokens = (el: Element) =>
  [...el.classList].filter((c) => c.length < 40 && !/\d{3,}/.test(c)).slice(0, 2).map((c) => `.${CSS.escape(c)}`).join("");

/** A short CSS selector that matches only `el`. */
export function selectorFor(el: Element): string {
  if (el === document.body) return "body";
  const parts: string[] = [];
  for (let cur: Element | null = el; cur && cur !== document.documentElement; cur = cur.parentElement) {
    if (cur.id) {
      parts.unshift(`#${CSS.escape(cur.id)}`);
      break;
    }
    let part = cur.localName + tokens(cur);
    const siblings = cur.parentElement ? [...cur.parentElement.children].filter((s) => s.matches(part)) : [];
    if (siblings.length > 1) part += `:nth-child(${[...cur.parentElement!.children].indexOf(cur) + 1})`;
    parts.unshift(part);
    if (document.querySelectorAll(parts.join(" > ")).length === 1) break;
  }
  return parts.join(" > ");
}
