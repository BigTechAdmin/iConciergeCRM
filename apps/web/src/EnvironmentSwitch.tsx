import { useEffect, useState } from 'react';
import { fetchEnvironment, type EnvironmentAnswer } from './api';

/* =============================================================================
 * SIGN IN TO TEST RATHER THAN PRODUCTION (11 November, Changes for Claude v1:
 * "The login screen should have a tickbox option to allow a user to login to
 * test rather than production and the labelling for the environment should
 * show the correct environment based on the test tick option ... a clear
 * visual indicator demonstrating what environment the user is currently logged
 * into. Also an alert when logging in to the test environment").
 *
 * Production and test are separate systems with separate databases, so the
 * tick does not change which database THIS sign-in box checks a password
 * against: that would be a production page quietly signing people in
 * somewhere else. What the tick does is take the officer to the test system's
 * own sign-in page (its address is in the server's configuration), with their
 * username carried across and never their password. The test page arrives with
 * the box already ticked, labelled TEST, and unticking it goes back.
 *
 * Nothing configured means nothing drawn: an install that knows no other
 * environment shows no box at all rather than a box that cannot work.
 * ===========================================================================*/
export function EnvironmentSwitch({ username, onTarget }: { username: string; onTarget?: (go: (() => void) | null) => void }) {
  const [env, setEnv] = useState<EnvironmentAnswer | null>(null);
  const [wantOther, setWantOther] = useState(false);
  useEffect(() => { fetchEnvironment().then(setEnv); }, []);
  /* While the box asks for the other environment, Sign in goes there too, so
     pressing the big button cannot quietly sign the officer in to this one. */
  useEffect(() => {
    if (!onTarget || !env) return;
    const others = env.switchTo || [];
    const target = env.isProduction ? others.find((o) => o.environment === 'test') : others.find((o) => o.environment === 'production');
    // Ticked with no test system to go to: Sign in stays put (the panel says why) rather than signing in to production.
    onTarget(wantOther ? (target ? () => goTo(target.url, username) : () => { /* explained in the panel */ }) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantOther, env, username]);
  if (!env) return null;
  const others = env.switchTo || [];
  const here = String(env.environment || 'production').toLowerCase();
  const test = others.find((o) => o.environment === 'test');
  const prod = others.find((o) => o.environment === 'production');
  const go = (url: string) => goTo(url, username);

  if (env.isProduction) {
    /* ALWAYS OFFERED ON PRODUCTION (11 November, second pass: the box was only
       drawn once a test address was configured, so on a system without one it
       simply was not there). With no test system set up yet, ticking it says
       so and says what is needed, rather than leaving the officer wondering
       where the option went. */
    if (!test) {
      return (
        <div className="lg-env-switch">
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md">
            <input type="checkbox" checked={wantOther} onChange={(e) => setWantOther(e.target.checked)} />
            <span>Sign in to the <strong>test</strong> environment instead (for council testing)</span>
          </label>
          {wantOther && (
            <div className="lg-env-switch__panel lg-env-switch__panel--test" role="alert">
              <div className="lg-fw-700">A test environment has not been set up for this system yet.</div>
              <div className="lg-fs-md lg-mt-1">Test is a separate copy of the system, with its own web address and its own database, so changes there never touch the live system. Once your IT team has set one up and entered its address in this server&rsquo;s settings (LGERP_TEST_STAFF_URL), ticking this box takes you straight to it. Until then, untick the box to sign in here.</div>
            </div>
          )}
        </div>
      );
    }
    return (
      <div className="lg-env-switch">
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md">
          <input type="checkbox" checked={wantOther} onChange={(e) => setWantOther(e.target.checked)} />
          <span>Sign in to the <strong>test</strong> environment instead (for council testing)</span>
        </label>
        {wantOther && (
          <div className="lg-env-switch__panel lg-env-switch__panel--test" role="alert">
            <div className="lg-fw-700">You are about to leave PRODUCTION for the TEST environment.</div>
            <div className="lg-fs-md lg-mt-1">Test is a separate copy for council testing. What you do there does not change the live system, and it sends no email, text messages or payments. You will sign in again on the test page, with the same username.</div>
            <button type="button" className="lg-btn lg-mt-2" onClick={() => go(test.url)}>Go to the test environment</button>
          </div>
        )}
      </div>
    );
  }
  // On test or training: the box is drawn ticked, so the label agrees with where the officer is.
  const label = env.environmentLabel || here;
  return (
    <div className="lg-env-switch">
      <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md">
        <input type="checkbox" checked={!wantOther} disabled={!prod} onChange={(e) => setWantOther(!e.target.checked)} />
        <span>Signing in to the <strong>{String(label).toLowerCase()}</strong> environment</span>
      </label>
      <div className="lg-env-switch__panel lg-env-switch__panel--test">
        <div className="lg-fw-700">This is the {String(label).toUpperCase()} environment, not the live system.</div>
        <div className="lg-fs-md lg-mt-1">Changes here do not affect production, and nothing is sent to residents: no email, text messages or payments.</div>
        {wantOther && prod && <button type="button" className="lg-btn lg-mt-2" onClick={() => go(prod.url)}>Go to production instead</button>}
      </div>
    </div>
  );
}

function goTo(url: string, username: string) {
  const u = new URL(url, window.location.href);
  if (username.trim()) u.searchParams.set('user', username.trim());
  window.location.assign(u.toString());
}

/** The username carried across from the other environment's sign-in page, if any. */
export function carriedUsername(): string {
  try { return new URLSearchParams(window.location.search).get('user')?.slice(0, 200) || ''; } catch { return ''; }
}

/* THE ALERT ON ARRIVAL IN A NON-PRODUCTION SYSTEM. Shown once per sign-in, after
   the officer is in, so it is the first thing they read in the test system. */
export function EnvironmentArrivalAlert({ userId }: { userId?: string | null }) {
  const [env, setEnv] = useState<EnvironmentAnswer | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    fetchEnvironment().then((e) => {
      if (!e || e.isProduction) return;
      const key = `lg-env-ack:${e.environment}:${userId || ''}`;
      try { if (sessionStorage.getItem(key)) return; } catch { /* storage blocked: show it */ }
      setEnv(e); setOpen(true);
    });
  }, [userId]);
  if (!open || !env) return null;
  const ok = () => { try { sessionStorage.setItem(`lg-env-ack:${env.environment}:${userId || ''}`, '1'); } catch { /* fine */ } setOpen(false); };
  return (
    <div className="lg-env-arrival" role="alertdialog" aria-modal="true" aria-labelledby="lg-env-arrival-h" aria-describedby="lg-env-arrival-b">
      <div className="lg-env-arrival__box">
        <h2 id="lg-env-arrival-h" className="lg-m-0 lg-fs-xl">You are signed in to the {String(env.environmentLabel || env.environment).toUpperCase()} environment</h2>
        <p id="lg-env-arrival-b" className="lg-fs-md">
          This is not the live system. Anything you change here stays here, and nothing is sent to residents: no email, text
          messages, push alerts or payments. The coloured band across the top of every screen shows you are in {String(env.environmentLabel || env.environment).toLowerCase()}.
        </p>
        <button type="button" className="lg-btn" autoFocus onClick={ok}>I understand</button>
      </div>
    </div>
  );
}
