import { Platform } from 'react-native';
import { portal } from '../api/portal';
import { disableNativePush, enableNativePush, nativePushStatus } from './nativePush';
import type { PushConfig, PushState } from '../api/types';

/* =============================================================================
 * Web Push, from the app's side.
 *
 * Every function here is defensive to the point of dullness, and that is the
 * point: push is an EXTRA. The resident app has to work identically for the
 * majority of residents who will never have it — on a council still running
 * plain http, on an iPhone that has not been added to the home screen, in a
 * browser with notifications blocked at the OS level. Nothing in this file may
 * ever throw into a screen or block a load.
 *
 * WHY WE NEVER ASK ON FIRST LOAD
 * -----------------------------------------------------------------------------
 * `Notification.requestPermission()` can be called exactly once in a useful
 * sense. If the resident says no — and a permission prompt that appears before
 * anybody knows what the app is gets "no" almost every time — the browser
 * records `denied` and there is NO WAY BACK from code. The prompt cannot be
 * shown again; the only repair is the resident finding site settings in their
 * browser and reversing it by hand, which essentially nobody does. Chrome and
 * Firefox go further and permanently auto-block sites that ask on load.
 *
 * So the prompt is only ever raised from an explicit tap on a switch that says
 * what it will do, on the Notification Settings screen, next to the email and
 * text-message switches. That is a moment where the resident has come looking
 * for this, which is the only moment worth spending the one prompt on.
 * ========================================================================== */

/** The browser globals, fetched defensively — on native these are all absent. */
function w(): any {
  try { return (globalThis as any)?.window || null; } catch { return null; }
}

/**
 * Can this browser do Web Push at all, and if not, exactly why?
 *
 * The order of the checks is load-bearing and matches the reasoning in
 * pwa/register.js: an INSECURE origin does not merely refuse to register a
 * service worker, it removes `navigator.serviceWorker` and `PushManager`
 * altogether. Testing for support first would tell a council their browser is
 * too old and send them off to update Chrome, when the actual answer is that the
 * page needs to be served over https.
 */
export function pushSupport(): { ok: true } | { ok: false; reason: PushState } {
  if (Platform.OS !== 'web') return { ok: false, reason: 'unsupported' };
  const win = w();
  if (!win) return { ok: false, reason: 'unsupported' };
  if (win.isSecureContext !== true) return { ok: false, reason: 'insecure' };
  if (!('serviceWorker' in win.navigator)) return { ok: false, reason: 'unsupported' };
  if (!('PushManager' in win)) return { ok: false, reason: 'unsupported' };
  if (typeof win.Notification === 'undefined') return { ok: false, reason: 'unsupported' };
  return { ok: true };
}

/**
 * The `applicationServerKey` a browser wants: the council's VAPID public key as
 * raw bytes rather than base64url.
 *
 * Chrome accepts a base64url string these days and Safari does not, so it is
 * converted here rather than relying on whichever browser a resident opens.
 */
function applicationServerKey(publicKey: string): Uint8Array {
  const padded = publicKey.replace(/-/g, '+').replace(/_/g, '/');
  const withPadding = padded + '='.repeat((4 - (padded.length % 4)) % 4);
  const win = w();
  const raw = win.atob(withPadding);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * A short, coarse name for this device, so the settings screen can say which of
 * their devices is which.
 *
 * Deliberately a SMALL FIXED VOCABULARY rather than the user-agent string. The
 * council has no use for a browser fingerprint and no business storing one; six
 * buckets are enough to tell a phone from the laptop at work, which is the only
 * question the list has to answer ("which one do I remove?").
 */
export function deviceLabel(): string {
  try {
    const ua = String(w()?.navigator?.userAgent || '');
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android phone' : 'Android tablet';
    if (/Macintosh/i.test(ua)) return 'Mac';
    if (/Windows/i.test(ua)) return 'Windows PC';
  } catch { /* fall through */ }
  return 'This device';
}

/**
 * The same six buckets, in the vocabulary the SERVER de-duplicates on.
 *
 * This is what stops one notice arriving twice on one phone. A resident may have
 * the council's app from the App Store AND this page added to the same handset's
 * home screen; the server keeps at most one push per resident per device class
 * and lets the native registration win (migration 0211). It can only do that if
 * both registrations say what kind of device they are on, and there is no other
 * signal available — an iOS app and a Safari page share no storage and no
 * identity, so nothing correlates them but this.
 *
 * Derived from the same string `deviceLabel()` already reads, so the two cannot
 * disagree, and 'other' when it cannot tell — which never suppresses anything.
 */
export function deviceClass(): string {
  const map: Record<string, string> = {
    'iPhone': 'iphone',
    'iPad': 'ipad',
    'Android phone': 'android-phone',
    'Android tablet': 'android-tablet',
    'Mac': 'mac',
    'Windows PC': 'windows',
  };
  return map[deviceLabel()] || 'other';
}

/** The browser's current permission, normalised and never throwing. */
function permission(): 'granted' | 'denied' | 'default' {
  try { return w()?.Notification?.permission || 'default'; } catch { return 'default'; }
}

/** The registration that owns /sw.js, or null. `ready` never rejects but can
 *  hang forever if no worker was ever registered, so it is raced with a bound. */
async function registration(): Promise<any | null> {
  const win = w();
  if (!win?.navigator?.serviceWorker) return null;
  try {
    return await Promise.race([
      win.navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(() => resolve(null), 5_000)),
    ]);
  } catch { return null; }
}

/**
 * Where the resident stands right now: what the browser allows, what the server
 * offers, and whether this device is already subscribed.
 *
 * Every state is reported honestly and separately, because the fix for each is
 * different and a screen that says only "push is off" leaves the resident with
 * nothing to do about it.
 */
export async function pushStatus(): Promise<{ state: PushState; config: PushConfig | null }> {
  // A STORE BUILD has no service worker and no PushManager, and the browser
  // checks below would report 'unsupported' and stop — which was the right
  // answer while web push was the only kind. It is now the wrong one: on that
  // build push works through Apple or Google instead, so the question is handed
  // to the code that knows how. The settings screen sees one `PushState` either
  // way and needs to know nothing about which mechanism answered.
  if (Platform.OS !== 'web') return { ...(await nativePushStatus()), config: null };
  const support = pushSupport();
  if (!support.ok) return { state: support.reason, config: null };

  let config: PushConfig | null = null;
  try { config = await portal.pushConfig(); } catch { config = null; }
  // The council's system does not offer push (PUSH_ENABLED=false, or a database
  // that has not been migrated). Not the resident's problem and not their fix.
  if (!config || !config.available || !config.publicKey) return { state: 'unavailable', config };

  if (permission() === 'denied') return { state: 'denied', config };

  const reg = await registration();
  if (!reg?.pushManager) return { state: 'unsupported', config };
  let sub: any = null;
  try { sub = await reg.pushManager.getSubscription(); } catch { sub = null; }
  if (!sub) return { state: permission() === 'granted' ? 'ready' : 'off', config };

  /* Subscribed HERE, but is the server still expecting us? A resident who
   * cleared the council's site data on another device, or whose subscription was
   * pruned as stale, has a live browser subscription the server knows nothing
   * about — and the symptom is silence. Re-posting it is an upsert, so it is
   * both the check and the repair, and it also keeps `last_seen_at` current so
   * this device is never pruned while it is in use. */
  try { await postSubscription(sub); } catch { /* offline: the next visit repairs it */ }
  return { state: 'on', config };
}

/** Send a browser PushSubscription to the council's server. */
async function postSubscription(sub: any): Promise<void> {
  const json = typeof sub.toJSON === 'function' ? sub.toJSON() : sub;
  await portal.pushSubscribe({
    endpoint: json.endpoint,
    keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth },
    expirationTime: json.expirationTime ?? null,
    deviceLabel: deviceLabel(),
    deviceClass: deviceClass(),
  });
}

/**
 * Turn push on. MUST be called from a user gesture — see the note at the top of
 * this file about the one prompt.
 *
 * Returns the resulting state rather than a boolean, so the screen can say what
 * actually happened: a resident who pressed the switch and hit "Block" needs to
 * be told the browser will not ask again, not just watch the switch flick back.
 */
export async function enablePush(): Promise<{ state: PushState; error?: string }> {
  if (Platform.OS !== 'web') return enableNativePush();
  const support = pushSupport();
  if (!support.ok) return { state: support.reason };

  let config: PushConfig | null = null;
  try { config = await portal.pushConfig(); } catch { return { state: 'unavailable', error: 'Could not reach the council’s system.' }; }
  if (!config?.available || !config.publicKey) return { state: 'unavailable' };

  let granted: string;
  try { granted = await w().Notification.requestPermission(); } catch { return { state: 'denied' }; }
  if (granted !== 'granted') return { state: granted === 'denied' ? 'denied' : 'off' };

  const reg = await registration();
  if (!reg?.pushManager) return { state: 'unsupported' };

  try {
    // An EXISTING subscription is reused rather than replaced. Calling subscribe
    // with a different applicationServerKey than the live subscription throws
    // (InvalidStateError), and unsubscribing first would throw away a working
    // subscription to solve a problem that does not exist.
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        // Required, and required to be true. A browser will not allow a silent
        // push — one that wakes the app without telling the resident — and the
        // council has no business wanting one.
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(config.publicKey),
      });
    }
    await postSubscription(sub);
    return { state: 'on' };
  } catch (e: any) {
    return { state: 'ready', error: e?.message || 'This device could not be signed up for alerts.' };
  }
}

/**
 * Turn push off for THIS device.
 *
 * Both halves are done and neither is allowed to fail the other: the browser
 * subscription is cancelled so the push service stops routing, and the row is
 * removed from the council's server so it stops trying. Doing only the first
 * leaves the council sending to an endpoint that quietly 410s; doing only the
 * second leaves the browser holding a subscription that nothing uses.
 */
export async function disablePush(): Promise<{ state: PushState }> {
  if (Platform.OS !== 'web') return disableNativePush();
  const reg = await registration();
  let endpoint = '';
  try {
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
      endpoint = sub.endpoint;
      try { await sub.unsubscribe(); } catch { /* the server side still matters */ }
    }
  } catch { /* nothing subscribed here */ }
  if (endpoint) { try { await portal.pushUnsubscribe(endpoint); } catch { /* best effort */ } }
  // 'ready' rather than 'off': the browser permission is still granted, so the
  // switch can be turned back on without another prompt.
  return { state: permission() === 'granted' ? 'ready' : 'off' };
}
