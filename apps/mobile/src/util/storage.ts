import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

/**
 * The app's small key/value store — the signed-in session token and the wizard
 * drafts.
 *
 * WHY THIS EXISTS. `expo-secure-store` has no web implementation: its web build
 * is literally `export default {}`, so `SecureStore.setItemAsync` is not a
 * function there and every call throws. Both callers used to swallow that in a
 * `catch {}` and carry on, which looked harmless and was not — because the
 * shipped resident app IS the web build (Start-Resident-App.bat serves the
 * prebuilt PWA). The result:
 *
 *   - the session was never persisted, so every reload was a fresh sign-in; and
 *   - `saveDraft` saved nothing at all, so the draft-preservation guarantee the
 *     product makes about half-finished wizards was a no-op in the PWA.
 *
 * So: use SecureStore wherever it genuinely exists (iOS Keychain, Android
 * Keystore — untouched, and still the right place for a token), and fall back
 * to `localStorage` only where it does not.
 *
 * SECURITY NOTE, deliberately written down. A token in `localStorage` is
 * readable by any script that manages to run on the page — it is XSS-exposed in
 * a way the Keychain is not. That is a real cost and it is accepted knowingly:
 * the browser gives a PWA nothing better, and the alternative here is not
 * "something safer", it is NO persisted session at all — a resident signed out
 * on every page refresh, which pushes people towards shorter, reused passwords
 * and does not make anybody safer. The mitigations that matter are elsewhere:
 * the token is short-lived, the server re-checks every request against the
 * signed-in resident's own `customer_id`, and a 401 clears the stored session
 * (see api/client.ts).
 *
 * No new dependency: `localStorage` is a browser built-in, and the whole module
 * degrades to a silent no-op if neither backend is usable (a private window
 * with site data blocked, say) — which is exactly the behaviour there was
 * before, just no longer the behaviour everywhere.
 */

/* =============================================================================
 * THE PROBE WAS WRONG, AND IT UNDID THE WHOLE FIX ABOVE.
 *
 * It asked whether `SecureStore.setItemAsync` is a function. It always is. That
 * function is defined in expo-secure-store's own JavaScript, which is the SAME
 * FILE on every platform; what differs is the native module underneath it, and
 * on web that module is literally `export default {}`. So on the web build the
 * probe said yes, the call went to SecureStore, and `setValueWithKeyAsync` was
 * not a function — which threw, which the `catch` below swallowed.
 *
 * MEASURED IN THE EXPORTED PWA, through a browser: after a successful sign-in,
 * localStorage held one key, the install-prompt counter, and no session token.
 * So the two defects this module's header says it fixed were both still live in
 * the shipped resident app:
 *
 *   - every page reload signed the resident out, and
 *   - `saveDraft` saved nothing, so the draft-preservation guarantee the
 *     product makes about half-finished wizards was a no-op in the PWA.
 *
 * It was found while checking something else entirely: a resident has to keep
 * their session across a reload for a council's menu change to reach them
 * without a reinstall, so the harness reloaded the page and met the sign-in
 * screen.
 *
 * TWO CHANGES, because one of them would have been enough last time too.
 *
 * 1. ASK THE PLATFORM, which is the question that was always being asked. The
 *    library ships a web build that is an empty object precisely because there
 *    is no web implementation; `Platform.OS` is how that is known, and it
 *    cannot be fooled by a wrapper that exists everywhere.
 *
 * 2. AND NEVER LOSE A VALUE TO A WRONG GUESS AGAIN. Every write now falls back
 *    to the browser store if the secure path throws, rather than swallowing the
 *    failure. A wrong probe then costs the SECURITY of the keychain on that
 *    platform, which is visible and arguable, instead of costing persistence
 *    altogether, which was invisible for as long as nobody reloaded the page in
 *    the exported build.
 * ===========================================================================*/
/** True on the platforms where SecureStore has a native module behind it. */
const hasSecureStore =
  Platform.OS !== 'web' &&
  typeof (SecureStore as any)?.setItemAsync === 'function' &&
  typeof (SecureStore as any)?.getItemAsync === 'function' &&
  typeof (SecureStore as any)?.deleteItemAsync === 'function';

/**
 * The browser's own store, or null. Reading `window.localStorage` can itself
 * throw (some browsers throw on access when site data is blocked, rather than
 * returning null), so even the probe is guarded.
 */
function webStore(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Where a value is kept, for the one place that needs to say so out loud. */
export function storageBackend(): 'secure-store' | 'local-storage' | 'none' {
  if (hasSecureStore) return 'secure-store';
  return webStore() ? 'local-storage' : 'none';
}

export async function storeSet(key: string, value: string): Promise<void> {
  if (hasSecureStore) {
    try { await SecureStore.setItemAsync(key, value); return; }
    catch { /* fall through, rather than losing the value — see the note above */ }
  }
  try { webStore()?.setItem(key, value); }
  catch {
    // Nothing usable to write to at all (a private window with site data
    // blocked). The app still works for this session; it just won't remember
    // anything after a reload.
  }
}

export async function storeGet(key: string): Promise<string | null> {
  if (hasSecureStore) {
    try {
      const v = await SecureStore.getItemAsync(key);
      if (v != null) return v;
    } catch { /* fall through and look in the browser store */ }
  }
  /* Both places are read on the way back, not just the one the probe picked.
     That matters for an app that has already shipped with the wrong probe: a
     value written to localStorage by a previous build is still found rather
     than orphaned by the fix. */
  try { return webStore()?.getItem(key) ?? null; }
  catch { return null; }
}

export async function storeDelete(key: string): Promise<void> {
  if (hasSecureStore) {
    try { await SecureStore.deleteItemAsync(key); }
    catch { /* best effort */ }
  }
  /* BOTH, unconditionally. Sign-out is the one operation where leaving a copy
     behind is the serious failure: a token the app no longer knows about but
     the browser still holds would be read by the next sign-in restore on a
     shared device. */
  try { webStore()?.removeItem(key); }
  catch { /* best effort — see storeSet */ }
}
