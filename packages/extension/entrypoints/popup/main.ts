import type { AnalysisMode } from "../../lib/messages.ts";

async function start(mode: AnalysisMode) {
  const status = document.querySelector<HTMLElement>("#status")!;
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("Aucun onglet actif.");
    await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: (m: AnalysisMode) => { (window as Window & { __claakeRatMode?: string }).__claakeRatMode = m; },
      args: [mode],
    });
    await browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["/picker.js"] });
    window.close();
  } catch {
    status.textContent = "Cette page ne peut pas être analysée (page du navigateur ou de la boutique).";
    status.className = "error";
  }
}

document.querySelector("#component")!.addEventListener("click", () => void start("component"));
document.querySelector("#page")!.addEventListener("click", () => void start("page"));
document.querySelector("#dna")!.addEventListener("click", () => void start("dna"));
