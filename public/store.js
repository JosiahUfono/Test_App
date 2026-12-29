// Server calls and on-device storage.

export async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error('You appear to be offline. Connect to the internet and try again.'), { offline: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Please try again.'), { status: res.status });
  return data;
}

// Small values. Falls back to memory where the browser blocks storage.
const memory = new Map();
export const kv = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v === null ? (memory.get(key) ?? fallback) : JSON.parse(v); }
    catch { return memory.get(key) ?? fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); memory.delete(key); } catch { memory.set(key, value); }
  },
  remove(key) { memory.delete(key); try { localStorage.removeItem(key); } catch { /* memory only */ } },
};

/** Freshest copy when online, last saved copy when not. */
export async function cached(path) {
  try {
    const data = await api(path);
    kv.set(`api:${path}`, data);
    return data;
  } catch (e) {
    const saved = kv.get(`api:${path}`);
    if (saved && (e.offline || e.status >= 500)) return saved;
    throw e;
  }
}

// Question papers, one record per subject/set.
let dbPromise;
function db() {
  return dbPromise ??= new Promise((resolve, reject) => {
    const open = indexedDB.open('utme', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('papers');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}
async function run(mode, action) {
  const store = (await db()).transaction('papers', mode).objectStore('papers');
  return new Promise((resolve, reject) => {
    const req = action(store);
    store.transaction.oncomplete = () => resolve(req.result);
    store.transaction.onabort = store.transaction.onerror = () => reject(store.transaction.error ?? req.error);
  });
}
export const papers = {
  get: key => run('readonly', s => s.get(key)).catch(() => undefined),
  keys: () => run('readonly', s => s.getAllKeys()).catch(() => []),
  put: (key, value) => run('readwrite', s => s.put(value, key)),
  remove: key => run('readwrite', s => s.delete(key)).catch(() => {}),
};

/** Free bytes on the device, or null when the browser will not say. */
export async function freeSpace() {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    return quota - usage;
  } catch { return null; }
}
