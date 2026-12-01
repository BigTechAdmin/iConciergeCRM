import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';

/* =============================================================================
 * THE SHARED FORM PIECES (build 55, Gloria's styling fixes, "Global fixes").
 *
 *   FormGrid / FormRow  a settings page's rows: a label column that does not
 *                       wrap, so every control starts in the same place.
 *   Check               the one checkbox: 16px, the theme colour, an 8px gap,
 *                       the box level with the first line of its words.
 *   PeoplePicker        choose staff by name; stores their email addresses.
 *
 * The look is in styles/forms55.css. Use these rather than drawing a label and
 * an input side by side by hand, which is how the Timeframes card ended up with
 * three number boxes starting in three different places.
 * ===========================================================================*/

/** The rows of a settings form. Children are FormRow (and Check in FormRow). */
export function FormGrid({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`lg-form-grid${className ? ' ' + className : ''}`}>{children}</div>;
}

/** One row: the label in the fixed column, the controls beside it. With no
 *  label (a checkbox row) the controls sit in the controls column, lined up
 *  with the rows above. `htmlFor` names the first control. */
export function FormRow({ label, htmlFor, hint, children }: { label?: ReactNode; htmlFor?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <>
      {label != null
        ? <label className="lg-form-row__label" htmlFor={htmlFor}>{label}</label>
        : null}
      <div className={`lg-form-row__controls${label == null ? ' lg-form-row--offset' : ''}`}>{children}</div>
      {hint ? <div className="lg-form-row__hint">{hint}</div> : null}
    </>
  );
}

/** The one checkbox. The words wrap under themselves, never under the box. */
export function Check({ checked, onChange, children, hint, disabled, id, className = '' }: {
  checked: boolean; onChange: (v: boolean) => void; children: ReactNode; hint?: ReactNode; disabled?: boolean; id?: string; className?: string;
}) {
  return (
    <label className={`lg-check${className ? ' ' + className : ''}`}>
      <input type="checkbox" id={id} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="lg-check__text">{children}{hint ? <span className="lg-check__hint">{hint}</span> : null}</span>
    </label>
  );
}

/* ---- the people picker ---------------------------------------------------------
 * A list of email addresses, chosen by the person's name. The staff list is the
 * active staff logins (the same list the Responsible Officer is chosen from on a
 * request). An address typed in full is accepted too, so a shared mailbox can
 * still be told. The value stays a list of addresses, which is what the server
 * has always stored, so nothing saved before this changes meaning. */
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
let staffCache: Promise<any[]> | null = null;
function staffList(): Promise<any[]> {
  if (!staffCache) staffCache = api.srOfficers().catch(() => { staffCache = null; return []; });
  return staffCache;
}

export function PeoplePicker({ value, onChange, label, id, disabled, className = '' }: {
  value: string[]; onChange: (v: string[]) => void; label: string; id?: string; disabled?: boolean; className?: string;
}) {
  const own = useId().replace(/:/g, '');
  const inputId = id || `pp-${own}`;
  const [staff, setStaff] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { let live = true; staffList().then((s) => { if (live) setStaff(s); }); return () => { live = false; }; }, []);
  const byEmail = useMemo(() => new Map(staff.filter((s) => s.email).map((s) => [String(s.email).toLowerCase(), s])), [staff]);
  const chosen = (value || []).filter(Boolean);
  const add = (raw: string) => {
    const t = raw.trim();
    if (!t) return;
    /* "Name <email>" from the list, a name typed exactly, or an address. */
    const m = t.match(/<([^>]+)>\s*$/);
    let email = m ? m[1].trim() : t;
    if (!EMAIL.test(email)) {
      const hit = staff.find((s) => String(s.name || '').toLowerCase() === t.toLowerCase());
      if (hit?.email) email = hit.email;
    }
    if (!EMAIL.test(email)) { setNote(`Choose a person from the list, or type a full email address.`); return; }
    if (!chosen.some((c) => c.toLowerCase() === email.toLowerCase())) onChange([...chosen, email]);
    setQ(''); setNote(null);
  };
  const remove = (email: string) => onChange(chosen.filter((c) => c !== email));
  const nameOf = (email: string) => byEmail.get(email.toLowerCase())?.name || email;
  return (
    <span className={`lg-form-wide lg-block${className ? ' ' + className : ''}`}>
      <span className={`lg-people-picker${disabled ? ' lg-people-picker--disabled' : ''}`}>
        {chosen.map((c) => (
          <span key={c} className="lg-people-picker__chip" title={c}>
            <span>{nameOf(c)}</span>
            {!disabled && <button type="button" className="lg-people-picker__x" data-edit-action="1" aria-label={`Remove ${nameOf(c)}`} title={`Remove ${nameOf(c)}`} onClick={() => remove(c)}>×</button>}
          </span>
        ))}
        {!disabled && (
          <input id={inputId} className="lg-people-picker__input" list={`${inputId}-list`} value={q} aria-label={label}
            placeholder={chosen.length ? 'Add another person' : 'Search for a person'}
            onChange={(e) => {
              const v = e.target.value;
              /* Picking from the list fills the box with "Name <email>": add it at once. */
              if (/<[^>]+@[^>]+>\s*$/.test(v)) add(v); else setQ(v);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',' || e.key === ';') { e.preventDefault(); add(q); }
              else if (e.key === 'Backspace' && !q && chosen.length) remove(chosen[chosen.length - 1]);
            }}
            onBlur={() => { if (q.trim() && EMAIL.test(q.trim())) add(q); }} />
        )}
      </span>
      <datalist id={`${inputId}-list`}>
        {staff.filter((s) => s.email && !chosen.some((c) => c.toLowerCase() === String(s.email).toLowerCase())).map((s) => <option key={s.id} value={`${s.name} <${s.email}>`} />)}
      </datalist>
      {note && <span className="lg-block lg-fs-sm lg-text-danger lg-mt-1" role="alert">{note}</span>}
    </span>
  );
}
