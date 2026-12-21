// Small promise wrapper around IndexedDB. All object stores are key/value
// stores (out-of-line keys); the app keeps the working set in memory and uses
// these primitives as its durable local database.

export const STORES = ['meta', 'usuarios', 'filiados', 'atendimentos', 'conferencias', 'importacoes', 'catalogo', 'auditoria', 'snapshots'];
export const DB_NAME = 'sindicrm';
export const DB_VERSION = 1;

function promReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Falha no IndexedDB'));
  });
}

function promTx(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Falha na transação do IndexedDB'));
    tx.onabort = () => reject(tx.error || new Error('Transação do IndexedDB abortada'));
  });
}

export function openIndexedDb(name = DB_NAME, version = DB_VERSION) {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('IndexedDB indisponível neste navegador')); return; }
    const req = globalThis.indexedDB.open(name, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
    };
    req.onerror = () => reject(req.error || new Error('Não foi possível abrir o banco local'));
    req.onsuccess = () => {
      const raw = req.result;
      const api = {
        name,
        raw,
        async get(store, key) {
          const tx = raw.transaction(store, 'readonly');
          return promReq(tx.objectStore(store).get(key));
        },
        async getAll(store) {
          const tx = raw.transaction(store, 'readonly');
          return promReq(tx.objectStore(store).getAll());
        },
        async put(store, key, value) {
          const tx = raw.transaction(store, 'readwrite');
          tx.objectStore(store).put(value, key);
          await promTx(tx);
        },
        async putMany(store, entries) {
          if (!entries.length) return;
          const tx = raw.transaction(store, 'readwrite');
          const os = tx.objectStore(store);
          for (const [key, value] of entries) os.put(value, key);
          await promTx(tx);
        },
        async del(store, key) {
          const tx = raw.transaction(store, 'readwrite');
          tx.objectStore(store).delete(key);
          await promTx(tx);
        },
        async clear(store) {
          const tx = raw.transaction(store, 'readwrite');
          tx.objectStore(store).clear();
          await promTx(tx);
        },
        close() { raw.close(); }
      };
      resolve(api);
    };
  });
}

// In-memory implementation with identical async API, used by node tests.
export function createMemoryDb() {
  const data = new Map(STORES.map((s) => [s, new Map()]));
  const store = (name) => {
    if (!data.has(name)) data.set(name, new Map());
    return data.get(name);
  };
  return {
    name: 'memory',
    async get(name, key) { return store(name).get(key); },
    async getAll(name) { return [...store(name).values()].map((v) => structuredClone(v)); },
    async put(name, key, value) { store(name).set(key, structuredClone(value)); },
    async putMany(name, entries) { for (const [k, v] of entries) store(name).set(k, structuredClone(v)); },
    async del(name, key) { store(name).delete(key); },
    async clear(name) { store(name).clear(); },
    close() {}
  };
}
