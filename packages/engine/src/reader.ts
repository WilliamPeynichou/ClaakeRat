/** Properties whose declared value is more useful than the resolved one (`auto`, `50%`, `repeat(3, 1fr)`). */
const DECLARED = new Set([
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "top", "right", "bottom", "left",
  "transform", "translate", "rotate", "scale", "transform-origin",
  "grid-template-columns", "grid-template-rows",
]);

export class Reader {
  private cs: CSSStyleDeclaration;
  private map: StylePropertyMapReadOnly | null;

  constructor(readonly el: Element) {
    this.cs = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
    this.map = typeof el.computedStyleMap === "function" ? el.computedStyleMap() : null;
  }

  get(prop: string): string {
    if (this.map && DECLARED.has(prop)) {
      const value = this.map.get(prop);
      if (value !== undefined) return value.toString();
    }
    return this.cs.getPropertyValue(prop);
  }
}
