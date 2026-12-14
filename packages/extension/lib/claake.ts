export const DEFAULT_SERVER_URL = "http://localhost:8787";
export const CONFIG_KEY = "claakeRatConfig";

export interface ClaakeConfig {
  serverUrl?: string;
  apiKey?: string;
}

export interface SendToClaakeResult {
  ficheId: string;
  serverUrl: string;
  pairCode?: string;
  expiresAt?: string;
  claakeUrl: string;
  paired: boolean;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_SERVER_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Adresse du serveur invalide. Utilisez une URL http:// ou https://.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Adresse du serveur invalide. Utilisez une URL http:// ou https://.");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function buildClaakeUrl(params: { ficheId: string; serverUrl: string; pairCode?: string }): string {
  const query = new URLSearchParams({ fiche: params.ficheId, server: params.serverUrl });
  if (params.pairCode) query.set("pair", params.pairCode);
  return `claake://rat/open?${query.toString()}`;
}

export async function readConfig(): Promise<ClaakeConfig> {
  const stored = (await browser.storage.local.get(CONFIG_KEY))[CONFIG_KEY] as ClaakeConfig | undefined;
  return stored ?? {};
}

export async function saveServerUrl(raw: string): Promise<string> {
  const serverUrl = normalizeServerUrl(raw);
  const current = await readConfig();
  const changed = (current.serverUrl ?? DEFAULT_SERVER_URL) !== serverUrl;
  const next: ClaakeConfig = changed ? { serverUrl } : { ...current, serverUrl };
  await browser.storage.local.set({ [CONFIG_KEY]: next });
  return serverUrl;
}

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) return body.error;
  } catch {
    // Ignore non-JSON error responses.
  }
  return `${fallback} (HTTP ${res.status})`;
}

async function request(url: string, init: RequestInit, serverUrl: string): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new Error(`Impossible de joindre le serveur Claake Rat (${serverUrl}). Vérifiez qu'il est démarré.`);
  }
}

async function createLibraryKey(serverUrl: string): Promise<string> {
  const res = await request(`${serverUrl}/v1/keys`, { method: "POST" }, serverUrl);
  if (!res.ok) throw new Error(await readError(res, "Impossible de créer la clé locale"));
  const data = (await res.json()) as { key?: string };
  if (!data.key) throw new Error("Réponse serveur invalide lors de la création de clé.");
  return data.key;
}

async function uploadPrivateFiche(serverUrl: string, apiKey: string, zip: Uint8Array): Promise<Response> {
  return request(
    `${serverUrl}/v1/private/fiches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/zip",
      },
      body: zip as Uint8Array<ArrayBuffer>,
    },
    serverUrl,
  );
}

async function createPairingCode(serverUrl: string, apiKey: string): Promise<{ code: string; expiresAt?: string }> {
  const res = await request(
    `${serverUrl}/v1/pairings`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
    },
    serverUrl,
  );
  if (!res.ok) throw new Error(await readError(res, "Impossible de créer le code d'association"));
  const data = (await res.json()) as { code?: string; expires_at?: string };
  if (!data.code) throw new Error("Réponse serveur invalide lors de l'association.");
  return { code: data.code, expiresAt: data.expires_at };
}

/**
 * Uploads the zipped fiche privately, creates a single-use pairing code if Claake Code is not yet
 * paired with this library, and returns the `claake://` deep link without ever exposing the personal key.
 */
export async function sendToClaake(
  zip: Uint8Array,
  options: { forcePair?: boolean } = {},
): Promise<SendToClaakeResult> {
  const config = await readConfig();
  const serverUrl = normalizeServerUrl(config.serverUrl ?? DEFAULT_SERVER_URL);
  let apiKey = config.apiKey;

  if (!apiKey) {
    apiKey = await createLibraryKey(serverUrl);
    await browser.storage.local.set({ [CONFIG_KEY]: { serverUrl, apiKey } });
  }

  let upload = await uploadPrivateFiche(serverUrl, apiKey, zip);
  if (upload.status === 401) {
    // Key no longer recognized by this server: mint a fresh library key and re-pair cleanly.
    apiKey = await createLibraryKey(serverUrl);
    await browser.storage.local.set({ [CONFIG_KEY]: { serverUrl, apiKey } });
    upload = await uploadPrivateFiche(serverUrl, apiKey, zip);
  }
  if (!upload.ok) throw new Error(await readError(upload, "Impossible d'envoyer la fiche privée"));
  const uploaded = (await upload.json()) as { id?: string };
  if (!uploaded.id) throw new Error("Réponse serveur invalide : identifiant de fiche manquant.");

  let paired = false;
  if (!options.forcePair) {
    const statusRes = await request(
      `${serverUrl}/v1/pairings/status`,
      { headers: { Authorization: `Bearer ${apiKey}` } },
      serverUrl,
    );
    if (statusRes.ok) {
      const statusData = (await statusRes.json()) as { paired?: boolean };
      paired = statusData.paired === true;
    }
  }

  let pairCode: string | undefined;
  let expiresAt: string | undefined;
  if (!paired) {
    const pairing = await createPairingCode(serverUrl, apiKey);
    pairCode = pairing.code;
    expiresAt = pairing.expiresAt;
  }

  return {
    ficheId: uploaded.id,
    serverUrl,
    pairCode,
    expiresAt,
    claakeUrl: buildClaakeUrl({ ficheId: uploaded.id, serverUrl, pairCode }),
    paired: !pairCode,
  };
}

/** Issues a fresh single-use pairing code for an already-uploaded fiche (e.g. second machine or expired code). */
export async function requestNewPairing(ficheId: string): Promise<{ pairCode: string; claakeUrl: string }> {
  const config = await readConfig();
  const serverUrl = normalizeServerUrl(config.serverUrl ?? DEFAULT_SERVER_URL);
  if (!config.apiKey) throw new Error("Envoyez d'abord une fiche pour initialiser la liaison.");
  const { code } = await createPairingCode(serverUrl, config.apiKey);
  return {
    pairCode: code,
    claakeUrl: buildClaakeUrl({ ficheId, serverUrl, pairCode: code }),
  };
}
