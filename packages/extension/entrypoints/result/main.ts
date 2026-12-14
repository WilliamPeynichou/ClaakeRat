import { createBundle, zipBundle } from "@claake-rat/fiche";
import { LAST_KEY, type LastResult } from "../../lib/messages.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

async function main() {
  const last = (await browser.storage.session.get(LAST_KEY))[LAST_KEY] as LastResult | undefined;
  if (!last || "error" in last) {
    $("title").textContent = "Analyse impossible";
    $("status").textContent = last?.error ?? "Aucune fiche. Lancez une analyse depuis l'icône Claake Rat.";
    $("status").className = "error";
    return;
  }
  const png = Uint8Array.from(atob(last.png), (c) => c.charCodeAt(0));
  const bundle = createBundle(last.fiche, { "images/capture.png": png });
  const { fiche } = last;
  $("title").textContent = fiche.title;
  $("meta").textContent = `${fiche.kind === "component" ? "Composant" : "Page"} · ${fiche.analysis.meta.nodeCount} éléments · ${Object.keys(bundle).length} fichiers · ${fiche.source.url}`;
  $("resume").textContent = text(bundle["resume.md"]);
  $<HTMLImageElement>("capture").src = URL.createObjectURL(new Blob([png], { type: "image/png" }));
  $("figure").hidden = false;
  $("actions").hidden = false;

  const copy = async (path: string, label: string) => {
    await navigator.clipboard.writeText(text(bundle[path]));
    $("status").textContent = `${label} copié.`;
  };
  $("copy-resume").onclick = () => void copy("resume.md", "Résumé");
  $("copy-fiche").onclick = () => void copy("fiche.md", "Fiche complète");
  $("zip").onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([zipBundle(bundle) as Uint8Array<ArrayBuffer>], { type: "application/zip" }));
    link.download = `claake-rat-${fiche.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "fiche"}.zip`;
    link.click();
  };
}

void main();
