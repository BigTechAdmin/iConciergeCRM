import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fetchEnvironment, type EnvironmentAnswer } from './api';
import './styles/screens/batch4.css';

/* =============================================================================
 * EnvironmentBanner — "You are logged into the Test environment".
 *
 * =============================================================================
 * WHY A BAND ACROSS EVERY SCREEN, AND WHY IT CANNOT BE CLOSED
 * =============================================================================
 * A council that runs a test environment runs it on the same desks as the real
 * one. The two systems look identical, hold the same names, the same addresses
 * and the same outstanding balances — because the test one is a restored copy of
 * the real one. The mistakes that follow are not exotic:
 *
 *   * a day's data entry done in the copy, and lost when it is next refreshed;
 *   * a rates adjustment made in the copy and believed to be made;
 *   * a resident phoned back with an answer read off yesterday's data;
 *   * and the other direction — an upgrade "tested" against production.
 *
 * The one thing that prevents all four is knowing which window you are in
 * without having to check. So this is a permanent band across the top of every
 * screen, in a colour used nowhere else in the product, with NO dismiss control
 * of any kind. Dismissible would defeat it entirely: the person who dismisses it
 * is the person who is about to forget, and the dismissal would be remembered
 * for the rest of the session — which is exactly the period during which the
 * mistake gets made.
 *
 * =============================================================================
 * IT IS AN ALERT, NOT A COLOUR (WCAG 2.2 AA)
 * =============================================================================
 * A pink strip communicates nothing to a screen-reader user and nothing to
 * somebody who cannot distinguish it (1.4.1 Use of Colour). So:
 *
 *   * `role="alert"` with `aria-live="assertive"` — it is announced when it
 *     appears, which is at the moment the app loads, before anything is typed.
 *   * The words carry the whole message. "You are logged into the Test
 *     environment" needs no colour to be understood.
 *   * White on #a4004b measures 7.8:1, well past the 4.5:1 AA needs, and the
 *     text is bold 13-14px rather than small print.
 *   * It is NOT a `<dialog>` and traps nothing: it takes no focus, sits outside
 *     the tab order, and cannot get between a keyboard user and the app.
 *
 * The colour is a literal rather than a brand token ON PURPOSE, and this is the
 * one place in the product where that is right. `var(--lg-brand)` is the
 * council's own colour, which means it is DIFFERENT AT EVERY COUNCIL and could
 * be anything — including a magenta indistinguishable from this band, or a pale
 * tint that would fail contrast against white text. A warning that is the same
 * colour as the furniture is not a warning. This band must look like nothing
 * else on the screen at every council that installs the product, so its colour
 * cannot be derived from theirs.
 *
 * =============================================================================
 * THE LAYOUT HOOK — `--lg-chrome-top`
 * =============================================================================
 * The sidebar is `height: calc(100vh - var(--lg-chrome-top, 0px))` and
 * `top: var(--lg-chrome-top, 0px)` (see App.tsx). That variable exists for
 * exactly this band and nothing else sets it.
 *
 * The height is MEASURED, not written down. The band wraps to two lines at a
 * narrow window, grows with the browser's text-size setting, and grows again if
 * a council names a long environment ("Pre-production"), and a stale constant
 * would leave either a pink gap under the band or a menu whose last item is off
 * the bottom of the window. Same reasoning, and the same ResizeObserver, as the
 * measured header height in GridChrome.tsx.
 *
 * `position: fixed` plus a matching `padding-top` on <body>: the band never
 * scrolls away (a warning you can scroll past is a warning for the first screen
 * only), and the document below it starts underneath rather than behind it.
 * ===========================================================================*/

/** What the static web server put on the page before any JavaScript ran. It is
 *  available at the FIRST paint, which the API answer is not — so the band is
 *  never missing during the second or two a cold API takes to answer. */
function fromRuntimeConfig(): EnvironmentAnswer | null {
  const cfg = (window as any).__LGERP__ as { environment?: string; environmentLabel?: string; environmentBanner?: string } | undefined;
  const name = String(cfg?.environment ?? '').trim().toLowerCase();
  if (!name || name === 'production') return null;
  const label = cfg?.environmentLabel || (name.charAt(0).toUpperCase() + name.slice(1));
  return {
    environment: name,
    environmentLabel: label,
    isProduction: false,
    banner: cfg?.environmentBanner || `You are logged into the ${label} environment`,
  };
}

export function EnvironmentBanner() {
  // Start from the runtime config so a non-production install is banded on the
  // very first frame. The API answer replaces it a moment later and is the
  // authority — it is the only one of the two that can see the database stamp.
  const [env, setEnv] = useState<EnvironmentAnswer | null>(fromRuntimeConfig);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    fetchEnvironment().then((answer) => {
      if (!live || !answer) return;
      // An explicit production answer CLEARS the band. That matters: the static
      // server and the API are configured separately, and if the web server was
      // started with a stale test setting, the band would otherwise stay up on a
      // production system and teach everybody to ignore it.
      setEnv(answer.isProduction ? null : answer);
    });
    return () => { live = false; };
  }, []);

  /* Publish the band's real height, and take it back when the band goes.
   *
   * `useLayoutEffect` rather than `useEffect`: the variable has to be set before
   * the browser paints the sidebar underneath, or the menu is drawn a full band
   * too tall for one frame and visibly jumps. */
  useLayoutEffect(() => {
    const root = document.documentElement;
    const el = ref.current;
    if (!env || !el) {
      root.style.removeProperty('--lg-chrome-top');
      document.body.classList.remove('lg-env-band-pad');
      return;
    }
    const apply = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      root.style.setProperty('--lg-chrome-top', `${h}px`);
      // The band is `fixed`, so it is out of the flow and would otherwise cover
      // the first band-height of the page. This is what puts the document back:
      // body.lg-env-band-pad pads the body by --lg-chrome-top (components.css).
      document.body.classList.add('lg-env-band-pad');
    };
    apply();
    // Zoom, a font change, a window narrow enough to wrap the sentence: all of
    // them change the height, and none of them re-render this component.
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null;
    ro?.observe(el);
    window.addEventListener('resize', apply);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', apply);
    };
  }, [env]);

  if (!env) return null;

  return (
    <div
      ref={ref}
      /* An alert, announced. See the header: colour alone communicates nothing
         to a screen reader and nothing to somebody who cannot distinguish it. */
      role="alert"
      aria-live="assertive"
      data-lg-environment={env.environment}
      className="lg-text-white lg-fs-base lg-fw-700 lg-text-center lg-environment-banner__layer"
    >
      {env.banner || `You are logged into the ${env.environmentLabel} environment`}
      {/* The sentence that follows is the reassuring half, and it is the half a
          council actually needs when it is deciding whether it is safe to press
          something: nothing sent from here reaches a resident. */}
      <span className="lg-fw-500 lg-environment-banner__text">
        {' — '}data here is a copy, and no email, text message or alert sent from it will reach a resident.
      </span>
      {env.copyTaken && <span className="lg-fw-500 lg-environment-banner__text">{' '}{env.copyTaken}</span>}
      {/* The one case worth shouting about separately: the server says one thing
          and the database says another, which means somebody has pointed a
          server at the wrong database. Nothing is being sent either way, but
          which of the two is wrong is not something to work out from a log. */}
      {env.databaseStampMismatch && env.mismatchWarning ? (
        <div className="lg-fw-700 lg-mt-1">{env.mismatchWarning}</div>
      ) : null}
    </div>
  );
}
