/* =============================================================================
 * The web build installs nothing, because there is nothing to install.
 *
 * Metro resolves this in place of `nativeNotifications.ts` for
 * `expo export --platform web`, so the exported PWA carries no import of
 * `expo-notifications`, a package that declares only `ios` and `android`, and
 * no APNs or FCM token plumbing for a platform that has neither. Web push is
 * `util/push.ts`: a service worker, a PushManager and the council's VAPID key.
 * It has always been a different mechanism rather than a different
 * configuration of this one.
 *
 * This file imports NOTHING. That is the whole of its job, and it is checked:
 * db/residentmoduletest.js reads the shipped bundle in apps/mobile/dist and
 * fails if any native start-up string is in it.
 * ========================================================================== */

/** A no-op on the web, so App.tsx can call it unconditionally. */
export function installNativeNotifications(): void { /* nothing to install */ }
