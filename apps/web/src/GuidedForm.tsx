import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './styles/screens/guided-form.css';
import { WizardStepper, findMissingRequired, labelText, markMissing } from './Wizard';

/* =============================================================================
 * GUIDED OR SINGLE FORM, FOR EVERY LONG FORM (Changes for Claude version 8).
 *
 * "All long forms must have a Guided layout same as the one used for creating a
 * new customer. Forms that do not have a lot of fields can be a Single form with
 * no choice for a guided form."
 *
 * The product has a few hundred forms and each lays out its own sections, so
 * rather than rewrite each one this reads the sections off the form as drawn:
 * every section heading (a group heading, a collapsible panel, a legend or an
 * h2/h3) starts a step, and anything above the first heading is a first
 * "Details" step. A form with four or more sections, or three with at least
 * twelve fields, is long, and gets the Guided / Single form choice the Create
 * Customer form has, starting Guided. Anything shorter is drawn exactly as it was.
 *
 * Guided shows one section at a time under the same numbered stepper, with Back
 * and Next; Next stops at an empty required field on the step and names it, the
 * same rule as every other guided form (Wizard.tsx). The form's own buttons
 * (Save, Create) are on the last step. Nothing about the form's own state is
 * touched: sections are hidden with an attribute, never unmounted, so what was
 * typed on step one is still there when Save is pressed on step five.
 * ===========================================================================*/

const HEADING = '.lg-group-head, .lg-collapsible__button, legend, h2, h3, .lg-section-head, .lg-section-title';
const FIELDS = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), select, textarea';
const HIDE = 'data-lg-guided-off';

type Step = { title: string; nodes: HTMLElement[] };

function headingText(el: Element): string {
  // A collapsible panel's heading carries a count beside its title ("3 fields"); the step is named by the title.
  const own = el.querySelector('.lg-collapsible__text-2');
  const t = ((own || el).textContent || '').replace(/[▶▼]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > 40 ? t.slice(0, 38) + '…' : t;
}

/** The sections of a form, read from the page: each heading starts one. */
function readSteps(root: HTMLElement): Step[] {
  // A form with a wizard of its own (not this layout's own stepper).
  if ([...root.querySelectorAll('.lg-wizard__stepper-box')].some((w) => !w.closest('.lg-guided-form__bar'))) return [];
  const heads = [...root.querySelectorAll<HTMLElement>(HEADING)].filter((h) => !h.closest('table, [role="dialog"] [role="dialog"], .lg-guided-form__bar'));
  if (heads.length < 2) return [];
  // The deepest element holding every heading: its children are the form's sections.
  let parent: HTMLElement | null = heads[0].parentElement;
  while (parent && parent !== root && !heads.every((h) => parent!.contains(h))) parent = parent.parentElement;
  if (!parent) return [];
  const steps: Step[] = [];
  let cur: Step | null = null;
  for (const child of [...parent.children] as HTMLElement[]) {
    const h = child.matches(HEADING) ? child : child.querySelector<HTMLElement>(HEADING);
    if (h && heads.includes(h)) { cur = { title: headingText(h) || `Step ${steps.length + 1}`, nodes: [child] }; steps.push(cur); continue; }
    if (!cur) { cur = { title: 'Details', nodes: [] }; steps.push(cur); }
    cur.nodes.push(child);
  }
  // A leading "Details" step with nothing to fill in is not a step.
  if (steps[0] && steps[0].title === 'Details' && !steps[0].nodes.some((n) => n.querySelector(FIELDS) || n.matches(FIELDS))) {
    const lead = steps.shift()!;
    if (steps[0]) steps[0].nodes.unshift(...lead.nodes);
  }
  return steps;
}

export function GuidedForm({ footer, children, bodyClassName }: { footer?: ReactNode; children: ReactNode; bodyClassName?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [long, setLong] = useState(false);
  const [single, setSingle] = useState(false);
  const [step, setStep] = useState(0);
  const [maxStep, setMaxStep] = useState(0);
  const [err, setErr] = useState<string | null>(null);

  const scan = useCallback(() => {
    const root = box.current; if (!root) return;
    const s = readSteps(root);
    const fields = root.querySelectorAll(FIELDS).length;
    setSteps(s);
    setLong((was) => was || s.length >= 4 || (s.length >= 3 && fields >= 12));   // once long, it stays long while open
  }, []);

  useLayoutEffect(() => { scan(); }, [scan]);
  useEffect(() => {
    const root = box.current; if (!root) return;
    let t: any = null;
    const mo = new MutationObserver((recs) => {
      if (!recs.some((r) => r.type === 'childList')) return;
      clearTimeout(t); t = setTimeout(scan, 60);
    });
    mo.observe(root, { childList: true, subtree: true });
    return () => { mo.disconnect(); clearTimeout(t); };
  }, [scan]);

  const guided = long && !single && steps.length >= 3;
  const at = Math.min(step, Math.max(0, steps.length - 1));

  // Show the current section, hide the rest; open a closed collapsible panel on the current one.
  useEffect(() => {
    steps.forEach((s, i) => s.nodes.forEach((n) => {
      if (guided && i !== at) n.setAttribute(HIDE, ''); else n.removeAttribute(HIDE);
    }));
    if (guided) {
      const cur = steps[at];
      cur?.nodes.forEach((n) => n.querySelectorAll<HTMLElement>('.lg-collapsible__button[aria-expanded="false"]').forEach((b) => b.click()));
    }
  }, [guided, at, steps]);
  useEffect(() => () => { box.current?.querySelectorAll(`[${HIDE}]`).forEach((n) => n.removeAttribute(HIDE)); }, []);

  const next = () => {
    const cur = steps[at]; if (!cur) return;
    const missing = cur.nodes.flatMap((n) => findMissingRequired(n));
    if (missing.length) {
      markMissing(missing);
      const names = [...new Set(missing.map((m) => labelText(m, box.current!).split(/\s+[\u2014\u2013-]\s+/)[0]))];
      setErr(names.length === 1 ? `${names[0]} is required before you can go on.` : `Please complete: ${names.join(', ')}.`);
      missing[0].focus();
      return;
    }
    setErr(null);
    const n = Math.min(steps.length - 1, at + 1); setStep(n); setMaxStep((m) => Math.max(m, n));
    box.current?.scrollIntoView({ block: 'start' });
  };
  const back = () => { setErr(null); setStep(Math.max(0, at - 1)); box.current?.scrollIntoView({ block: 'start' }); };

  return (
    <>
      <div ref={box} className={`lg-guided-form${bodyClassName ? ` ${bodyClassName}` : ''}`}>
        {long && steps.length >= 3 && (
          <div className="lg-flex lg-justify-end lg-mb-3 lg-guided-form__bar">
            <div className="lg-flex lg-guided-form__toggle" role="group" aria-label="Form layout">
              {([['Guided', false], ['Single form', true]] as const).map(([lbl, s]) => (
                <button key={lbl} type="button" aria-pressed={single === s} onClick={() => { setSingle(s); setStep(0); setErr(null); }}
                  className={`lg-pointer lg-fs-md lg-fw-600 lg-guided-form__toggle-btn${single === s ? ' lg-guided-form__toggle-btn--on' : ''}`}>{lbl}</button>
              ))}
            </div>
          </div>
        )}
        {guided && <div className="lg-guided-form__bar lg-mb-4"><WizardStepper steps={steps.map((s, i) => ({ n: s.title, s: `Step ${i + 1} of ${steps.length}` }))} step={at} maxStep={maxStep} onStep={(i) => { setErr(null); setStep(i); }} /></div>}
        {children}
      </div>
      {guided ? (
        <div className="lg-drawer-foot lg-guided-form__foot">
          <div className="lg-flex lg-items-center lg-gap-2 lg-w-full lg-wrap">
            <button type="button" className="lg-btn--ghost" onClick={back} disabled={at === 0} title={at === 0 ? 'This is the first step.' : undefined}>‹ Back</button>
            {err && <span className="lg-text-danger lg-fs-sm" role="alert">{err}</span>}
            <span className="lg-ml-auto" />
            {at < steps.length - 1
              ? <button type="button" className="lg-btn" onClick={next}>Next ›</button>
              : footer}
          </div>
        </div>
      ) : footer ? <div className="lg-drawer-foot">{footer}</div> : null}
    </>
  );
}
