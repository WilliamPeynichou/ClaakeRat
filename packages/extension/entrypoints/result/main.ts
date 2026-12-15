import { createBundle, zipBundle } from "@claake-rat/fiche/bundle";
import {
  DEFAULT_SERVER_URL,
  readConfig,
  requestNewPairing,
  saveServerUrl,
  sendToClaake,
} from "../../lib/claake.ts";
import { loadLastResult } from "../../lib/result-store.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

function setStatus(message: string, isError = false) {
  const el = $("status");
  el.textContent = message;
  el.className = isError ? "error" : "muted";
}

async function main() {
  const config = await readConfig();
  const serverInput = $<HTMLInputElement>("server-url");
  serverInput.value = config.serverUrl ?? DEFAULT_SERVER_URL;
  $("save-server").onclick = async () => {
    try {
      const saved = await saveServerUrl(serverInput.value);
      serverInput.value = saved;
      setStatus(`Serveur enregistré : ${saved}.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    }
  };

  const last = await loadLastResult();
  if (!last || "error" in last) {
    $("title").textContent = "Analyse impossible";
    setStatus(last?.error ?? "Aucune fiche. Lancez une analyse depuis l'icône Claake Rat.", true);
    return;
  }
  const imageBytes =
    "imageBytes" in last
      ? last.imageBytes instanceof Uint8Array
        ? last.imageBytes
        : new Uint8Array(last.imageBytes)
      : Uint8Array.from(atob(last.png), (c) => c.charCodeAt(0));
  const capturePath = last.fiche.capture?.path ?? "images/capture.png";
  const mimeType =
    "mimeType" in last
      ? last.mimeType
      : capturePath.endsWith(".webp")
        ? "image/webp"
        : capturePath.endsWith(".jpg")
          ? "image/jpeg"
          : "image/png";
  const bundle = createBundle(last.fiche, { [capturePath]: imageBytes });
  const { fiche } = last;
  const kindLabel = fiche.kind === "dna" ? "Design du site" : fiche.kind === "page" ? "Page entière" : "Composant";
  $("title").textContent = fiche.title;
  $("meta").textContent = `${kindLabel} · ${fiche.analysis.meta.nodeCount} éléments · ${Object.keys(bundle).length} fichiers · ${fiche.source.url}`;
  $("resume").textContent = text(bundle["resume.md"]);
  $<HTMLImageElement>("capture").src = URL.createObjectURL(new Blob([imageBytes as Uint8Array<ArrayBuffer>], { type: mimeType }));
  $("figure").hidden = false;
  $("actions").hidden = false;

  const copy = async (path: string, label: string) => {
    await navigator.clipboard.writeText(text(bundle[path]));
    setStatus(`${label} copié.`);
  };
  $("copy-resume").onclick = () => void copy("resume.md", "Résumé");
  $("copy-fiche").onclick = () => void copy("fiche.md", "Fiche complète");
  $("zip").onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([zipBundle(bundle) as Uint8Array<ArrayBuffer>], { type: "application/zip" }));
    link.download = `claake-rat-${fiche.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "fiche"}.zip`;
    link.click();
  };

  let lastFicheId: string | undefined;
  const openLink = $<HTMLAnchorElement>("open-claake");
  const sendButton = $<HTMLButtonElement>("send-claake");
  const repairButton = $<HTMLButtonElement>("re-pair");

  const showHandoff = (ficheId: string, claakeUrl: string, pairCode?: string) => {
    lastFicheId = ficheId;
    openLink.href = claakeUrl;
    $("claake-summary").textContent = pairCode
      ? `Fiche privée ${ficheId} créée sans lien public. Validez l'ouverture de Claake Code pour associer votre navigateur et ouvrir la fiche.`
      : `Fiche privée ${ficheId} créée sans lien public. Ouverture dans Claake Code…`;
    if (pairCode) {
      $("pair-code").textContent = pairCode;
      $("pair-box").hidden = false;
    } else {
      $("pair-code").textContent = "";
      $("pair-box").hidden = true;
    }
    $("claake-panel").hidden = false;
    openLink.click();
  };

  sendButton.onclick = async () => {
    sendButton.disabled = true;
    setStatus("Envoi privé vers Claake…");
    try {
      const result = await sendToClaake(zipBundle(bundle));
      showHandoff(result.ficheId, result.claakeUrl, result.pairCode);
      setStatus(
        result.pairCode
          ? "Fiche privée envoyée. Code d'association à usage unique prêt."
          : "Fiche privée envoyée à Claake Code.",
      );
    } catch (error) {
      setStatus(
        error instanceof Error
          ? error.message
          : "Impossible de joindre le serveur Claake Rat. Vérifiez qu'il est démarré.",
        true,
      );
    } finally {
      sendButton.disabled = false;
    }
  };

  repairButton.onclick = async () => {
    if (!lastFicheId) return;
    repairButton.disabled = true;
    setStatus("Création d'un nouveau code d'association…");
    try {
      const result = await requestNewPairing(lastFicheId);
      showHandoff(lastFicheId, result.claakeUrl, result.pairCode);
      setStatus("Nouveau code d'association à usage unique généré.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
    } finally {
      repairButton.disabled = false;
    }
  };
}

void main();
