// =============================================================================
// offline.ts — offline-first support for the LGERP web app (and the shared
// contract the native mobile app will reuse).
//
// The design (see ROADMAP.md → "Offline-first"):
//   • Reads  — successful GETs are cached in IndexedDB; when the network is down
//     the cached copy is served so the user can keep browsing.
//   • Writes — mutating calls that can't reach the server are placed in a durable
//     OUTBOX (IndexedDB) with a client-generated Idempotency-Key and replayed, in
//     order, the moment connectivity returns. The server dedupes replays by that
//     key (platform.idempotency_key), so a queued write can NEVER double-post.
//   • A small status (online / syncing / pending / failed) is published so the UI
//     can show an unobtrusive indicator and surface any write that the server
//     ultimately rejected.
//
// This module is transport-only and holds no app knowledge, so every current and
// future module gets offline behaviour for free through the api.ts choke point.
// =============================================================================

const DB_NAME = 'lgerp-offline';
const DB_VERSION = 1;

export interface OutboxItem {
  seq?: number;
  key: string;            // Idempotency-Key
  method: string;
  path: string;
  body?: string | null;   // JSON string
  ts: number;
  error?: string;
  status?: number;
  owner?: string | null;  // who was signed in when it was queued (WF-C6)
}
export interface OfflineStatus {
  online: boolean;
  syncing: boolean;
  pending: number;        // queued writes waiting to sync
  failed: number;         // writes the server rejected (need attention)
  lastSyncAt: number | null;
  lastError: string | null;
}

// ---- IndexedDB (tiny promise wrapper, no dependencies) ----------------------
let dbp: Promise<IDBDatabase> | null = null;
function idb(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    try {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('cache')) db.createObjectStore('cache', { keyPath: 'path' });
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
        if (!db.objectStoreNames.contains('failed')) db.createObjectStore('failed', { keyPath: 'seq', autoIncrement: true });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    } catch (e) { reject(e); }
  });
  return dbp;
}
function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return idb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  }));
}
function getAll<T>(store: string): Promise<T[]> {
  return idb().then((db) => new Promise<T[]>((resolve, reject) => {
    const t = db.transaction(store, 'readonly');
    const req = t.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error);
  }));
}

// ---- Read cache -------------------------------------------------------------
export async function cachePut(path: string, body: any): Promise<void> {
  try { await tx('cache', 'readwrite', (s) => s.put({ path, body, ts: Date.now() })); } catch { /* storage unavailable */ }
}
export async function cacheGet(path: string): Promise<{ body: any; ts: number } | null> {
  try { const row = await tx<any>('cache', 'readonly', (s) => s.get(path)); return row ? { body: row.body, ts: row.ts } : null; }
  catch { return null; }
}

// ---- Outbox -----------------------------------------------------------------
export async function enqueue(item: OutboxItem): Promise<void> {
  await tx('outbox', 'readwrite', (s) => s.add(item));
  await refreshCounts();
  publish();
}
async function removeFromOutbox(seq: number) { try { await tx('outbox', 'readwrite', (s) => s.delete(seq)); } catch { /* ignore */ } }
async function moveToFailed(item: OutboxItem, error: string, status?: number) {
  try {
    await tx('failed', 'readwrite', (s) => s.add({ key: item.key, method: item.method, path: item.path, body: item.body, ts: item.ts, error, status, owner: item.owner ?? null }));
    if (item.seq != null) await removeFromOutbox(item.seq);
  } catch { /* ignore */ }
}
/* WF-C6, device data protection. What a device holds belongs to the person who
   was signed in when it was saved. Signing out wipes the read cache; signing in
   as somebody else also removes the previous person's queued and set-aside
   writes, so they are never sent under the wrong name and never shown to the
   next person. */
export async function clearCache(): Promise<void> { try { await tx('cache', 'readwrite', (s) => s.clear()); } catch { /* ignore */ } }
export async function purgeNotOwnedBy(owner: string): Promise<number> {
  let n = 0;
  try {
    for (const store of ['outbox', 'failed']) {
      const rows = await getAll<any>(store);
      for (const r of rows) {
        if (r.owner !== owner) {
          if (r.seq != null) { await tx(store, 'readwrite', (s) => s.delete(r.seq)); n++; }
        }
      }
    }
  } catch { /* ignore */ }
  await refreshCounts(); publish();
  return n;
}
export function listQueue(): Promise<OutboxItem[]> { return getAll<OutboxItem>('outbox').then((r) => r.sort((a, b) => (a.seq || 0) - (b.seq || 0))); }
export function listFailed(): Promise<OutboxItem[]> { return getAll<OutboxItem>('failed'); }
export async function clearFailed(): Promise<void> { try { await tx('failed', 'readwrite', (s) => s.clear()); await refreshCounts(); publish(); } catch { /* ignore */ } }

// ---- Idempotency keys -------------------------------------------------------
export function newIdemKey(): string {
  try { if (crypto?.randomUUID) return 'idem-' + crypto.randomUUID(); } catch { /* fall through */ }
  return 'idem-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
}

// ---- Status pub/sub ---------------------------------------------------------
const status: OfflineStatus = {
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  syncing: false, pending: 0, failed: 0, lastSyncAt: null, lastError: null,
};
const listeners = new Set<(s: OfflineStatus) => void>();
function publish() { const snap = { ...status }; listeners.forEach((fn) => { try { fn(snap); } catch { /* ignore */ } }); }
export function subscribeOffline(fn: (s: OfflineStatus) => void): () => void { listeners.add(fn); fn({ ...status }); return () => listeners.delete(fn); }
export function getOfflineStatus(): OfflineStatus { return { ...status }; }
async function refreshCounts() {
  try { status.pending = (await getAll<any>('outbox')).length; status.failed = (await getAll<any>('failed')).length; } catch { /* ignore */ }
}

// ---- Sync engine ------------------------------------------------------------
// api.ts provides the replayer: how to actually send a queued request (adds the
// auth token, council + idempotency key). It resolves with the HTTP status so we
// can decide success / retry / give-up. It rejects only on a NETWORK failure.
export type Replayer = (item: OutboxItem) => Promise<{ status: number; body: any; refused?: string }>;
let replayer: Replayer | null = null;
let flushing = false;

export function initOffline(fn: Replayer) {
  replayer = fn;
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => { status.online = true; publish(); flush(); });
    window.addEventListener('offline', () => { status.online = false; publish(); });
    // periodic safety net (covers the case where the 'online' event doesn't fire
    // but connectivity has actually returned)
    setInterval(() => { if (navigator.onLine) flush(); }, 15000);
  }
  refreshCounts().then(publish);
  // attempt a flush on startup in case writes were queued in a previous session
  setTimeout(() => flush(), 800);
  // Debug/e2e handle — lets an automated test drive and inspect the sync engine.
  try { (window as any).__lgerpOffline = { flush, getOfflineStatus, listQueue, listFailed }; } catch { /* non-browser */ }
}

/** Replay the outbox in order. Safe to call repeatedly; only one runs at a time. */
export async function flush(): Promise<void> {
  if (flushing || !replayer) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  flushing = true; status.syncing = true; status.lastError = null; publish();
  try {
    let queue = await listQueue();
    for (const item of queue) {
      try {
        const { status: code, refused } = await replayer(item);
        if (refused) { await moveToFailed(item, refused, code); continue; }
        if (code < 400 || code === 409) {
          // 2xx = done; 409 = the server is still finishing an earlier copy of
          // THIS key — treat as success-in-progress and drop it (the key guards
          // against a real double-post either way).
          if (item.seq != null) await removeFromOutbox(item.seq);
        } else if (code >= 400 && code < 500) {
          // Deterministic rejection (validation / conflict) — it will never
          // succeed on retry, so set it aside for the user to see.
          await moveToFailed(item, `Rejected by the server (${code})`, code);
        } else {
          // 5xx — transient; stop and try the whole queue again later.
          status.lastError = `Server error while syncing (${code})`;
          break;
        }
      } catch {
        // Network dropped again mid-sync — stop; we'll resume on reconnect.
        status.lastError = 'Still offline — will keep trying';
        break;
      }
    }
    status.lastSyncAt = Date.now();
  } finally {
    await refreshCounts();
    flushing = false; status.syncing = false; publish();
  }
}
