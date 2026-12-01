import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { portal } from '../api/portal';
import { storeGet, storeSet } from './storage';
import type { PushState } from '../api/types';

/* =============================================================================
 * Push, from a STORE BUILD's side — Apple and Google, not the browser.
 *
 * WHY THIS FILE IS SEPARATE FROM util/push.ts
 * -----------------------------------------------------------------------------
 * They are the same feature over two entirely different mechanisms. `push.ts` is
 * `navigator.serviceWorker` + `PushManager` + a VAPID key, and every line of it
 * is browser API. This is an operating-system permission and a device token, and
 * none of that exists on the web. The SETTINGS SCREEN does not care which — it
 * asks for a `PushState` and gets one — so `push.ts` delegates here whenever the
 * app is not running on the web, and the resident sees one switch either way.
 *
 * WHY THERE IS A REGISTERED MODULE RATHER THAN AN IMPORT
 * -----------------------------------------------------------------------------
 * Getting a device token needs a NATIVE MODULE (`expo-notifications`), and a
 * native module is code compiled into a binary. Metro resolves imports
 * statically, so an import of it anywhere this file can reach would put the
 * package, which declares only `ios` and `android`, into the exported PWA as
 * well, where the first call into it throws rather than degrading.
 *
 * So the token SOURCE is registered rather than imported.
 * `src/startup/nativeNotifications.ts` is the one file that touches
 * `expo-notifications`; it calls `setNativeNotificationModule()` from App.tsx at
 * start-up with a three-method adapter, and for the web build Metro resolves its
 * `.web.ts` sibling, which imports nothing and registers nothing.
 * Everything below is written against that interface and works unchanged.
 *
 * The dependency itself is now in apps/mobile/package.json rather than injected
 * into a store build, because `apps/mobile/node_modules` is not vendored into
 * LGERP.zip and the resident app ships to councils as a prebuilt `dist`: the
 * package never reaches a council install, so there was nothing for the
 * injection to save. `councils/build.cjs` verifies it is present before it will
 * prepare a store build, which is the part of that promise worth keeping.
 *
 * AND WHAT HAPPENS WITHOUT AN ADAPTER, which is still a real state (Expo Go, a
 * development client cut before this landed, any runtime built without the
 * package): every function here returns `unsupported`, nothing is registered,
 * nothing throws, and the resident's settings screen says push is not available
 * on this device rather than showing a switch that would do nothing. That is the
 * same "adapterAvailable: false with a reason" the Content Manager integration
 * uses, and it is deliberately not disguised as anything else.
 * ========================================================================== */

/**
 * The three things this file needs from a native notification module.
 *
 * Small on purpose: everything else — when to ask, what to do with the answer,
 * what to send the council, how to remember the installation — is here, where it
 * is the same on both platforms and can be reasoned about without a device.
 */
export type NativeNotificationModule = {
  /** Ask the operating system. Must be called from a user gesture. */
  requestPermission(): Promise<'granted' | 'denied' | 'default'>;
  /** What the OS currently allows, without asking. */
  getPermission(): Promise<'granted' | 'denied' | 'default'>;
  /**
   * The device token, or null if there is not one yet.
   *
   * `transport` is 'apns' on iOS and 'fcm' on Android. `environment` is iOS only
   * and matters more than it looks: the binary's `aps-environment` entitlement
   * decides which of Apple's two services issues the token, a development
   * profile gets a SANDBOX one, and a sandbox token sent to Apple's production
   * service fails as `BadDeviceToken`, which is indistinguishable from a handset
   * that has uninstalled the app unless the token says which service it belongs
   * to. How that entitlement is known at run time, and how reliably, is set out
   * in startup/nativeNotifications.ts, which is what fills this in.
   */
  getDeviceToken(): Promise<{
    transport: 'apns' | 'fcm';
    token: string;
    environment?: 'sandbox' | 'production';
  } | null>;
};

let nativeModule: NativeNotificationModule | null = null;

/** Installed by a store build at start-up. Absent everywhere else. */
export function setNativeNotificationModule(m: NativeNotificationModule | null) {
  nativeModule = m;
}

export function hasNativeNotificationModule(): boolean {
  return !!nativeModule && Platform.OS !== 'web';
}

/* ---------------------------------------------------------------------------
 * This installation's own identity.
 *
 * A random value, generated once and kept in the app's own storage. It is NOT a
 * device identifier and cannot be correlated with anything outside this
 * council's database — a reinstall produces a new one and nothing joins them.
 *
 * Its only job is TOKEN ROTATION. Apple and Google both reissue a device token
 * on their own schedule — after a restore, an app update, or for no reason the
 * app is told — and the council's server has no way to know that the new token
 * and the old one are the same phone. Without this, the old row survives, every
 * send pays for a token that will never deliver again, and the resident's device
 * list grows an entry per rotation.
 * ------------------------------------------------------------------------- */
const INSTALL_KEY = 'lgerp.push.installation';

export async function installationId(): Promise<string> {
  try {
    const existing = await storeGet(INSTALL_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
  } catch { /* storage is optional; a fresh value each launch still works */ }
  // No crypto dependency: 32 characters of the same alphabet the server accepts.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let id = '';
  for (let i = 0; i < 32; i++) id += alphabet[Math.floor(Math.random() * alphabet.length)];
  try { await storeSet(INSTALL_KEY, id); } catch { /* best effort */ }
  return id;
}

/**
 * What kind of device this is, in the vocabulary the server de-duplicates on.
 *
 * COARSE, and honestly so. The server's rule is "at most one push per resident
 * per device class, native wins" (migration 0211), so this value decides whether
 * a store-app registration supersedes the PWA on the same handset.
 *
 * iOS can tell a phone from a tablet without any extra module. **Android cannot,
 * without one**, so an Android tablet is reported as a phone. The consequence is
 * bounded and worth stating: it only matters for a resident who runs the store
 * app on an Android tablet AND the PWA on a separate Android phone, who would
 * then be reached on the tablet only. Every other combination is unaffected, and
 * the alternative — reporting 'other', which never suppresses anything — would
 * give every Android resident with both installs two copies of every notice,
 * which is the defect this is here to prevent.
 */
export function nativeDeviceClass(): string {
  if (Platform.OS === 'ios') return (Platform as any).isPad ? 'ipad' : 'iphone';
  if (Platform.OS === 'android') return 'android-phone';
  if (Platform.OS === 'macos') return 'mac';
  if (Platform.OS === 'windows') return 'windows';
  return 'other';
}

/** A short name for the resident's own device list. Never a device identifier. */
export function nativeDeviceLabel(): string {
  const cls = nativeDeviceClass();
  return cls === 'iphone' ? 'iPhone'
    : cls === 'ipad' ? 'iPad'
      : cls === 'android-phone' ? 'Android phone'
        : cls === 'mac' ? 'Mac'
          : cls === 'windows' ? 'Windows PC'
            : 'This device';
}

/** The bundle identifier this build was cut with, so the council's server can
 *  tell a token issued for a different app from a token that has gone bad. */
function bundleId(): string | null {
  const cfg: any = Constants.expoConfig || (Constants as any).manifest || {};
  return String(cfg?.ios?.bundleIdentifier || cfg?.android?.package || '').trim() || null;
}

function appVersion(): string | null {
  const cfg: any = Constants.expoConfig || (Constants as any).manifest || {};
  return String(cfg?.version || '').trim() || null;
}

/**
 * Send this installation's token to the council. Returns the resulting state.
 *
 * Never throws. A resident who is offline when the app starts simply is not
 * registered this launch, and the next one repairs it — which is the same
 * best-effort contract `push.ts` already has for the browser.
 */
export async function registerNativeDevice(): Promise<{ state: PushState; error?: string }> {
  if (!hasNativeNotificationModule()) return { state: 'unsupported' };
  let permission: 'granted' | 'denied' | 'default';
  try { permission = await nativeModule!.getPermission(); } catch { return { state: 'unsupported' }; }
  if (permission !== 'granted') return { state: permission === 'denied' ? 'denied' : 'off' };

  let tok: Awaited<ReturnType<NativeNotificationModule['getDeviceToken']>> = null;
  try { tok = await nativeModule!.getDeviceToken(); } catch { tok = null; }
  if (!tok?.token) return { state: 'ready' };

  try {
    await portal.registerDevice({
      transport: tok.transport,
      token: tok.token,
      environment: tok.environment ?? null,
      deviceClass: nativeDeviceClass(),
      deviceLabel: nativeDeviceLabel(),
      installationId: await installationId(),
      bundleId: bundleId(),
      appVersion: appVersion(),
    });
    return { state: 'on' };
  } catch (e: any) {
    // The council's system refused it, or could not be reached. Reported, never
    // thrown into a screen: push is an extra and the rest of the app works.
    return { state: 'ready', error: e?.message || 'This device could not be signed up for alerts.' };
  }
}

/**
 * Where the resident stands right now, without asking the operating system for
 * anything. Safe to call on every app start and on every visit to the settings
 * screen.
 *
 * Registration is refreshed here as a side effect, exactly as `push.ts` re-posts
 * the browser subscription for the same reason: it keeps `last_seen_at` current
 * so a live installation is never pruned as stale, and it repairs the case where
 * the token was reissued or the row was pruned while the resident was away. The
 * symptom of not doing it is silence, which nobody reports.
 */
export async function nativePushStatus(): Promise<{ state: PushState }> {
  if (!hasNativeNotificationModule()) return { state: 'unsupported' };
  let config: { available: boolean; native?: { apns: boolean; fcm: boolean } } | null = null;
  try { config = await portal.pushConfig(); } catch { config = null; }
  // The council has not configured Apple or Google. Not the resident's problem
  // and not their fix, and a switch here would be a lie.
  const transport = Platform.OS === 'ios' ? 'apns' : 'fcm';
  if (!config || !config.available || (config.native && !config.native[transport])) {
    return { state: 'unavailable' };
  }
  const r = await registerNativeDevice();
  return { state: r.state };
}

/**
 * Turn alerts on. MUST be called from a user gesture.
 *
 * The reasoning about the ONE permission prompt is identical to the browser's
 * and is set out at the top of push.ts: if the resident says no, iOS records it
 * and there is no way back from code — the only repair is Settings, which
 * essentially nobody finds. So the prompt is only ever raised from an explicit
 * tap on a switch that says what it will do.
 */
export async function enableNativePush(): Promise<{ state: PushState; error?: string }> {
  if (!hasNativeNotificationModule()) return { state: 'unsupported' };
  let granted: 'granted' | 'denied' | 'default';
  try { granted = await nativeModule!.requestPermission(); } catch { return { state: 'denied' }; }
  if (granted !== 'granted') return { state: granted === 'denied' ? 'denied' : 'off' };
  return registerNativeDevice();
}

/**
 * Turn alerts off for THIS installation.
 *
 * Only the council's side is undone. The operating-system permission is left
 * alone deliberately: revoking it is not something an app can do, and asking for
 * it again later would spend the one prompt. Removing the registration is
 * sufficient and reversible — the switch can be turned back on without another
 * prompt.
 */
export async function disableNativePush(): Promise<{ state: PushState }> {
  if (!hasNativeNotificationModule()) return { state: 'unsupported' };
  try {
    const tok = await nativeModule!.getDeviceToken().catch(() => null);
    await portal.unregisterDevice({
      token: tok?.token,
      installationId: await installationId(),
    });
  } catch { /* best effort: the next launch will not re-register while it is off */ }
  return { state: 'ready' };
}
