import { storeDelete, storeGet, storeSet } from './storage';

/**
 * A tiny key/value draft store so a half-finished wizard survives leaving the
 * screen — and now, closing the app.
 *
 * It sits on util/storage, which is SecureStore on a phone and `localStorage`
 * in the browser. That distinction matters more here than it looks: this used
 * to call SecureStore directly, and SecureStore has no web implementation — so
 * in the shipped PWA every `saveDraft` threw, was swallowed by the `catch`, and
 * saved nothing. Every "your draft is kept" promise the product makes was true
 * on a phone and quietly false in the app residents actually use. See
 * util/storage.ts for the whole story.
 *
 * Every call still degrades gracefully to a no-op rather than throwing: a draft
 * that cannot be saved must never be the thing that stops a resident finishing
 * the form in front of them.
 *
 * ---- WHY EVERY KEY CARRIES A RESIDENT ID ----------------------------------
 *
 * A draft is the most personal thing this app holds before anything is lodged:
 * a photograph of the outside of somebody's house, their address, and what they
 * are reporting about it. It is written to the DEVICE, and a device is shared —
 * the household tablet, the counter terminal in the library, a phone handed to
 * a neighbour. A draft keyed only by what it is (`draft_venue_17`) is read back
 * by whoever signs in next, which is this product's resident-privacy rule
 * broken on the client rather than on the server.
 *
 * So the resident's own customer id is part of every key, and there is no
 * unscoped bucket to fall back to: with no resident signed in, saving and
 * loading are both no-ops. That is deliberate — a draft with nowhere safe to go
 * is not written at all, rather than written somewhere the wrong person will
 * read it. `clearAllDrafts()` on sign-out is the second half of the same rule,
 * and the two are belt and braces rather than one mechanism: scoping means the
 * next person cannot READ them, clearing means they are not there to be read.
 *
 * ---- WHY THERE IS AN INDEX ------------------------------------------------
 *
 * "Delete everything this resident has drafted" needs a list, because the two
 * backends do not agree that keys can be enumerated: `localStorage` can be
 * walked, SecureStore cannot. Keeping our own small list of keys is the one
 * mechanism that works on both, so sign-out clears drafts on a phone exactly as
 * it does in the browser. A key missing from the index is a key left behind, so
 * the index is written BEFORE the value it names.
 *
 * Drafts saved by an earlier build carried no resident id (`draft_venue_17`).
 * They are not read any more and they are not migrated: the app cannot know
 * whose they were, which is the whole reason this change exists.
 */

/** Whose drafts these are. Set by AuthContext; null when nobody is signed in. */
let owner: string | null = null;

/**
 * Remember (or forget) which resident the drafts on this device belong to.
 *
 * Called by AuthContext whenever the signed-in account changes, including the
 * restore-a-saved-session path at launch, so no wizard has to know this exists.
 */
export function setDraftOwner(id: string | null | undefined): void {
  const v = String(id ?? '').trim();
  owner = v || null;
}

/** The scope drafts are being written under, or null. */
export function draftOwner(): string | null {
  return owner;
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');

/** The storage key for one draft, or null when there is nobody to key it to. */
function keyFor(name: string): string | null {
  return owner ? `draft_${safe(owner)}_${safe(name)}` : null;
}

/** Where this resident's list of draft keys lives. */
function indexKey(): string | null {
  return owner ? `draft_index_${safe(owner)}` : null;
}

async function readIndex(): Promise<string[]> {
  const ik = indexKey();
  if (!ik) return [];
  try {
    const raw = await storeGet(ik);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((k) => typeof k === 'string') : [];
  } catch { return []; }
}

async function rememberKey(key: string): Promise<void> {
  const ik = indexKey();
  if (!ik) return;
  try {
    const list = await readIndex();
    if (list.includes(key)) return;
    list.push(key);
    await storeSet(ik, JSON.stringify(list));
  } catch { /* the draft still saves; only the tidy-up list is short */ }
}

export async function saveDraft(name: string, value: any): Promise<void> {
  const key = keyFor(name);
  // No resident, no draft. See the note above: there is no shared bucket.
  if (!key) return;
  try {
    // The index first, so a key can never exist without something knowing to
    // delete it at sign-out.
    await rememberKey(key);
    await storeSet(key, JSON.stringify(value));
  } catch { /* ignore */ }
}

export async function loadDraft<T = any>(name: string): Promise<T | null> {
  const key = keyFor(name);
  if (!key) return null;
  try { const s = await storeGet(key); return s ? (JSON.parse(s) as T) : null; }
  catch { return null; }
}

export async function clearDraft(name: string): Promise<void> {
  const key = keyFor(name);
  if (!key) return;
  try { await storeDelete(key); } catch { /* ignore */ }
  try {
    const ik = indexKey();
    const list = (await readIndex()).filter((k) => k !== key);
    if (ik) await storeSet(ik, JSON.stringify(list));
  } catch { /* a stale index entry only costs one extra delete at sign-out */ }
}

/**
 * Forget every draft this resident has on this device.
 *
 * Called on sign-out, while the owner is still set — clearing the owner first
 * would leave the drafts with no name to delete them by. Best effort, like
 * everything else here: a failure must never be the thing that stops somebody
 * signing out.
 */
export async function clearAllDrafts(): Promise<void> {
  const ik = indexKey();
  if (!ik) return;
  try {
    for (const key of await readIndex()) {
      try { await storeDelete(key); } catch { /* keep going */ }
    }
  } catch { /* nothing readable to clear */ }
  try { await storeDelete(ik); } catch { /* ignore */ }
}
