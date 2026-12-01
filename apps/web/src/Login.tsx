import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { auth, apiReachable, waitForApi } from './api';
import { useDialogForm } from './Dialog';
import { MfaEnrolFlow } from './MfaPanel';
import { PasswordStrength, PasswordVerdict } from './PasswordStrength';
import { CouncilLogo, useCouncilIdentity } from './branding';
import { EnvironmentChip } from './EnvironmentChip';
import { EnvironmentSwitch, carriedUsername } from './EnvironmentSwitch';
import { PasswordInput } from './PasswordInput';
import './styles/screens/batch3.css';
import { LanguagePicker } from './LanguagePicker';

/* -----------------------------------------------------------------------------
 * Where the single-sign-on round trip is remembered.
 *
 * sessionStorage, not localStorage and not a cookie:
 *   * per TAB, so a sign-in started in one window cannot be completed in
 *     another — which is the browser binding the API checks;
 *   * cleared when the tab closes, so nothing is left on a shared counter PC;
 *   * never sent to the identity provider, so it cannot leak through a redirect
 *     or a Referer header;
 *   * no cookie means no cross-origin cookie policy to get wrong between the
 *     staff app and the API, which are frequently on different ports.
 * -------------------------------------------------------------------------- */
const SSO_STATE_KEY = 'lgerp.sso.state';
const SSO_BROWSER_KEY = 'lgerp.sso.browserToken';

/** Full-screen sign-in gate. On success calls onLoggedIn with the user; if the
 *  account must change its password first, shows the change-password step; if a
 *  second factor is owed, shows that step first. */
export function Login({ onLoggedIn }: { onLoggedIn: (user: any) => void }) {
  const [username, setUsername] = useState(() => carriedUsername());
  const [goElsewhere, setGoElsewhere] = useState<(() => void) | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [mustChange, setMustChange] = useState<any | null>(null);
  // A first factor has been proved and a second is owed. `kind` says whether the
  // person has a factor to use or has to set one up first.
  const [challenge, setChallenge] = useState<{ kind: 'verify' | 'enrol'; token: string; displayName?: string; recoveryAvailable?: boolean; requiredBy?: string } | null>(null);
  // Single sign-on, when the council has configured it. Null until we know;
  // { enabled: false } on every install that has not, in which case NOTHING
  // below renders and this screen behaves exactly as it always has.
  const [sso, setSso] = useState<{ enabled: boolean; providerName?: string } | null>(null);
  const [ssoBusy, setSsoBusy] = useState(false);
  const [saml, setSaml] = useState<{ enabled: boolean; providerName?: string } | null>(null);
  const [idp, setIdp] = useState<{ providers: { id: string; protocol: string; label: string }[]; emailFirst: boolean; localAllowed: boolean } | null>(null);
  // 'checking' until we know; 'starting' while the server is still coming up.
  //
  // Start.bat launches the website and the API together, and the website — which
  // serves pre-built files — is ready first. Somebody who types their password
  // into that gap gets a connection failure through no fault of their own, and
  // the honest fix is to show them the server is still starting rather than to
  // let them find out by clicking Sign in three times.
  const [server, setServer] = useState<'checking' | 'starting' | 'ready'>('checking');

  useEffect(() => {
    let live = true;
    (async () => {
      if (await apiReachable()) { if (live) setServer('ready'); return; }
      if (live) setServer('starting');
      const up = await waitForApi(60000);
      if (live) setServer(up ? 'ready' : 'starting');
    })();
    return () => { live = false; };
  }, []);

  /** One place that decides what a successful first factor actually means. Both
   *  the password path and the single-sign-on path return the same three shapes. */
  function handleAuthResult(r: any) {
    setServer('ready');
    if (r?.mfaRequired) { setChallenge({ kind: 'verify', token: r.mfaToken, displayName: r.user?.displayName, recoveryAvailable: r.recoveryAvailable }); return; }
    if (r?.mfaEnrolmentRequired) { setChallenge({ kind: 'enrol', token: r.mfaToken, displayName: r.user?.displayName, requiredBy: r.requiredBy }); return; }
    if (r?.user?.mustChange) { setMustChange(r.user); return; }
    onLoggedIn(r.user);
  }

  // Ask whether this council offers single sign-on, and finish the round trip if
  // we have just come back from the provider.
  useEffect(() => {
    let live = true;
    (async () => {
      // 1. Are we the redirect target? The provider sends the browser back to
      //    the staff app with ?code=&state= (or ?error=).
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      const state = params.get('state');
      const providerError = params.get('error');
      const clearUrl = () => window.history.replaceState({}, document.title, window.location.pathname);

      if (providerError) {
        clearUrl();
        if (live) setErr(params.get('error_description') || `Your identity provider refused the sign-in (${providerError}).`);
      } else if (code && state) {
        const expected = sessionStorage.getItem(SSO_STATE_KEY);
        const browserToken = sessionStorage.getItem(SSO_BROWSER_KEY) || '';
        sessionStorage.removeItem(SSO_STATE_KEY); sessionStorage.removeItem(SSO_BROWSER_KEY);
        clearUrl();
        if (live) setSsoBusy(true);
        try {
          // The state is checked here too, purely so an obviously-wrong return
          // fails instantly with a clear message rather than after a round trip.
          // The check that MATTERS is the server's — this one is a courtesy.
          if (!expected || expected !== state) throw new Error('This sign-in could not be matched to a request from this window. Please try again.');
          const r: any = await auth.ssoCallback(code, state, browserToken);
          if (live) handleAuthResult(r);
        } catch (e: any) {
          if (live) setErr(e.message || String(e));
        } finally { if (live) setSsoBusy(false); }
      }

      // 1b. Back from a SAML identity provider: #saml=<one-minute code>.
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const samlCode = hash.get('saml');
      if (samlCode) {
        window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
        if (live) setSsoBusy(true);
        try { const r: any = await auth.samlComplete(samlCode); if (live) handleAuthResult(r); }
        catch (e: any) { if (live) setErr(e.message || String(e)); }
        finally { if (live) setSsoBusy(false); }
      }

      // 2. Should the buttons be there at all?
      try { const s = await auth.ssoStatus(); if (live) setSso(s); }
      catch { if (live) setSso({ enabled: false }); }
      try { const s = await auth.samlStatus(); if (live) setSaml(s); }
      catch { if (live) setSaml({ enabled: false }); }
      try { const s = await auth.idpStatus(); if (live) setIdp(s); }
      catch { if (live) setIdp(null); }
    })();
    return () => { live = false; };
  }, []);

  async function submit(e: any) {
    e.preventDefault();
    // The test-environment box is ticked: Sign in goes to that system's own page.
    if (goElsewhere) { goElsewhere(); return; }
    /* The guard that used to be the button's `disabled` attribute. See the
     * button itself for why it is now aria-disabled instead: a disabled button
     * is not focusable, so neither the keyboard nor a screen reader could reach
     * the sentence explaining why it will not work. Pressing Enter in either
     * field submits the form without touching the button at all, so the refusal
     * has to live here rather than on the control. */
    if (busy || server === 'starting') return;
    setBusy(true); setErr(null);
    try {
      /* NF09: an email address with no password typed is a request to find
       * where that person signs in. A council domain, or the provider the
       * person last used, sends them straight there. */
      if (idp?.emailFirst && !password && username.includes('@')) {
        const d = await auth.idpDiscover(username.trim());
        if (d.mode === 'redirect' && d.provider) { setBusy(false); await startProvider(d.provider.id); return; }
        setErr(d.mode === 'choose' ? 'Choose how to sign in below.' : 'Enter your password to sign in.');
        return;
      }
      handleAuthResult(await auth.login(username.trim(), password));
    } catch (e: any) { setErr(e.message || 'Sign in failed'); } finally { setBusy(false); }
  }

  async function startSso() {
    // The same guard, for the same reason, as submit(): this button is
    // aria-disabled rather than disabled, so that the sentence saying why it
    // will not work is reachable from the keyboard.
    if (ssoBusy || server === 'starting') return;
    setSsoBusy(true); setErr(null);
    try {
      const r = await auth.ssoStart();
      sessionStorage.setItem(SSO_STATE_KEY, r.state);
      sessionStorage.setItem(SSO_BROWSER_KEY, r.browserToken);
      window.location.assign(r.authorizeUrl);
    } catch (e: any) {
      // A provider that cannot be reached must fail HERE, visibly, with words —
      // not by hanging on a redirect to a host that never answers. The API's
      // outbound calls all carry a timeout for the same reason.
      setErr(e.message || 'Could not start single sign-on.');
      setSsoBusy(false);
    }
  }

  /** NF08: begin a sign-in with any configured provider, the original two included. */
  async function startProvider(id: string) {
    if (ssoBusy || server === 'starting') return;
    setSsoBusy(true); setErr(null);
    try {
      const r = await auth.idpStart(id);
      if (r.kind === 'oidc') {
        sessionStorage.setItem(SSO_STATE_KEY, r.state);
        sessionStorage.setItem(SSO_BROWSER_KEY, r.browserToken);
        window.location.assign(r.authorizeUrl);
      } else window.location.assign(r.redirectUrl);
    } catch (e: any) { setErr(e.message || 'Could not start single sign-on.'); setSsoBusy(false); }
  }

  async function startSaml() {
    if (ssoBusy || server === 'starting') return;
    setSsoBusy(true); setErr(null);
    try { const r = await auth.samlStart(); window.location.assign(r.redirectUrl); }
    catch (e: any) { setErr(e.message || 'Could not start single sign-on.'); setSsoBusy(false); }
  }

  if (mustChange) return <ChangePassword forced user={mustChange} onDone={() => onLoggedIn(mustChange)} />;
  if (challenge) return (
    <SecondFactor
      challenge={challenge}
      onCancel={() => { setChallenge(null); setPassword(''); }}
      onSignedIn={(r) => { if (r?.user?.mustChange) setMustChange(r.user); else onLoggedIn(r?.user); }}
    />
  );

  const waiting = server === 'starting';
  return (
    <Shell>
      <form onSubmit={submit}>
        {/* A REAL htmlFor/id PAIR, not aria-label, and this is the one screen
            where that choice has to be made deliberately.

            The caption is already on the screen, so associating it is the honest
            fix: a screen reader then reads the same word the sighted user is
            reading, and the caption becomes a click target that focuses the box.
            An aria-label would be a second, invisible copy of the same word,
            free to drift away from the visible one and leaving the caption
            un-clickable. aria-label is only right where the design carries no
            visible caption at all, which is why the second-factor box below has
            one and these two do not.

            Why it is written out by hand here when a11y.ts pairs the app's
            ~1,200 sibling labels at runtime: this is the FIRST screen of the
            product, it renders before the rest of the app exists, and its two
            fields are the whole of it. A field whose accessible name depends on
            a MutationObserver pass having already run is a field that announces
            as "edit text" if that pass is ever late, moved or removed, and the
            council's sign-in box is not where anybody should discover that
            (WCAG 4.1.2 Name, Role, Value; 3.3.2 Labels or Instructions). */}
        <div className="lg-field"><label className="lg-label" htmlFor="lg-signin-username">Username or email address</label>
          <input id="lg-signin-username" className="lg-input" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username"
            aria-invalid={err ? true : undefined} aria-describedby="lg-signin-error" />
          {/* The label says BOTH because the server now accepts both. It said
              "Username" while the lookup was on the username column alone, and
              somebody set up with a short username who typed their email
              address got "Incorrect username or password" - true, useless, and
              indistinguishable from a forgotten password. */}
          </div>
        <div className="lg-field"><label className="lg-label" htmlFor="lg-signin-password">Password</label>
          <PasswordInput id="lg-signin-password" className="lg-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password"
            aria-invalid={err ? true : undefined} aria-describedby="lg-signin-error" /></div>
        {/* Test rather than production (11 November). Drawn only when this
            install knows the other environment's address. */}
        <EnvironmentSwitch username={username} onTarget={(g) => setGoElsewhere(() => g)} />
        {/* BOTH REGIONS ARE MOUNTED EMPTY AND WRITTEN INTO, rather than being
            mounted along with their first message.

            A live region is only live once assistive technology is already
            watching it. A node that arrives with its text already inside it is,
            to most screen readers, just new content appearing somewhere on the
            page, and the announcement that the whole mechanism exists for never
            happens. So the two containers are always in the DOM and only their
            contents change, which is also what lets the fields point at the
            error unconditionally: an empty description resolves to no
            description, so there is nothing to switch on and off.

            role="status" for the server-starting news (polite: it interrupts
            nothing) and role="alert" for a refused sign-in (assertive: the
            person is waiting on exactly this answer). */}
        <div id="lg-signin-status" role="status" aria-live="polite">
          {waiting && !err && (
            <div className="lg-hint lg-mb-3" >
              Waiting for the iConciergeCRM server to finish starting, which usually takes a few seconds. You can type your
              details now; Sign in will light up as soon as it’s ready.
            </div>
          )}
        </div>
        <div id="lg-signin-error" role="alert" aria-live="assertive">
          {err && (
            <div className="lg-err lg-mb-3" >
              {err}
              {/* WHAT TO DO NEXT, shown only once something has actually gone
                  wrong, so the sign-in box stays a sign-in box.

                  There is deliberately no "forgot my password" link. A
                  self-service reset needs outbound email that works before
                  anybody has signed in to configure it, and on a council
                  network that is exactly the thing most likely not to be set up
                  yet - so the link would be a dead end at the worst moment. An
                  administrator resets it, in one place, and the reset is
                  recorded against their name. */}
              {/incorrect|deactivated|locked/i.test(String(err)) && (
                <Lead tone="plain" className="lg-login__lead-i1">
                  Your username is usually your email address. If you still cannot get in, ask a system
                  administrator to open <b>Administration &rarr; Users &amp; Roles</b>, find your name, and choose
                  <b> Reset password</b> from the menu at the end of your row. They will give you a temporary
                  password and you will be asked to choose your own as you sign in.
                </Lead>
              )}
            </div>
          )}
        </div>
        {/* aria-disabled, NOT disabled, while the server is still starting.

            `disabled` takes the button out of the tab order, so the one control
            on the screen goes missing and the sentence above explaining why is
            unreachable by keyboard: the person is left pressing Tab through two
            text boxes and nothing else, with no way to find out what is wrong.
            aria-disabled announces "Sign in, dimmed" and keeps it reachable, and
            aria-describedby ties it to the live region that says why. The press
            itself is refused in submit(), which is where Enter in a text box
            lands too. It also keeps focus ON the button across a failed sign-in
            (a disabled button drops focus to the document, which is how a
            keyboard user ends up back at the top of the page). */}
        <button
          type="submit"
          aria-disabled={busy || waiting || undefined}
          aria-describedby="lg-signin-status"
          className={`lg-btn lg-w-full lg-fs-lg lg-login__button-i4 ${((waiting || busy)) ? 'lg-login__button-i4--v1a' : ''}`}
        >
          {busy ? 'Signing in…' : waiting ? 'Waiting for the server…' : 'Sign in'}
        </button>
      </form>
      {/* Rendered only where a council has configured an identity provider.
          Everywhere else this is not in the DOM at all. */}
      {sso?.enabled && (
        <>
          <div className="lg-flex lg-items-center lg-gap-3 lg-text-muted lg-fs-sm lg-login__box">
            <div className="lg-flex-1 lg-login__box-2" /> or <div className="lg-flex-1 lg-login__box-2" />
          </div>
          <button
            type="button"
            className={`lg-btn--ghost lg-w-full lg-fs-lg lg-login__button-i4 ${((ssoBusy || waiting)) ? 'lg-login__button-i5--v1a' : ''}`}
            aria-disabled={ssoBusy || waiting || undefined}
            aria-describedby="lg-signin-status"
            onClick={startSso}
          >
            {ssoBusy ? 'Contacting your provider…' : `Sign in with ${sso.providerName || 'single sign-on'}`}
          </button>
        </>
      )}
      {saml?.enabled && (
        <>
          {!sso?.enabled && <div className="lg-flex lg-items-center lg-gap-3 lg-text-muted lg-fs-sm lg-login__box">
            <div className="lg-flex-1 lg-login__box-2" /> or <div className="lg-flex-1 lg-login__box-2" />
          </div>}
          <button
            type="button"
            className={`lg-btn--ghost lg-w-full lg-fs-lg lg-login__button-i4 ${(sso?.enabled) ? 'lg-login__button-i6--v1a' : 'lg-login__button-i6--v1b'} ${((ssoBusy || waiting)) ? 'lg-login__button-i6--v2a' : ''}`}
            aria-disabled={ssoBusy || waiting || undefined}
            aria-describedby="lg-signin-status"
            onClick={startSaml}
          >
            {ssoBusy ? 'Contacting your provider…' : `Sign in with ${saml.providerName || 'SAML single sign-on'}`}
          </button>
        </>
      )}
      {/* NF08: the further identity providers a council has added, each its own button. */}
      {(idp?.providers || []).filter((p) => p.id !== 'oidc' && p.id !== 'saml').map((p) => (
        <button
          key={p.id}
          type="button"
          className={`lg-btn--ghost lg-w-full lg-fs-lg lg-login__button-i4 lg-login__button-i6--v1a ${((ssoBusy || waiting)) ? 'lg-login__button-i6--v2a' : ''}`}
          aria-disabled={ssoBusy || waiting || undefined}
          aria-describedby="lg-signin-status"
          onClick={() => startProvider(p.id)}
        >
          {ssoBusy ? 'Contacting your provider…' : p.label}
        </button>
      ))}
      {idp?.emailFirst && <p className="lg-text-muted lg-fs-sm lg-mt-2">Enter your work email and press Sign in with the password left empty to be taken to your organisation's sign-in.</p>}
    </Shell>
  );
}

/**
 * The second step of a two-factor sign-in. The person holds a short-lived
 * challenge, not a session — nothing in the API answers to it except the
 * second-factor routes, so an abandoned screen here is not an abandoned session.
 */
function SecondFactor({
  challenge, onSignedIn, onCancel,
}: {
  challenge: { kind: 'verify' | 'enrol'; token: string; displayName?: string; recoveryAvailable?: boolean; requiredBy?: string };
  onSignedIn: (r: any) => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [useRecovery, setUseRecovery] = useState(false);

  const form = useDialogForm();
  async function verify() {
    setBusy(true); setErr(null);
    try { onSignedIn(await auth.mfaVerify(challenge.token, code.trim())); }
    catch (e: any) { setErr(e.message || 'That code is not right.'); setCode(''); } finally { setBusy(false); }
  }
  /* THE ONE PLACE THIS FORM'S VALIDATION LIVES, and it has to go through the
     form's OWN press handler rather than beside it, because this is a real
     <form>: the officer types six digits and presses Enter. Keeping the button a
     `submit` is what makes Enter work, so the submit handler calls the handler
     `saveButton()` built — the same refusal, the same sentence, the same cursor
     move — instead of a second copy of the rule. */
  const press = form.saveButton(verify, { busy });
  function submit(e: any) { e.preventDefault(); press.onClick(); }

  if (challenge.kind === 'enrol') return (
    <Shell title="Set up your authenticator">
      <div className="lg-hint lg-mb-3" >
        {challenge.displayName ? `${challenge.displayName}, this ` : 'This '}council requires a second step at sign-in
        {challenge.requiredBy ? ` (${challenge.requiredBy})` : ''}. It takes about a minute and only has to be done once.
      </div>
      <MfaEnrolFlow
        start={() => auth.mfaEnrolStart(challenge.token)}
        completeEnrolment={(c) => auth.mfaEnrolComplete(challenge.token, c) as any}
        onCancel={onCancel}
        onDone={(r) => onSignedIn(r)}
      />
    </Shell>
  );

  return (
    <Shell title="Two-step sign-in">
      <form onSubmit={submit}>
        <div className="lg-hint lg-mb-3" >
          {challenge.displayName ? `Welcome back, ${challenge.displayName}. ` : ''}
          {useRecovery ? 'Enter one of the recovery codes you saved when you set this up.' : 'Enter the 6-digit code from your authenticator app.'}
        </div>
        <div className="lg-field">
          <input
            className={`lg-input lg-text-center lg-login__second-factor-input ${(useRecovery) ? 'lg-login__input-i2--v1a' : 'lg-login__input-i2--v1b'}`}
            value={code}
            onChange={(e) => setCode(useRecovery ? e.target.value : e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
            inputMode={useRecovery ? 'text' : 'numeric'}
            autoComplete="one-time-code"
            // The second-factor box had no <label>, no aria-label and no title:
            // a screen reader announced "edit, blank" on the one field standing
            // between the officer and their day's work (WCAG 4.1.2, Level A).
            aria-label={useRecovery ? 'Recovery code' : 'Six-digit code from your authenticator app'}
            autoFocus
            {...form.require('code', useRecovery ? 'Recovery code' : 'The code from your authenticator app', code)}
            aria-invalid={err || form.invalid.includes('code') ? true : undefined}
            aria-describedby={`lg-mfa-error ${form.errorId}`}
          />
        </div>
        {/* Mounted empty and written into, like the sign-in screen's. A region
            that arrives already holding its message was not being watched a
            moment before, so there is no change for a screen reader to notice
            and "That code is not right" is never read out. The field points at
            it unconditionally: an empty description is no description. */}
        <div id="lg-mfa-error" role="alert" aria-live="assertive">
          {err && <div className="lg-err lg-mb-3" >{err}</div>}
        </div>
        {form.banner}
        {form.whyDisabled}
        {/* The button keeps `saveButton()`'s accessible description — the line
            that names what is still needed — even though it does not take its
            onClick, because the form's submit handler calls that instead. */}
        <button type="submit" aria-describedby={press['aria-describedby']} className="lg-btn lg-w-full lg-fs-lg lg-login__second-factor-btn" disabled={busy}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
        <div className="lg-flex lg-justify-between lg-mt-3">
          <button type="button" className="lg-btn--ghost lg-fs-md lg-login__second-factor-btn-2" onClick={onCancel}>Back</button>
          {challenge.recoveryAvailable && (
            <button type="button" className="lg-btn--ghost lg-fs-md lg-login__second-factor-btn-2" onClick={() => { setUseRecovery((v) => !v); setCode(''); setErr(null); }}>
              {useRecovery ? 'Use my authenticator app' : 'I don’t have my phone'}
            </button>
          )}
        </div>
      </form>
    </Shell>
  );
}

/**
 * The one account whose password is printed in the documentation.
 *
 * Hard-coded here for the same reason it is hard-coded in the API's own go-live
 * check (`WHERE u.username = 'gloria'` in migration.readiness.ts) and in the two
 * database files that decide its password flag, seed 0082 and migration 0250:
 * it is not a council's data, it is a constant of the product, like the DEMO
 * council code. A council cannot rename it into existence and cannot rename it
 * away.
 */
const PUBLISHED_USERNAME = 'gloria';

export function ChangePassword({ forced, user, onDone, onCancel }: { forced?: boolean; user?: any; onDone: () => void; onCancel?: () => void }) {
  const [oldPassword, setOld] = useState('');
  const [newPassword, setNew] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<PasswordVerdict | null>(null);
  async function submit(e: any) {
    e.preventDefault(); setErr(null);
    /*
     * The length rule used to live here as `< 5`, hard-coded, alongside a
     * different `< 5` on the server and a `< 6` for residents. Now the check
     * in front of the person is the server's own verdict on this exact
     * password, so the two cannot disagree — and the SERVER is still the one
     * that decides: this only saves a round trip and gives a better sentence.
     */
    if (verdict && !verdict.ok) { setErr(verdict.message || 'Choose a different password.'); return; }
    if (newPassword !== confirm) { setErr('The new passwords do not match'); return; }
    setBusy(true);
    try { await auth.changePassword(oldPassword, newPassword); onDone(); }
    catch (e: any) { setErr(e.message || 'Could not change password'); } finally { setBusy(false); }
  }
  const body = (
    <form onSubmit={submit}>
      {/* WHY THIS SCREEN IS IN FRONT OF YOU, AND IT IS NOT THE SAME REASON EVERY
          TIME. There are two ways to arrive here with `forced` set and they
          need different sentences.

          Most people arrive because an administrator created their account or
          reset their password, handed them a temporary one, and the second
          sentence below is exactly right for them.

          The first sign-in on a council's own system is not that. It is the
          `gloria` account, using the password printed in this product's README
          and installation guide, and the server has just refused every other
          route with "You must change your password before you can use the
          system." Told nothing more, that reads as a broken install or an
          expired password on a system nobody has used yet, and the honest
          reaction is to go looking for a fault that is not there. So the
          published credential gets its own explanation, and only one of the two
          is ever shown. */}
      {forced && (user?.username === PUBLISHED_USERNAME ? (
        <div className="lg-hint lg-mb-3" >
          Welcome{user?.displayName ? `, ${user.displayName}` : ''}. Nothing is wrong and nothing has expired.
          This is the sign-in published in the iConciergeCRM documentation, so the password you have just used is public
          knowledge, and it is allowed no further than this screen. Choose one of your own and the rest of the
          system opens up. It cannot be the published password again.
        </div>
      ) : (
        <div className="lg-hint lg-mb-3" >
          Welcome{user?.displayName ? `, ${user.displayName}` : ''}. Please choose a new password before continuing.
        </div>
      ))}
      {/* An account whose password predates the current rules is told why it is
          being asked, once, as a sentence rather than as a refusal. */}
      {user?.passwordPredatesPolicy && !forced && (
        <div className="lg-hint lg-mb-3" >
          This password was set before the council's current password rules. Choosing a new one now brings it up to date.
        </div>
      )}
      <div className="lg-field"><label className="lg-label" htmlFor="lg-pw-old">Current password</label><PasswordInput id="lg-pw-old" className="lg-input" type="password" value={oldPassword} onChange={(e) => setOld(e.target.value)} autoComplete="current-password" autoFocus /></div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="lg-pw-new">New password</label>
        <PasswordInput id="lg-pw-new" className="lg-input" type="password" value={newPassword} onChange={(e) => setNew(e.target.value)} autoComplete="new-password" aria-describedby="lg-pw-strength" />
        <div id="lg-pw-strength">
          <PasswordStrength password={newPassword} identifiers={[user?.username, user?.displayName]} onVerdict={setVerdict} />
        </div>
      </div>
      <div className="lg-field"><label className="lg-label" htmlFor="lg-pw-confirm">Confirm new password</label><PasswordInput id="lg-pw-confirm" className="lg-input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" /></div>
      {/* Mounted empty and written into. Every refusal on this screen is one
          the person has to act on ("The new passwords do not match"), and a
          region that mounts with its first message is not announced. */}
      <div role="alert" aria-live="assertive">
        {err && <div className="lg-err lg-mb-3" >{err}</div>}
      </div>
      <div className="lg-flex lg-gap-3">
        {onCancel && <button type="button" className="lg-btn--ghost lg-flex-1" onClick={onCancel}>Cancel</button>}
        <button className="lg-btn lg-flex-1 lg-login__second-factor-btn" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
      </div>
    </form>
  );
  return forced ? <Shell title="Change your password">{body}</Shell> : body;
}

function Shell({ children, title }: { children: any; title?: string }) {
  const councilId = useCouncilIdentity();
  return (
    <div className="lg-flex lg-items-center lg-justify-center lg-login__shell-box">
      <div className="lg-login__shell-box-2">
        {/* The panel a council's staff see before they see anything else.
            It said "LGERP", which is the supplier's name for the product and a
            word nobody at the council uses; it now says the council's own name,
            from brand.json, and falls back to the product name when a council
            has not set one. A logo is drawn above it when one is configured —
            and when one is not, this is exactly what it drew before. The
            letter-spacing only suits a five-letter acronym, so a real council
            name gets none. */}
        {/* Build 39 (Changes for Claude version 9): the logo centred across the panel and drawn
            larger, on a white plate so a logo made for a white page stays visible on the council
            colour, and the council's name centred under it. */}
        <div className="lg-text-white lg-login__shell-box-3 lg-login__brand--centred">
          {councilId.logoUrl && <div className="lg-login__logo-plate"><CouncilLogo height={72} /></div>}
          {/* ---- The one heading on the sign-in screen ----------------------
              The heading fix that ran across all 273 signed-in screens went into
              ScreenTitleBar, which this screen does not use — so the first page
              of the product, the one every member of staff meets before anything
              else, still exposed no heading of any level and no landmark.
              Measured on the running build: 22 nodes in the accessibility tree
              and not a heading among them. */}
          <h1 className={`lg-m-0 lg-fw-700 lg-login__shell-heading ${(councilId.name === 'iConciergeCRM') ? 'lg-login__h1-i3--v1a' : 'lg-login__h1-i3--v1b'}`} translate="no">{councilId.name}</h1>
          <div className="lg-fs-md lg-mt-1 lg-login__shell-tone">{title || 'Local Government ERP — staff sign in'}</div>
          {/* WHICH SYSTEM YOU ARE ABOUT TO SIGN IN TO.
              Signing in is the single most common moment for somebody to be in
              the wrong window, because it is the moment they have two of them
              open and are choosing between them. The pink band already covers
              this page for a NON-production install (it sits outside the auth
              gate, see App.tsx); the chip is what makes the production case a
              statement rather than an absence, and it is the same component the
              sidebar carries, so the two cannot say different things. */}
          <EnvironmentChip className="lg-mt-3" />
          {/* 22: read the sign-in screen in your own language. */}
          <LanguagePicker className="lg-mt-3" />
        </div>
        {/* The form is the whole of this page's content, so it is `main`. With
            no landmark at all there was nothing for a screen reader's landmark
            list to offer and no way past the brand panel above. */}
        <main className="lg-p-6">{children}</main>
      </div>
    </div>
  );
}
