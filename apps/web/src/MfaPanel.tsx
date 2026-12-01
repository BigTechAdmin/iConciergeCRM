import { useEffect, useState } from 'react';
import { auth } from './api';
import { MUT } from './ui';
import { useDialogForm, RequiredMark } from './Dialog';
import './styles/screens/batch1.css';

/* =============================================================================
 * Multi-factor authentication — the screens.
 *
 * Two callers, one flow. Enrolment happens either
 *   * while signed in (Administration → System Users → My Security), or
 *   * at the sign-in gate, when a council requires a second factor with no
 *     grace period and the person does not have one yet — at which point they
 *     hold a first-factor challenge, not a session.
 * The steps are identical, so the flow takes its two API calls as props rather
 * than knowing which situation it is in.
 * ===========================================================================*/

interface EnrolStart { secret: string; otpauthUri: string; qrDataUrl: string; digits: number; period: number }

export function MfaEnrolFlow({
  start, completeEnrolment, onDone, onCancel, intro,
}: {
  start: () => Promise<EnrolStart>;
  /* NAMED `completeEnrolment` RATHER THAN `confirm`.
     It is the API call that finishes enrolling an authenticator, and it never
     had anything to do with a dialog. But `confirm` is the name of the browser
     dialog this product bans from every screen, and the ratchet that keeps it
     banned counts a bare `confirm(` call: this prop was the one remaining
     match in the whole staff app, so the ban could not be measured as closed
     while a correct line was being counted as a breach. The name says what it
     does, and the count now means what it says. */
  completeEnrolment: (code: string) => Promise<{ recoveryCodes: string[] }>;
  onDone: (result: any) => void;
  onCancel?: () => void;
  intro?: string;
}) {
  const [setup, setSetup] = useState<EnrolStart | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [result, setResult] = useState<any>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    start().then((s) => { if (live) setSetup(s); }).catch((e: any) => { if (live) setErr(e.message || String(e)); });
    return () => { live = false; };
  }, []);

  async function submit(e: any) {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      const r: any = await completeEnrolment(code.replace(/\s/g, ''));
      setCodes(r.recoveryCodes || []);
      setResult(r);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  // ---- Step 3: the recovery codes, shown once and only once -----------------
  if (codes) return (
    <div>
      <div className="lg-banner lg-mb-3" role="status">
        <b>Multi-factor authentication is now on.</b> Save these recovery codes somewhere safe — each one signs you
        in exactly once if you lose your phone. <b>They will not be shown again.</b>
      </div>
      <div className="lg-grid lg-gap-2 lg-fs-lg lg-p-4 lg-mb-3 lg-mfa-panel__box-bg-grey-50-7-bordered lg-mfa-panel__div-i1">
        {codes.map((c) => <div key={c}>{c}</div>)}
      </div>
      <div className="lg-flex lg-gap-3">
        <button type="button" className="lg-btn--ghost" onClick={() => { try { navigator.clipboard.writeText(codes.join('\n')); } catch { /* clipboard is a nicety */ } }}>Copy codes</button>
        <button type="button" className="lg-btn--ghost" onClick={() => window.print()}>Print</button>
        <button type="button" className="lg-btn lg-flex-1" onClick={() => onDone(result)}>I have saved them — continue</button>
      </div>
    </div>
  );

  // ---- Steps 1 & 2: scan, then prove it works -------------------------------
  return (
    <form onSubmit={submit}>
      {intro && <div className="lg-hint lg-mb-3" >{intro}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!setup ? <div className="lg-text-muted">Preparing…</div> : (<>
        <div className="lg-hint lg-mb-3" >
          1. Open your authenticator app (Microsoft Authenticator, Google Authenticator, 1Password …) and scan this code.
        </div>
        <div className="lg-text-center lg-mb-3">
          <img src={setup.qrDataUrl} alt="Authenticator setup QR code" className="lg-mfa-panel__img-w200-h200" />
        </div>
        <div className="lg-hint lg-mb-3" >
          Can’t scan it?{' '}
          <button type="button" className="lg-btn--ghost lg-fs-sm lg-mfa-panel__btn-padded" onClick={() => setShowSecret((v) => !v)}>
            {showSecret ? 'Hide' : 'Show'} the setup key
          </button>
          {showSecret && <div className="lg-fs-base lg-mt-2 lg-mfa-panel__box-inherit-font-break">{setup.secret}</div>}
        </div>
        <div className="lg-field">
          <label className="lg-label">2. Enter the {setup.digits}-digit code your app is showing</label>
          <input
            className="lg-input lg-fs-2xl lg-text-center lg-mfa-panel__input-inherit-font-tracked"
            value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, '').slice(0, setup.digits))}
            inputMode="numeric" autoComplete="one-time-code" autoFocus
          />
          <div className="lg-hint">The code changes every {setup.period} seconds. Nothing is switched on until this works.</div>
        </div>
        <div className="lg-flex lg-gap-3">
          {onCancel && <button type="button" className="lg-btn--ghost lg-flex-1" onClick={onCancel}>Cancel</button>}
          <button className="lg-btn lg-flex-1" disabled={busy || code.length !== setup.digits}>{busy ? 'Checking…' : 'Turn on'}</button>
        </div>
      </>)}
    </form>
  );
}

/**
 * "My Security" — the signed-in person's own second factor. Lives as a tab in
 * Administration → System Users so it needs no new navigation entry.
 */
export function MyMfaPanel() {
  const [status, setStatus] = useState<any>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [code, setCode] = useState('');
  const form = useDialogForm();
  const [mode, setMode] = useState<'idle' | 'disable' | 'regenerate'>('idle');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => auth.mfaStatus().then(setStatus).catch((e: any) => setErr(e.message || String(e)));
  useEffect(() => { load(); }, []);

  async function act() {
    setBusy(true); setErr(null);
    try {
      if (mode === 'disable') { await auth.mfaDisable(code); setMsg('Multi-factor authentication is off.'); }
      else { const r: any = await auth.mfaNewRecoveryCodes(code); setCodes(r.recoveryCodes || []); setMsg('New recovery codes issued — the old ones no longer work.'); }
      setMode('idle'); setCode(''); load();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  if (enrolling) return (
    <div className="lg-mfa-panel__box-max-w420">
      <div className="lg-group-head lg-mt-0" >Set up multi-factor authentication</div>
      <MfaEnrolFlow
        start={() => auth.mfaEnrol()}
        completeEnrolment={(c) => auth.mfaConfirm(c)}
        onCancel={() => setEnrolling(false)}
        onDone={() => { setEnrolling(false); setMsg('Multi-factor authentication is on.'); load(); }}
      />
    </div>
  );

  return (
    <div className="lg-mfa-panel__box-max-w560">
      <div className="lg-group-head lg-mt-0 lg-mb-2" >My security</div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {codes && (
        <div className="lg-mb-3">
          <div className="lg-hint lg-mb-2" >Your new recovery codes — save them now, they will not be shown again.</div>
          <div className="lg-grid lg-gap-2 lg-fs-lg lg-p-4 lg-mfa-panel__box-bg-grey-50-7-bordered lg-mfa-panel__div-i1">
            {codes.map((c) => <div key={c}>{c}</div>)}
          </div>
        </div>
      )}
      {!status ? <div className="lg-text-muted">Loading…</div> : (<>
        <div className="lg-mb-3 lg-mfa-panel__box-rule-top-rule-bottom">
          <div className="lg-fs-base">
            <b>Authenticator app: </b>
            {status.enabled
              ? <span className="lg-fw-600 lg-mfa-panel__text-green-750">On</span>
              : <span className="lg-text-danger">Off</span>}
            {status.enabled && <span className="lg-text-muted"> · {status.recoveryCodesRemaining} recovery code{status.recoveryCodesRemaining === 1 ? '' : 's'} left</span>}
          </div>
          {status.required && (
            <div className="lg-hint lg-mt-1" >
              Required by {status.requiredBy}.{!status.enabled && status.graceUntil ? ` Please set it up by ${status.graceUntil}.` : ''}
            </div>
          )}
        </div>
        {!status.enabled && <button className="lg-btn" onClick={() => setEnrolling(true)}>Set up an authenticator app</button>}
        {status.enabled && mode === 'idle' && (
          <div className="lg-flex lg-gap-3 lg-wrap">
            <button className="lg-btn--ghost" onClick={() => { setMode('regenerate'); setCodes(null); }}>New recovery codes</button>
            {!status.required && <button className="lg-btn--ghost" onClick={() => setMode('disable')}>Turn off</button>}
            {status.required && <div className="lg-hint">It can’t be turned off here — ask an administrator if you need it reset.</div>}
          </div>
        )}
        {status.enabled && mode !== 'idle' && (
          <div className="lg-mfa-panel__box-max-w320">
            {form.banner}
            <div className="lg-field">
              <label className="lg-label" htmlFor={form.id('code')}>{mode === 'disable' ? 'Enter a current code (or a recovery code) to turn it off' : 'Enter a current code from your app'}<RequiredMark /></label>
              <input {...form.require('code', mode === 'disable' ? 'A current code (or a recovery code)' : 'A current code from your app', code)} className="lg-input lg-mfa-panel__input-inherit-font" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
            </div>
            <div className="lg-flex lg-gap-3">
              <button className="lg-btn--ghost" onClick={() => { setMode('idle'); setCode(''); }}>Cancel</button>
              {form.whyDisabled}
              <button {...form.saveButton(act, { busy })} className="lg-btn">{busy ? 'Checking…' : mode === 'disable' ? 'Turn off' : 'Issue new codes'}</button>
            </div>
          </div>
        )}
      </>)}
    </div>
  );
}
