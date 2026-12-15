/** Inherited values on the sentinel wrapper: a clean element that keeps them inherits the property, one that changes them has a UA rule for it. */
const SENTINEL = "color:rgb(1,2,3);font-family:Sentinel;font-size:23px;font-weight:300;font-style:italic;line-height:31px;letter-spacing:3px;text-align:right;text-transform:uppercase;text-indent:7px;white-space:pre-line;text-wrap-style:balance;text-shadow:1px 1px 1px red;font-feature-settings:'ss01';font-variant-numeric:tabular-nums;cursor:help;list-style-type:square";

/** Reads computed styles of clean elements (no author CSS) from a hidden iframe. */
export class Defaults {
  private frame: HTMLIFrameElement;
  private doc: Document;
  private cache = new Map<string, Element>();
  readonly sentinelRoot: HTMLElement;

  constructor() {
    this.frame = document.createElement("iframe");
    this.frame.setAttribute("aria-hidden", "true");
    this.frame.tabIndex = -1;
    this.frame.style.cssText = "position:fixed;left:-9999px;top:0;width:800px;height:600px;border:0;visibility:hidden;pointer-events:none";
    document.documentElement.append(this.frame);
    const doc = this.frame.contentDocument;
    if (!doc) throw new Error("claake-rat: cannot create the defaults iframe");
    try {
      doc.open();
      doc.write("<!doctype html><html><body></body></html>");
      doc.close();
    } catch {
      // Firefox content scripts run with an expanded principal and cannot call document.open()
      // on the iframe's contentDocument (throws SecurityError: "The operation is insecure.").
      // The initial about:blank document is already usable via DOM APIs.
      if (!doc.body) {
        const root = doc.documentElement ?? doc.appendChild(doc.createElement("html"));
        root.appendChild(doc.createElement("body"));
      }
    }
    this.doc = doc;
    this.sentinelRoot = doc.createElement("div");
    this.sentinelRoot.style.cssText = SENTINEL;
    doc.body.append(this.sentinelRoot);
  }

  /** A clean element of the same tag. Inputs and links depend on `type` and `href`. */
  forElement(el: Element, inSentinel = false): Element {
    const href = el.localName === "a" && el.hasAttribute("href");
    const type = el.localName === "input" ? (el as HTMLInputElement).type : "";
    const key = `${inSentinel}|${el.namespaceURI}|${el.localName}|${type}|${href}`;
    let clean = this.cache.get(key);
    if (!clean) {
      clean = this.doc.createElementNS(el.namespaceURI, el.localName);
      if (href) clean.setAttribute("href", "#");
      if (type) clean.setAttribute("type", type);
      (inSentinel ? this.sentinelRoot : this.doc.body).append(clean);
      this.cache.set(key, clean);
    }
    return clean;
  }

  dispose(): void {
    this.frame.remove();
  }
}
