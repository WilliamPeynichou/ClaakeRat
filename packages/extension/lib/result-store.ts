import { LAST_KEY, type LastResult } from "./messages.ts";

const DB_NAME = "claake-rat";
const STORE_NAME = "results";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB unavailable"));
  });
}

async function idbPut(key: string, value: LastResult): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write aborted"));
    });
  } finally {
    db.close();
  }
}

async function idbGet(key: string): Promise<LastResult | undefined> {
  const db = await openDb();
  try {
    return await new Promise<LastResult | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result as LastResult | undefined);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB read failed"));
    });
  } finally {
    db.close();
  }
}

/** Saves the last analysis result in IndexedDB (avoids storage.session 10 MB quota), clearing any stale session entry. */
export async function saveLastResult(result: LastResult): Promise<void> {
  try {
    await idbPut(LAST_KEY, result);
    await browser.storage.session.remove(LAST_KEY).catch(() => undefined);
    return;
  } catch {
    // Fallback to storage.session if IndexedDB is disabled (e.g. restricted private window).
  }
  await browser.storage.session.set({ [LAST_KEY]: result });
}

/** Loads the last analysis result, checking storage.session first (test/fallback) then IndexedDB. */
export async function loadLastResult(): Promise<LastResult | undefined> {
  try {
    const sessionVal = (await browser.storage.session.get(LAST_KEY))[LAST_KEY] as LastResult | undefined;
    if (sessionVal) return sessionVal;
  } catch {
    // Ignore storage.session errors and try IndexedDB.
  }
  try {
    return await idbGet(LAST_KEY);
  } catch {
    return undefined;
  }
}
