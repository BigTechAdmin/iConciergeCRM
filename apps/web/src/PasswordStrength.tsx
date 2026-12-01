import { useEffect, useRef, useState } from 'react';
import { auth } from './api';
import { cssVars, cssPx } from './ui';
import './styles/screens/batch5.css';

/* -----------------------------------------------------------------------------
 * The password strength indicator, shared by the staff sign-in screen's
 * change-password step and by System Users.
 *
 * TWO DESIGN DECISIONS, BOTH DELIBERATE.
 *
 * 1. THE SERVER SCORES IT, NOT THIS FILE. The obvious implementation is a
 *    regular expression or two here in the browser, and it is the wrong one:
 *    the rules would then exist twice and would drift, and the moment they
 *    drifted this meter would say "Strong" about a password the server was
 *    about to refuse. A meter that lies is worse than no meter, because it
 *    teaches people to ignore it. So the same code that decides whether a
 *    password may be SET is the code that scores it, reached through
 *    `POST /api/auth/password-check`, debounced.
 *
 *    That does mean a password-in-progress crosses the network. It crosses the
 *    same TLS connection, to the same process, that the real password is about
 *    to cross a second later — so it discloses nothing that was not about to be
 *    disclosed anyway — and the endpoint stores nothing and logs nothing.
 *
 * 2. IT HELPS RATHER THAN NAGS. The rules are shown BEFORE anybody types, so
 *    nobody discovers them by being refused. The hint under the bar is always a
 *    suggestion and never a demand, and once the answer is good it says nothing
 *    at all — a meter that keeps talking after "Strong" is what makes people
 *    stop at the shortest thing that gets past it. There is no red until the
 *    person has typed enough to be worth commenting on.
 * -------------------------------------------------------------------------- */

export interface PasswordVerdict {
  ok: boolean;
  reasons: string[];
  message: string | null;
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  hint: string;
}
export interface PasswordPolicy {
  minLength: number;
  maxLength: number;
  commonPasswordsBlocked: number;
  rules: string[];
  notRequired: string[];
}

/** Colour per score. Deliberately only two "bad" steps and two "good" ones —
 *  a five-colour gradient invites people to aim for the first green. */
const BAR = ['var(--lg-grey-200)', 'var(--lg-red-450)', 'var(--lg-orange-450)', 'var(--lg-green-600-4)', 'var(--lg-green-650-2)'];

/** Fetch the council's rules once. Exposed on its own because a screen that only
 *  needs the minimum length (System Users' reset-password drawer) should not
 *  have to mount a whole meter to learn it. */
export function usePasswordPolicy(): PasswordPolicy | null {
  const [policy, setPolicy] = useState<PasswordPolicy | null>(null);
  useEffect(() => {
    let live = true;
    auth.passwordCheck()
      .then((r: any) => { if (live) setPolicy(r?.policy ?? null); })
      // A council mid-upgrade, or an API still starting: the form still works,
      // the server is still authoritative, and the person simply gets the
      // server's sentence at Save instead of guidance while typing.
      .catch(() => undefined);
    return () => { live = false; };
  }, []);
  return policy;
}

export function PasswordStrength({
  password, identifiers = [], onVerdict, showRules = true,
}: {
  password: string;
  /** The person's own username, email and display name, so "not your own name"
   *  is checked while they type rather than only at Save. */
  identifiers?: (string | null | undefined)[];
  onVerdict?: (v: PasswordVerdict | null) => void;
  showRules?: boolean;
}) {
  const [policy, setPolicy] = useState<PasswordPolicy | null>(null);
  const [verdict, setVerdict] = useState<PasswordVerdict | null>(null);
  // Ignore a reply that arrives after a newer one — typing is faster than a
  // round trip, and out-of-order responses would make the bar jump backwards.
  const seq = useRef(0);

  useEffect(() => {
    if (!password) { setVerdict(null); onVerdict?.(null); return; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      auth.passwordCheck(password, identifiers.filter((x): x is string => !!x))
        .then((r: any) => {
          if (mine !== seq.current) return;
          if (r?.policy) setPolicy(r.policy);
          setVerdict(r?.strength ?? null);
          onVerdict?.(r?.strength ?? null);
        })
        // DELIBERATE: live guidance while typing. A dropped check leaves the
        // last verdict alone and the SERVER still decides at Save, so nothing
        // here can let a password through that the policy would refuse.
        .catch(() => undefined);
    }, 300);
    return () => clearTimeout(t);
    // `identifiers` is a fresh array on every render, so it is deliberately not
    // a dependency — including it would restart the timer on every keystroke of
    // any other field on the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [password]);

  useEffect(() => {
    if (policy) return;
    let live = true;
    // DELIBERATE, as above: the policy is guidance, the server is authoritative.
    auth.passwordCheck().then((r: any) => { if (live && r?.policy) setPolicy(r.policy); }).catch(() => undefined);
    return () => { live = false; };
  }, [policy]);

  const score = verdict?.score ?? 0;
  return (
    <div className="lg-mt-2">
      <div className="lg-flex lg-gap-1 lg-mb-1" aria-hidden="true">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="lg-flex-1 lg-password-strength__box lg-password-strength__div-i1" style={cssVars({ '--lg-password-strength-i1-background': cssPx(i <= score ? BAR[score] : 'var(--lg-grey-100-2)') })} />
        ))}
      </div>
      {/* Announced politely rather than assertively: this updates while the
          person is still typing, and an assertive live region would interrupt a
          screen reader mid-word on every keystroke. */}
      <div className="lg-hint lg-password-strength__box-2" aria-live="polite">
        {password
          ? <><b className="lg-password-strength__b-i2" style={cssVars({ '--lg-password-strength-i2-color': cssPx(BAR[score]) })}>{verdict?.label ?? '…'}</b>{verdict?.hint ? ` — ${verdict.hint}` : ''}</>
          : (policy ? `At least ${policy.minLength} characters. Longer beats more complicated.` : '')}
      </div>
      {showRules && policy && (
        <details className="lg-mt-1">
          <summary className="lg-hint lg-pointer">What makes a password acceptable here</summary>
          <ul className="lg-hint lg-pl-5 lg-password-strength__list">
            {policy.rules.map((r) => <li key={r}>{r}</li>)}
            {policy.notRequired.map((r) => <li key={r} className="lg-text-muted">{r}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
