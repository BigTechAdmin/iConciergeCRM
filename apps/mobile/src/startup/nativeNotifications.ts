import Constants from 'expo-constants';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { setNativeNotificationModule, type NativeNotificationModule } from '../util/nativePush';

/* =============================================================================
 * THE TOKEN SOURCE: the one file in the app that touches `expo-notifications`.
 *
 * `util/nativePush.ts` owns everything about push that can be reasoned about
 * without a device: when to ask, what to do with the answer, what to send the
 * council, how to remember the installation. The one thing it cannot own is
 * where a device token comes from, because that is a NATIVE MODULE. So it
 * declares a three-method interface and waits for somebody to register one.
 * This is that somebody. Until this file existed nothing called
 * `setNativeNotificationModule` at all: every function in nativePush.ts
 * returned `unsupported`, and the feature the per-council store builds exist
 * for had no way to start.
 *
 * ---- WHY A PLATFORM EXTENSION AND NOT `Platform.OS` -------------------------
 * `Platform.OS !== 'web'` is a RUN-TIME test and `import ... from
 * 'expo-notifications'` is resolved at BUILD time. A runtime guard would
 * therefore still pull expo-notifications, and everything it depends on, into
 * the exported PWA, where the package declares no web platform at all, so the
 * first call into it would throw rather than degrade. The only mechanism that
 * keeps a module out of a bundle is not compiling the file that imports it, and
 * that is what the `.web.ts` extension does: Metro resolves
 * `nativeNotifications.web.ts` for `expo export --platform web`, and that file
 * imports nothing and registers nothing. It is the same mechanism
 * `startup/bootstrap` and `util/nativePush` already rely on, for the same
 * reason.
 *
 * ---- WHY THE REGISTRATION SEAM SURVIVED THE DEPENDENCY BEING ADDED ----------
 * `expo-notifications` is now in apps/mobile/package.json, so a store build no
 * longer has to have the dependency injected into it. That is the part of the
 * old plan which has been simplified away; see councils/build.cjs. The seam
 * itself is still worth its keep, for a reason the injection story was never
 * really about:
 *
 *   being in package.json means the JAVASCRIPT resolves. It does not mean the
 *   NATIVE module is in the binary that is running.
 *
 * Expo Go, a development client cut before this landed, and any runtime built
 * without this package all resolve the import and then throw on the first call.
 * "Nothing is registered" is how nativePush.ts already says "push is not
 * available here", so that is the shape the failure is kept in: this file
 * registers only what it has, the methods below let a genuine "there is no
 * native module" error out rather than swallowing it, and nativePush.ts turns
 * that into `unsupported`, which the settings screen states plainly instead of
 * drawing a switch that would do nothing.
 * ========================================================================== */

/**
 * Apple's two services, and the field that decides which one the council sends
 * to.
 *
 * A device token is issued by whichever APNs service the binary's
 * `aps-environment` entitlement names. A token from the sandbox service sent to
 * the production one comes back `BadDeviceToken`, which is byte-for-byte what
 * Apple returns for a handset that has uninstalled the app, so the council's
 * server would prune a perfectly good registration and the resident would never
 * hear from them again. Hence the field.
 *
 * HOW RELIABLY CAN THIS BE KNOWN AT RUN TIME? Honestly: not at all, by itself.
 * The answer lives in the embedded provisioning profile's `aps-environment`
 * entitlement, and there is no way to read an entitlement from JavaScript
 * without another native module. So this is not a run-time observation. It is a
 * BUILD-TIME FACT carried forward: `councils/resolve.cjs` hands the same value
 * to the `expo-notifications` config plugin, which is what writes the
 * entitlement, and bakes it into `extra.pushEnvironment`. One value, one place,
 * and the token cannot disagree with the entitlement, because the entitlement
 * came from it.
 *
 * WHEN NOTHING WAS BAKED, which is a development build or a council build cut
 * before this existed, the fallback is `__DEV__`. That is a guess, with one
 * known hole worth naming: Expo Go is itself an App Store app, so a token
 * obtained inside it is a PRODUCTION token while `__DEV__` is true. That case
 * is a developer on their own handset rather than a resident, and the cost of
 * being wrong there is one failed send in a test.
 *
 * Android has no equivalent. Firebase has one service, and the field is
 * omitted rather than filled in with something that means nothing.
 */
function apnsEnvironment(): 'sandbox' | 'production' | undefined {
  if (Platform.OS !== 'ios') return undefined;
  const baked = String((Constants.expoConfig?.extra as any)?.pushEnvironment || '').trim();
  if (baked === 'sandbox' || baked === 'production') return baked;
  return __DEV__ ? 'sandbox' : 'production';
}

/**
 * Apple's and Google's answers, in the three words nativePush.ts speaks.
 *
 * `granted` covers iOS PROVISIONAL authorisation as well, which is what
 * expo-notifications' own `granted` flag means. That is the right call for this
 * app: a provisionally authorised install does receive notifications, quietly,
 * in Notification Centre, and a token for it is real. The resident's switch
 * being on is therefore true rather than optimistic.
 */
function normalise(status: Notifications.NotificationPermissionsStatus): 'granted' | 'denied' | 'default' {
  if (status?.granted) return 'granted';
  const s = String(status?.status || '');
  if (s === 'granted') return 'granted';
  if (s === 'denied') return 'denied';
  // 'undetermined', and anything a future SDK adds: not yet asked, so the
  // switch is offered rather than the one prompt being spent.
  return 'default';
}

/**
 * The adapter. Exactly the three methods `NativeNotificationModule` declares
 * and nothing else.
 *
 * Nothing here catches. A method that swallowed "this runtime has no native
 * notifications module" would leave nativePush.ts believing push works and the
 * settings screen offering a switch that silently fails, which is the one thing
 * the whole design is arranged to avoid. nativePush.ts already catches around
 * every call and turns a throw into `unsupported`.
 */
export const nativeNotificationAdapter: NativeNotificationModule = {
  /**
   * MUST be called from a user gesture, and is: the only caller is
   * `enableNativePush()`, which the settings screen calls from the switch.
   *
   * iOS grants exactly one prompt per install. If the resident says no there is
   * no way back from code, so the request is made with the three permissions
   * the council actually uses, and never on start-up. Asking for alert, badge
   * and sound explicitly rather than leaving the defaults implicit means the
   * request cannot change under us when the SDK's defaults do.
   */
  async requestPermission() {
    return normalise(await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: true, allowSound: true },
    }));
  },

  /** What the operating system allows right now. No prompt, no side effect. */
  async getPermission() {
    return normalise(await Notifications.getPermissionsAsync());
  },

  /**
   * The DEVICE token, which is Apple's or Google's own, and deliberately not an
   * Expo push token.
   *
   * `getExpoPushTokenAsync()` would route every council's notifications through
   * Expo's servers, which for this product is a third party in the middle of a
   * council's communications with their residents and an internet dependency in
   * a system whose premise is that it has none. The council's own APNs key and
   * their own Firebase service account are what apps/api/src/push sends with.
   *
   * The shape is checked before it is returned. The server refuses an APNs
   * token that is not hexadecimal and an FCM token outside its own alphabet
   * (push.service.ts), and a token rejected at registration is better than one
   * stored now and failing every send for months with the reason buried in a
   * job row. `null` rather than a throw, because "there is no token yet" is an
   * ordinary state, such as a handset that has not finished registering with
   * Apple, and nativePush.ts reports it as `ready` rather than as an error.
   */
  async getDeviceToken() {
    const tok = await Notifications.getDevicePushTokenAsync();
    const data = typeof tok?.data === 'string' ? tok.data.trim() : '';
    if (!data) return null;
    if (tok.type === 'ios') {
      if (!/^[0-9a-fA-F]{64,256}$/.test(data)) return null;
      return { transport: 'apns' as const, token: data, environment: apnsEnvironment() };
    }
    if (tok.type === 'android') {
      if (!/^[A-Za-z0-9_:.~+/=-]{32,4096}$/.test(data)) return null;
      return { transport: 'fcm' as const, token: data };
    }
    // Only 'web' is left, and this file is never in the web bundle.
    return null;
  },
};

/**
 * Install the adapter. Called once, at start-up, from App.tsx.
 *
 * Synchronous and total: it registers, and whether the native module is
 * actually there is settled by the first call rather than by a probe here. A
 * probe would have to be awaited, and start-up is not allowed to wait on push.
 * Push is an extra, and the sign-in screen is not going to be held up by it.
 */
export function installNativeNotifications(): void {
  setNativeNotificationModule(nativeNotificationAdapter);
}
