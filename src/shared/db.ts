/**
 * Kalima's local IndexedDB database, in the extension's own origin (extension:// origin).
 * Only extension pages and the service worker can open it; YouTube pages and content scripts cannot.
 *
 * Migrations are append-only: each version adds stores/indexes and never drops user data, so updating
 * the extension keeps everything. Add a new `if (oldVersion < N)` block for every schema change.
 */
export const DB_NAME = 'kalima';
export const DB_VERSION = 3;

export const STORES = {
  /** Cached translations. key: `${source}>${target}:${normalized text}` → CachedTranslation */
  translations: 'translations',
  /** Credentials. key: 'googleApiKey' → string */
  secrets: 'secrets',
  /** Characters sent to Google per month. key: 'YYYY-MM' → number */
  usage: 'usage',
  /** v2 — Saved vocabulary. keyPath 'id' (normalized word) → VocabWord */
  words: 'words',
  /** v2 — Cached English dictionary entries. key: normalized word → DictionaryCacheEntry */
  definitions: 'definitions',
  /** v3 — Review history. keyPath 'id' (auto) → ReviewRecord; indexes 'at', 'wordId' */
  reviews: 'reviews',
} as const;

export interface CachedTranslation { text: string; at: number }

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      const oldVersion = e.oldVersion;
      if (oldVersion < 1) {
        db.createObjectStore(STORES.translations);
        db.createObjectStore(STORES.secrets);
        db.createObjectStore(STORES.usage);
      }
      if (oldVersion < 2) {
        const words = db.createObjectStore(STORES.words, { keyPath: 'id' });
        words.createIndex('status', 'status');
        words.createIndex('addedAt', 'addedAt');
        db.createObjectStore(STORES.definitions);
      }
      if (oldVersion < 3) {
        const reviews = db.createObjectStore(STORES.reviews, { keyPath: 'id', autoIncrement: true });
        reviews.createIndex('at', 'at');
        reviews.createIndex('wordId', 'wordId');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another context upgraded the schema (e.g. after an extension update): close so it can proceed.
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('[Kalima] Database upgrade waiting for other Kalima pages to close.');
  });
  return dbPromise;
}

/** For tests: forget the cached connection. */
export function resetDbConnection() {
  dbPromise = null;
}

export function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

export async function dbGet<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  return promisify(db.transaction(store, 'readonly').objectStore(store).get(key)) as Promise<T | undefined>;
}

export async function dbGetMany<T>(store: string, keys: IDBValidKey[]): Promise<(T | undefined)[]> {
  if (!keys.length) return [];
  const db = await openDb();
  const os = db.transaction(store, 'readonly').objectStore(store);
  return Promise.all(keys.map((k) => promisify(os.get(k)) as Promise<T | undefined>));
}

export async function dbPut(store: string, key: IDBValidKey, value: unknown): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value, key);
  return txDone(tx);
}

export async function dbPutMany(store: string, entries: [IDBValidKey, unknown][]): Promise<void> {
  if (!entries.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const [k, v] of entries) os.put(v, k);
  return txDone(tx);
}

export async function dbDelete(store: string, key: IDBValidKey): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return txDone(tx);
}

export async function dbClear(store: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).clear();
  return txDone(tx);
}

export async function dbGetAll<T>(store: string): Promise<T[]> {
  const db = await openDb();
  return promisify(db.transaction(store, 'readonly').objectStore(store).getAll()) as Promise<T[]>;
}

/** Put for stores with an inline keyPath (e.g. words). */
export async function dbPutRecords(store: string, records: unknown[]): Promise<void> {
  if (!records.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const r of records) os.put(r);
  return txDone(tx);
}

export async function dbDeleteMany(store: string, keys: IDBValidKey[]): Promise<void> {
  if (!keys.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const k of keys) os.delete(k);
  return txDone(tx);
}

/**
 * Read-modify-write of inline-key records in ONE transaction, so concurrent writers
 * (service worker + dashboard) never overwrite each other's changes.
 */
export async function dbUpdateRecords<T>(store: string, keys: IDBValidKey[], update: (current: T | undefined, key: IDBValidKey) => T | undefined): Promise<T[]> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  const out: T[] = [];
  await Promise.all(keys.map(async (k) => {
    const cur = (await promisify(os.get(k))) as T | undefined;
    const next = update(cur, k);
    if (next !== undefined) { os.put(next); out.push(next); }
  }));
  await txDone(tx);
  return out;
}

export async function dbCount(store: string): Promise<number> {
  const db = await openDb();
  return promisify(db.transaction(store, 'readonly').objectStore(store).count());
}

/** Adds `delta` to a numeric counter atomically (single readwrite transaction). */
export async function dbIncrement(store: string, key: IDBValidKey, delta: number): Promise<number> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  const current = ((await promisify(os.get(key))) as number | undefined) ?? 0;
  const next = current + delta;
  os.put(next, key);
  await txDone(tx);
  return next;
}
