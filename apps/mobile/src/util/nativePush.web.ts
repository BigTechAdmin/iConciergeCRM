import type { PushState } from '../api/types';

/* =============================================================================
 * There is no such thing as an APNs or FCM device token in a browser.
 *
 * Metro resolves this in place of `nativePush.ts` for
 * `expo export --platform web`, so the exported PWA carries none of the native
 * registration code — no `expo-constants` reads for a bundle identifier, no
 * installation identifier, no token plumbing for a mechanism the platform does
 * not have. Web push is `util/push.ts` and always has been.
 *
 * Every function answers `unsupported`, which is the honest state and is exactly
 * what `push.ts` does with a browser that has no Push API: the settings screen
 * says why rather than showing a switch that would do nothing.
 * ========================================================================== */

export type NativeNotificationModule = {
  requestPermission(): Promise<'granted' | 'denied' | 'default'>;
  getPermission(): Promise<'granted' | 'denied' | 'default'>;
  getDeviceToken(): Promise<{ transport: 'apns' | 'fcm'; token: string; environment?: 'sandbox' | 'production' } | null>;
};

export function setNativeNotificationModule(_m: NativeNotificationModule | null) { /* nothing to install */ }
export function hasNativeNotificationModule(): boolean { return false; }
export function nativeDeviceClass(): string { return 'other'; }
export function nativeDeviceLabel(): string { return 'This device'; }
export async function installationId(): Promise<string> { return ''; }
export async function registerNativeDevice(): Promise<{ state: PushState; error?: string }> { return { state: 'unsupported' }; }
export async function nativePushStatus(): Promise<{ state: PushState }> { return { state: 'unsupported' }; }
export async function enableNativePush(): Promise<{ state: PushState; error?: string }> { return { state: 'unsupported' }; }
export async function disableNativePush(): Promise<{ state: PushState }> { return { state: 'unsupported' }; }
