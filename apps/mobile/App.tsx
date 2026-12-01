import React from 'react';
import { Platform, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from './src/auth/AuthContext';
import { RootNavigator } from './src/navigation/RootNavigator';
import { ResidentNavProvider } from './src/navigation/residentNav';
import { OfflineBar } from './src/components/OfflineBar';
import { EnvironmentBanner } from './src/components/EnvironmentBanner';
import { HostedCheckoutHost } from './src/components/HostedCheckout';
import { Bootstrap } from './src/startup/Bootstrap';
import { ThemeProvider } from './src/startup/ThemeProvider';
import { installNativeNotifications } from './src/startup/nativeNotifications';
import { startTranslation } from './src/i18n/domTranslate';
import { apiBase, COUNCIL_CODE } from './src/config';
import { installUnsavedGuard } from './src/util/unsavedGuard';

/*
 * The device-token source, registered before anything can ask for it.
 *
 * At module scope rather than inside an effect, because it has to be in place
 * before the first screen that reads push state mounts, and because it is a
 * registration rather than a piece of work: no network, no storage, no native
 * call, just handing util/nativePush.ts the adapter it has always been written
 * against and that nothing used to supply. On the web build Metro resolves
 * `nativeNotifications.web.ts` and this is a no-op that imports nothing; the
 * PWA's push is util/push.ts and has nothing to do with Apple or Google.
 */
installNativeNotifications();
// 22: the resident's language. The web app is translated on the page itself.
if (Platform.OS === 'web') startTranslation({ base: apiBase, council: COUNCIL_CODE });
// Build 34 (item 23): the browser asks before leaving a form with unsaved entries.
installUnsavedGuard();

/**
 * LGERP Resident — the customer-facing native app (Expo / React Native).
 * It sits on the LGERP resident self-service portal API (apps/api/src/portal).
 *
 * `Bootstrap` wraps everything, INCLUDING the auth gate, because the API address
 * has to be settled before anything makes a request — and the first thing that
 * makes one is the sign-in screen, which is the first thing a new resident sees.
 * On a store build it re-reads the council's current address from their own
 * bootstrap document and, if nothing answers, shows which council this is, which
 * address it tried and who to ring instead of a spinner. On the web build it is
 * a pass-through and costs nothing: the PWA resolves its address from the page
 * it was served by and has none of this problem (see src/startup/).
 *
 * The connectivity strip is mounted here, OUTSIDE the navigator and outside the
 * auth gate, so it is present on every screen including sign-in — losing signal
 * on the sign-in screen is exactly when a resident most needs to be told why
 * nothing is happening. It renders nothing at all while the connection is fine.
 *
 * `EnvironmentBanner` is mounted for the same reason and one more. Outside the
 * navigator, so a non-production copy is banded on every screen; outside the
 * auth gate, so it is banded on the SIGN-IN screen too, which is where somebody
 * handed a test address is standing when it matters; and outside `Bootstrap`,
 * because it must not wait on an address being settled to say something it
 * already knows from the page it was served by. It renders nothing at all on a
 * production install, which is every real council.
 */
export default function App() {
  return (
    <SafeAreaProvider>
      {/* The council theme wraps everything, so every screen and the banners
          above them follow it (Styling R2). */}
      <ThemeProvider>
      <StatusBar style="light" />
      <View style={{ flex: 1 }}>
        <EnvironmentBanner />
        <HostedCheckoutHost />
        <Bootstrap>
          {/* INSIDE the auth gate, because a menu is only read with a session,
              and OUTSIDE the navigator, because both the home screen and the
              drawer read it and they must read the same answer. It re-reads
              whenever the app comes back to the foreground, which is how a
              council's change reaches a resident who never cold-starts the app
              — see navigation/residentNav.tsx. */}
          <AuthProvider>
            <ResidentNavProvider>
              <RootNavigator />
            </ResidentNavProvider>
          </AuthProvider>
          <OfflineBar />
        </Bootstrap>
      </View>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
