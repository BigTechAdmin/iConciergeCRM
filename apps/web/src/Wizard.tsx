import { ReactNode, useEffect, useRef, useState } from 'react';
import { BRAND, MUT, alpha, cssVars, cssPx } from './ui';
import './styles/screens/batch4.css';

/**
 * Shared "guided wizard" scaffold used by the friendly create flows (Create
 * Customer, Create Service Request). It renders a numbered progress stepper, the
 * current step's body, and a Back / Next (or Finish) footer — with an optional
 * "Single form" toggle so power users who create dozens a day can drop back to
 * one screen. The parent owns the step index and all validation; the wizard just
 * asks (via onNext) whether it may advance, so each form keeps its own error
 * display and business rules.
 */
export type WizStep = { n: string; s: string };

const good = 'var(--lg-teal-750)';

export function WizardStepper({ steps, step, onStep, maxStep }: { steps: WizStep[]; step: number; onStep?: (i: number) => void; maxStep?: number }) {
  const reachable = maxStep == null ? step : Math.max(step, maxStep);
  return (
    <div className="lg-flex lg-gap-0 lg-wizard__stepper-box">
      {steps.map((s, i) => {
        const state = i < step ? 'done' : i === step ? 'active' : 'todo';
        const dotBg = state === 'done' ? good : state === 'active' ? BRAND : 'var(--lg-line)';
        /* THE NUMBER IN AN UNVISITED STEP DISC. It was '#646a74' on the '#e6e8ec'
           disc, which a browser audit measured at 4.440:1 across 9 nodes on
           Create and Create Customer and 33 more in eleven dialog states. The
           number is the only thing that says which step it is, so it is text
           carrying information and needs 4.5:1. MUT, the product's muted-text
           token, measures 4.716:1 on the same disc. The disc itself stays the
           quiet grey it was: nothing about the "not reached yet" look changes,
           the digit inside it is simply readable now. */
        const dotFg = state === 'todo' ? MUT : 'var(--lg-white)';
        const lblFg = state === 'active' ? BRAND : state === 'done' ? 'var(--lg-blue-850)' : MUT;
        // A step is clickable once it has been reached (you can jump back and
        // forth between any step you've already visited).
        const clickable = !!onStep && i !== step && i <= reachable;
        return (
          <div key={i} className="lg-flex lg-items-center lg-flex-1 lg-wizard__div-i1">
            <div role={clickable ? 'button' : undefined} tabIndex={clickable ? 0 : undefined} aria-current={i === step ? 'step' : undefined}
              onClick={clickable ? () => onStep!(i) : undefined}
              onKeyDown={clickable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onStep!(i); } } : undefined}
              title={clickable ? `Go to step ${i + 1}: ${s.n}` : undefined}
              className={`lg-flex lg-items-center lg-gap-2 lg-wizard__stepper-box-2 ${(clickable) ? 'lg-wizard__div-i2--v1a' : 'lg-wizard__div-i2--v1b'}`}>
              <span className="lg-flex lg-items-center lg-justify-center lg-fs-md lg-fw-700 lg-shrink-0 lg-wizard__stepper-text lg-wizard__span-i3" style={cssVars({ '--lg-wizard-i3-background': cssPx(dotBg), '--lg-wizard-i3-color': cssPx(dotFg), '--lg-wizard-i3-box-shadow': cssPx(state === 'active' ? `0 0 0 4px ${alpha(BRAND, 0x22 / 255)}` : 'none') })}>
                {i < step ? '✓' : i + 1}
              </span>
              <span className={`lg-fs-md lg-fw-600 lg-wizard__stepper-text-2 lg-wizard__span-i4 ${(clickable) ? 'lg-wizard__span-i4--v1a' : 'lg-wizard__span-i4--v1b'}`} style={cssVars({ '--lg-wizard-i4-color': cssPx(lblFg) })}>
                {s.n}<span className="lg-block lg-fw-500 lg-fs-xs lg-text-muted">{s.s}</span>
              </span>
            </div>
            {i < steps.length - 1 && <span className="lg-flex-1 lg-wizard__stepper-text-3 lg-wizard__span-i5" style={cssVars({ '--lg-wizard-i5-background': cssPx(i < step ? good : 'var(--lg-line)') })} />}
          </div>
        );
      })}
    </div>
  );
}


/* ==========================================================================
 * NEXT DOES NOT MOVE PAST AN EMPTY REQUIRED FIELD, AND SAYS WHICH.
 *
 * Every guided form in the product runs through this footer, so the rule is
 * enforced here once rather than trusted to each form: on Next, every visible
 * field on the step that is marked required (aria-required, the required
 * attribute, or a label ending in the red asterisk) and is still empty stops
 * the step. Each one is outlined in the same red as the alert, the message is
 * drawn beside the Next button that was pressed, and the cursor goes to the
 * first. The outline goes as soon as the field is filled in. The form's own
 * rules still run after this, for anything that is not a plain empty box.
 * ========================================================================*/
export function labelText(el: HTMLElement, root: HTMLElement): string {
  const id = el.getAttribute('id');
  const lab = (id && root.querySelector(`label[for="${CSS.escape(id)}"]`)) || el.closest('label') || el.parentElement?.querySelector('label');
  const t = (lab?.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || 'A required field').replace(/\*/g, '').trim();
  return t;
}
function isEmpty(el: HTMLElement): boolean {
  if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox' || el.type === 'radio') return false;
    return el.value.trim() === '';
  }
  if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return el.value.trim() === '';
  return false;
}
function visible(el: HTMLElement): boolean { return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && !el.closest('[hidden]'); }
export function findMissingRequired(root: HTMLElement): HTMLElement[] {
  const out = new Set<HTMLElement>();
  root.querySelectorAll<HTMLElement>('input[aria-required="true"], select[aria-required="true"], textarea[aria-required="true"], input[required], select[required], textarea[required]').forEach((el) => out.add(el));
  root.querySelectorAll<HTMLLabelElement>('label').forEach((lab) => {
    if (!/\*\s*$/.test(lab.textContent || '')) return;
    const el = (lab.htmlFor && root.querySelector<HTMLElement>(`#${CSS.escape(lab.htmlFor)}`)) || lab.parentElement?.querySelector<HTMLElement>('input, select, textarea');
    if (el && (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) out.add(el);
  });
  return [...out].filter((el) => visible(el) && !(el as any).disabled && !(el as any).readOnly && isEmpty(el));
}
export function markMissing(els: HTMLElement[]) {
  for (const el of els) {
    el.classList.add('lg-missing');
    el.setAttribute('aria-invalid', 'true');
    const clear = () => { if (!isEmpty(el)) { el.classList.remove('lg-missing'); el.removeAttribute('aria-invalid'); el.removeEventListener('input', clear); el.removeEventListener('change', clear); } };
    el.addEventListener('input', clear); el.addEventListener('change', clear);
  }
}

export function Wizard({
  steps, step, onNext, onBack, onFinish, finishLabel, finishing, extraFooter,
  single, onToggleSingle, onStep, maxStep, children, footerError,
}: {
  steps: WizStep[];
  step: number;
  /** Return true to allow advancing to the next step (run validation here). */
  onNext: () => boolean;
  onBack: () => void;
  onFinish: () => void;
  finishLabel: string;
  finishing?: boolean;
  /** Extra footer control on the left (e.g. "Save as draft"). */
  extraFooter?: ReactNode;
  /** When defined, show the Wizard / Single-form toggle. */
  single?: boolean;
  onToggleSingle?: () => void;
  /** Jump directly to a (already-reached) step by clicking its marker. */
  onStep?: (i: number) => void;
  /** Furthest step reached, so forward jumps are limited to visited steps. */
  maxStep?: number;
  children: ReactNode;
  /** The form's own refusal, repeated beside the Next button that was pressed
   *  (the form still announces it where it draws it). */
  footerError?: string | null;
}) {
  const last = step === steps.length - 1;
  const bodyRef = useRef<HTMLDivElement>(null);
  const [missing, setMissing] = useState<string[]>([]);
  useEffect(() => { setMissing([]); }, [step]);
  const tryNext = () => {
    const root = bodyRef.current;
    const gaps = root ? findMissingRequired(root) : [];
    if (gaps.length) {
      markMissing(gaps);
      setMissing([...new Set(gaps.map((g) => labelText(g, root!)))]);
      gaps[0].focus();
      return;
    }
    setMissing([]);
    onNext();
  };
  return (
    <div>
      {onToggleSingle && (
        <div className="lg-flex lg-justify-end lg-mb-3">
          <div className="lg-flex lg-wizard__card">
            {[['Guided', false], ['Single form', true]].map(([lbl, s]) => (
              <button key={String(lbl)} type="button" onClick={() => { if (!!single !== s) onToggleSingle(); }}
                className={`lg-pointer lg-fs-md lg-fw-600 lg-wizard__button ${(single === s) ? 'lg-wizard__button-i6--v1a' : 'lg-wizard__button-i6--v1b'}`}>{lbl}</button>
            ))}
          </div>
        </div>
      )}
      <WizardStepper steps={steps} step={step} onStep={onStep} maxStep={maxStep} />
      <div ref={bodyRef} className="lg-wizard__box">{children}</div>
      {missing.length === 0 && footerError && (
        /* An ECHO of the form's own refusal, which the form announces where it
           draws it (role="alert"). Hidden from assistive technology so it is not
           read twice; it is here for the eye, beside the button that was pressed. */
        <div aria-hidden="true" className="lg-text-danger lg-fs-md lg-mt-4 lg-wizard__panel">{footerError}</div>
      )}
      {missing.length > 0 && (
        <div className="lg-err lg-mt-4 lg-mb-0" role="alert">
          {missing.length === 1 ? `${missing[0]} is required before you can go on.` : `Please complete these before you go on: ${missing.join(', ')}.`}
        </div>
      )}
      <div className="lg-flex lg-items-center lg-gap-3 lg-mt-5 lg-pt-4 lg-wizard__box-2">
        <div className={`${(step === 0) ? 'lg-wizard__div-i7--v1a' : 'lg-wizard__div-i7--v1b'}`}>
          <button type="button" className="lg-btn--ghost" onClick={onBack}>‹ Back</button>
        </div>
        <div className="lg-flex-1 lg-flex lg-items-center lg-gap-3">{extraFooter}</div>
        <div className="lg-fs-md lg-text-muted lg-mr-1">Step {step + 1} of {steps.length}</div>
        {last
          ? <button type="button" className="lg-btn" disabled={finishing} onClick={onFinish}>{finishing ? 'Saving…' : finishLabel}</button>
          : <button type="button" className="lg-btn" onClick={tryNext}>Next ›</button>}
      </div>
    </div>
  );
}
