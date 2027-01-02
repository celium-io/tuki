import { webUrl } from "../platform/browser.ts";

export interface Entry {
  url: string;
  time: number;
  id: string;
}

export interface History {
  visits: Entry[];
  closed: Entry[];
}

const lifetime = 30 * 24 * 60 * 60 * 1000;

export function recent(value: unknown, now: number): History {
  function list(items: unknown, limit: number) {
    if (!Array.isArray(items)) return [];
    const result: Entry[] = [];
    for (const item of items) {
      if (
        item &&
        typeof item.url === "string" &&
        item.url.length <= 2048 &&
        !/[?#]/.test(item.url) &&
        webUrl(item.url) === item.url &&
        typeof item.id === "string" &&
        Number.isSafeInteger(item.time) &&
        item.time > now - lifetime &&
        item.time <= now
      ) {
        result.push({ url: item.url, time: item.time, id: item.id });
        if (result.length === limit) break;
      }
    }
    return result;
  }
  const data = value as Partial<History> | undefined;
  return { visits: list(data?.visits, 500), closed: list(data?.closed, 20) };
}

export function record(data: History, entry: Entry, closed: boolean) {
  if (!recent({ visits: [entry] }, entry.time).visits.length) return;
  if (closed) data.closed = [entry, ...data.closed].slice(0, 20);
  else data.visits = [entry, ...data.visits.filter((item) => item.url !== entry.url)].slice(0, 500);
}

const name = "tuki.browserHistory";
let database: Promise<IDBDatabase> | undefined;
function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pages");
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      db.onclose = () => {
        database = undefined;
      };
      resolve(db);
    };
    request.onerror = () => {
      database = undefined;
      reject(request.error);
    };
  });
  return database;
}

export async function historyFor(
  key: string,
  change?: (history: History) => void,
): Promise<History> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pages", "readwrite");
    const store = tx.objectStore("pages");
    const request = store.get(key);
    let data: History;
    request.onsuccess = () => {
      const now = Date.now();
      data = recent(request.result, now);
      change?.(data);
      if (
        change ||
        data.visits.length !== request.result?.visits?.length ||
        data.closed.length !== request.result?.closed?.length
      ) {
        if (data.visits.length || data.closed.length) store.put(data, key);
        else store.delete(key);
      }
    };
    tx.oncomplete = () => resolve(data);
    tx.onabort = () => reject(tx.error);
  });
}
