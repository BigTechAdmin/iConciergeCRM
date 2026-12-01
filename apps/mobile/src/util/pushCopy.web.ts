import type { PushState } from '../api/types';

/* =============================================================================
 * What "Alerts on this device" says, in a BROWSER.
 *
 * Metro resolves this file in place of pushCopy.ts for
 * `expo export --platform web`, so the bundle every council serves carries only
 * these sentences and none of the store build's, which are about an
 * operating-system permission and a device Settings screen that a browser does
 * not have. The header of pushCopy.ts sets out why the split is an import and
 * not a Platform.OS test.
 *
 * These are the words this card has always shown; they moved here unchanged
 * when the card stopped being web-only. Each state is answered separately
 * because the FIX for each is different, and "alerts are off" on its own leaves
 * the resident with nothing to do. The four that are not the resident's fault
 * are named as such: a council still serving the app over plain http is the
 * council's problem to fix, and telling a resident to check their settings would
 * waste their time.
 * ========================================================================== */

/* `ready` and `off` deliberately share one sentence rather than repeating it:
   in a browser the difference between them is whether the site permission has
   already been granted, which changes nothing the resident has to do and
   nothing they would notice. Naming it once also keeps the one copy of it in
   the shipped bundle. */
const ASK_TO_ALLOW =
  'Get an alert on this device when the council sends you something. You’ll be asked to allow notifications.';

/** Total, so a new `PushState` cannot fall through to a default. */
const COPY: Record<PushState, string> = {
  insecure:
    'Alerts need a secure (https) connection, and this app was opened over a plain one. Your council’s IT team can turn that on — nothing else about the app is affected.',
  unsupported:
    'This browser can’t show alerts. Everything still arrives in the app, and by email if you’ve asked for it.',
  unavailable:
    'Your council hasn’t switched on device alerts yet. Everything still arrives in the app.',
  denied:
    'Notifications are blocked for this site, so we can’t turn alerts on from here — browsers only ask once. You can allow them again in your browser’s settings for this site, then come back.',
  on:
    'This device will show an alert when something arrives. Choose which kinds below.',
  ready: ASK_TO_ALLOW,
  off: ASK_TO_ALLOW,
};

/** The sentence under "Alerts on this device" for the state the browser is in. */
export function pushExplanation(state: PushState): string {
  return COPY[state] || COPY.unsupported;
}
