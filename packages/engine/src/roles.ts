const ARIA_ROLES: Record<string, string> = {
  button: "button", link: "link", heading: "heading", img: "image", list: "list", listitem: "listitem",
  navigation: "nav", banner: "header", contentinfo: "footer", main: "main",
  textbox: "input", searchbox: "input", combobox: "input", checkbox: "input", radio: "input", switch: "input",
  tab: "tab", tablist: "tablist", tabpanel: "tabpanel", dialog: "dialog", menu: "menu", menuitem: "menuitem",
};

const TAG_ROLES: Record<string, string> = {
  h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading",
  button: "button", a: "link", img: "image", svg: "svg", ul: "list", ol: "list", li: "listitem",
  input: "input", textarea: "input", select: "select", nav: "nav", header: "header", footer: "footer",
  main: "main", section: "section", aside: "aside", article: "article", form: "form", table: "table",
  label: "label", hr: "separator", video: "media", audio: "media", canvas: "media", iframe: "embed",
};

const BUTTON_INPUTS = new Set(["button", "submit", "reset"]);

export function roleOf(el: Element, hasText: boolean, hasChildren: boolean): string {
  const tag = el.localName;
  if (tag === "svg") return "svg";
  if (tag === "input" && BUTTON_INPUTS.has((el as HTMLInputElement).type)) return "button";
  if (tag === "a" && !el.hasAttribute("href")) return hasText && !hasChildren ? "text" : "container";
  const explicit = ARIA_ROLES[(el.getAttribute("role") ?? "").split(" ")[0] ?? ""];
  if (explicit) return explicit;
  return TAG_ROLES[tag] ?? (hasText && !hasChildren ? "text" : "container");
}
