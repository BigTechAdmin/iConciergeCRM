/* =============================================================================
 * place.ts — asking the device where it is.
 *
 * =============================================================================
 * WHY `navigator.geolocation` AND NOT `expo-location`
 * =============================================================================
 * Because the build that residents actually run is the WEB one. This app is
 * exported with `expo export --platform web` and served as a PWA from
 * `apps/mobile/dist`; there is no App Store build and no Play build. In that
 * build `navigator.geolocation` is the browser's own API, it is present on every
 * phone browser in use, and it needs no dependency.
 *
 * `expo-location` would be the right answer for a native build and is the wrong
 * one here twice over: it is a new dependency in a product that adds none, and
 * on web it is a wrapper around the same `navigator.geolocation` this calls
 * directly.
 *
 * So this is written against the browser API and guards for its absence rather
 * than assuming it. A native build, if one is ever made, gets a working app with
 * the button not drawn, which is the correct degradation: a resident can still
 * type an address.
 *
 * =============================================================================
 * THE PERMISSION PROMPT IS THE WHOLE INTERACTION
 * =============================================================================
 * A browser shows its own "allow this site to know your location?" dialog the
 * first time this is called, and the three ways it ends are the three cases that
 * matter. Each needs a DIFFERENT sentence, which is why this returns a reason
 * rather than just null:
 *
 *   • DENIED. The resident said no, or said no permanently some time ago and the
 *     browser is not asking again. Telling them to "try again" is useless: the
 *     fix is in their browser's settings, and the app should go quiet and let
 *     them type an address instead.
 *   • UNAVAILABLE. They allowed it and the device could not get a fix. Indoors,
 *     underground, in a basement car park. Trying again in a moment genuinely
 *     may work.
 *   • TIMED OUT. Same, but it is still trying. Worth one retry.
 *
 * An app that prints "could not get your location" for all three sends the
 * resident to the wrong remedy two times out of three.
 * ===========================================================================*/

export interface DevicePosition {
  latitude: number;
  longitude: number;
  /** The browser's own estimate of how wrong it might be, in metres. Always
   *  present in the spec, and worth carrying: a fix with a two-kilometre error
   *  is a phone that never saw a satellite, and placing a pothole from it would
   *  be worse than asking. */
  accuracyMetres: number | null;
}

export type PositionFailure =
  | { kind: 'unsupported'; message: string }
  | { kind: 'denied'; message: string }
  | { kind: 'unavailable'; message: string }
  | { kind: 'timeout'; message: string };

/** Whether to offer the button at all. Drawn only where it can honestly work,
 *  on the same principle as the camera button: a control that cannot do what it
 *  says is worse than no control. */
export function locationAvailable(): boolean {
  return typeof navigator !== 'undefined'
    && typeof (navigator as any).geolocation?.getCurrentPosition === 'function';
}

/**
 * Where the device thinks it is.
 *
 * Resolves with a position, or with a failure carrying a sentence written for
 * that particular failure. It never rejects, because every caller would have to
 * catch and every catch would collapse the three cases back into one.
 */
export function currentPosition(timeoutMs = 12000): Promise<{ position: DevicePosition } | { failure: PositionFailure }> {
  if (!locationAvailable()) {
    return Promise.resolve({
      failure: {
        kind: 'unsupported',
        message: 'This browser cannot tell us where you are. Please type the address instead.',
      },
    });
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: { position: DevicePosition } | { failure: PositionFailure }) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    /* A belt-and-braces timer as well as the API's own `timeout` option. Some
       mobile browsers never call either callback when the permission prompt is
       dismissed by a gesture rather than by a button, and a promise that never
       settles leaves a spinner on the screen for ever. */
    const timer = setTimeout(() => { if (best) { finish(); return; } done({
      failure: { kind: 'timeout', message: 'Finding your location is taking a while. Try again, or type the address instead.' },
    }); }, timeoutMs + 2000);

    /* Build 53 (Changes v16): the FIRST fix a phone gives is often from wifi or a
       phone tower, hundreds of metres out, and was being used as it came. The
       position is now watched for a few seconds and the most accurate fix kept,
       stopping as soon as one is good enough (25 m) or the time is up. */
    const geo = (navigator as any).geolocation;
    let best: any = null; let watchId: any = null;
    const finish = () => {
      try { if (watchId != null) geo.clearWatch(watchId); } catch { /* fine */ }
      clearTimeout(timer); clearTimeout(enough);
      if (!best) return;
      const lat = Number(best?.coords?.latitude), lng = Number(best?.coords?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        done({ failure: { kind: 'unavailable', message: 'Your device could not work out where it is. Try again in a moment, or type the address instead.' } });
        return;
      }
      const acc = Number(best?.coords?.accuracy);
      done({ position: { latitude: lat, longitude: lng, accuracyMetres: Number.isFinite(acc) ? Math.round(acc) : null } });
    };
    const enough = setTimeout(() => { if (best) finish(); }, Math.min(8000, timeoutMs));
    const onFix = (pos: any) => {
      const acc = Number(pos?.coords?.accuracy);
      if (!best || (Number.isFinite(acc) && acc < Number(best.coords.accuracy))) best = pos;
      if (Number.isFinite(acc) && acc <= 25) finish();
    };
    const onErr = (err: any) => {
      if (best) { finish(); return; }
      try { if (watchId != null) geo.clearWatch(watchId); } catch { /* fine */ }
      clearTimeout(timer); clearTimeout(enough);
      /* The codes are the W3C ones: 1 PERMISSION_DENIED, 2 POSITION_UNAVAILABLE,
         3 TIMEOUT. Compared by number because the constants are not reliably
         present on the error object in every browser. */
      const code = Number(err?.code);
      if (code === 1) {
        done({
          failure: {
            kind: 'denied',
            message: 'You have not allowed this site to use your location. You can type the address below instead, or turn location on for this site in your browser settings.',
          },
        });
        return;
      }
      if (code === 3) {
        done({ failure: { kind: 'timeout', message: 'Finding your location is taking a while. Try again, or type the address instead.' } });
        return;
      }
      done({ failure: { kind: 'unavailable', message: 'Your device could not work out where it is — this often happens indoors. Try again outside, or type the address instead.' } });
    };
    /* High accuracy (GPS), and no cached fix: a fix from earlier may be from
       somewhere else, which is how "Use where I am now" picked the wrong place. */
    const opts = { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 };
    if (typeof geo.watchPosition === 'function') watchId = geo.watchPosition(onFix, onErr, opts);
    else geo.getCurrentPosition((p: any) => { onFix(p); finish(); }, onErr, opts);
  });
}
