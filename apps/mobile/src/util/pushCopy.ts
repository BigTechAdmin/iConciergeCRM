import type { PushState } from '../api/types';

/* =============================================================================
 * What "Alerts on this device" says, on a STORE BUILD.
 *
 * WHY THE WORDING IS A FILE AND NOT A TERNARY ON THE SCREEN
 * -----------------------------------------------------------------------------
 * NotificationSettingsScreen is shared, so every sentence written into it is
 * compiled into the exported PWA as well as into a binary. The sentences here
 * are about an operating-system permission and a device token, which a browser
 * does not have; the ones in pushCopy.web.ts are about a service worker, a site
 * permission and an https origin, which a store binary does not have. Neither
 * set is true on the other platform, and both would ship everywhere if they sat
 * side by side behind a Platform.OS test, because Platform.OS is decided at RUN
 * time while an import is resolved at BUILD time. That is the same reasoning
 * that keeps the native token code out of the PWA (util/nativePush.web.ts) and
 * it is applied here for the same reason: the web bundle every council serves
 * must not grow to carry copy about a device Settings screen.
 *
 * EVERY STATE GETS A SENTENCE, and the sentence says what is actually true and
 * what the resident can do about it. The screen draws a switch only for the
 * three states it can genuinely change (on, ready, off); for the other four the
 * sentence IS the answer, because a switch that silently does nothing is the one
 * outcome this screen is not allowed to produce.
 * ========================================================================== */

/**
 * Typed as a TOTAL record rather than a chain of tests, so a new `PushState`
 * cannot be added to the API types and quietly fall through to a default that
 * says the wrong thing.
 */
const COPY: Record<PushState, string> = {
  /* No notifications module in the running binary: Expo Go, or a development
     client cut before this landed. util/nativePush.ts reports it rather than
     guessing, so the honest sentence is about this app on this device, not
     about a council setting the resident could go and ask about. */
  unsupported:
    'This app can’t show alerts on this device. Everything still arrives in the app, and by email if you’ve asked for it.',

  /* Never actually rendered. `insecure` is a property of an http ORIGIN and a
     binary does not have one, so nativePushStatus() cannot return it. Present
     so the record is total and a future state cannot fall through it silently,
     which is the same reason NEEDS_LABEL on the settings screen carries a
     'device' entry nothing draws. */
  insecure:
    'This app can’t show alerts on this device. Everything still arrives in the app, and by email if you’ve asked for it.',

  /* The council has not configured Apple or Google. Not the resident's problem
     and not their fix, so nothing here asks them to go and check anything. */
  unavailable:
    'Your council hasn’t switched on device alerts yet. Everything still arrives in the app.',

  /* The state that matters most, and the reason the card has to be visible at
     all on a binary. Once the operating system has recorded a refusal the app
     cannot raise the prompt again, so the only useful thing to say is where the
     switch really lives. The screen draws no control in this state. */
  denied:
    'Alerts are turned off for this app in your device settings, and the app can’t ask you again. '
    + 'Open Settings, find this app, turn notifications on, then come back.',

  /* Nothing has been asked yet: pressing the switch raises the one prompt. */
  off:
    'Get an alert on this device when the council sends you something. Your device will ask you to allow notifications.',

  /* Allowed already, but this installation is not registered with the council,
     usually because the resident turned alerts off here. Worth saying plainly:
     turning it back on costs them nothing and raises no prompt. */
  ready:
    'Get an alert on this device when the council sends you something. You’ve already allowed notifications, so nothing more will be asked.',

  on:
    'This device will show an alert when something arrives. Choose which kinds below.',
};

/** The sentence under "Alerts on this device" for the state the app is in. */
export function pushExplanation(state: PushState): string {
  return COPY[state] || COPY.unsupported;
}
