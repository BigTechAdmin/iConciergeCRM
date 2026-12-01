import React, { useState } from 'react';
import { MUT } from './ui';
import './styles/screens/batch2.css';

/* =============================================================================
 * A password box with a show / hide eye (crm-2026-11-05c).
 *
 * Every password, secret and key box in the staff app is this component, so the
 * eye reaches all of them: sign-in, change password, the initial password for a
 * new user, and every integration key on the settings screens. Stored secrets
 * are never sent to the browser, so the eye only ever shows what the officer has
 * just typed into this box.
 *
 * It takes exactly the props an <input> takes, so swapping it in changes
 * nothing else about the field. A `type` other than "password" (a settings row
 * that is only sometimes secret) renders a plain input with no eye.
 * ========================================================================== */
/* Styling (10 November, no inline styles): `className` goes on the box;
   `wrapClassName` on the span holding the box and the eye, which is where a
   width, max width, flex or top/bottom margin goes. */
export function PasswordInput(props: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'style'> & { wrapClassName?: string }) {
  const [shown, setShown] = useState(false);
  const { type, className, wrapClassName, ...rest } = props;
  if ((type ?? 'password') !== 'password') return <input type={type} className={`${className || ''}${wrapClassName ? ' ' + wrapClassName : ''}`.trim() || undefined} {...rest} />;
  const what = String(props['aria-label'] || 'password').toLowerCase();
  return (
    <span className={`lg-block lg-password-input__position-relative lg-password-input${wrapClassName ? ' ' + wrapClassName : ''}`}>
      <input {...rest} type={shown ? 'text' : 'password'}
        className={`${className ? className + ' ' : ''}lg-w-full lg-mt-0 lg-mb-0 lg-password-input__field`} />
      <button type="button" aria-label={shown ? `Hide ${what}` : `Show ${what}`} aria-pressed={shown} title={shown ? 'Hide' : 'Show'}
        disabled={props.disabled} onClick={() => setShown((v) => !v)}
        /* A mouse click leaves the cursor in the box, so Enter still signs in.
           Tabbing to the eye and pressing Enter or Space still toggles it. */
        onMouseDown={(e) => e.preventDefault()}
        className="lg-flex lg-items-center lg-justify-center lg-text-muted lg-p-0 lg-password-input__btn">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
          <circle cx="12" cy="12" r="3" />
          {shown && <line x1="3" y1="3" x2="21" y2="21" />}
        </svg>
      </button>
    </span>
  );
}
