import React, { useEffect, useRef, useState } from 'react';
import './styles/screens/batch3.css';

/* =============================================================================
 * A date box that is DD/MM/YYYY in every browser (crm-2026-11-05c).
 *
 * The staff app used the browser's own <input type="date"> in some 420 places.
 * That control draws the date in the order of the BROWSER's language setting,
 * not the council's: Chrome set to US English shows 10/27/2026, Edge set to
 * Australian English shows 27/10/2026, and an officer moving between the two
 * reads 03/04 as the wrong month. This box always shows and accepts
 * DD/MM/YYYY, keeps the calendar (the button opens the browser's own picker),
 * and hands the screen exactly what the old box did: a change event whose
 * target.value is YYYY-MM-DD, or '' when cleared. So each screen keeps its
 * code; only the tag changed.
 *
 * Typing: digits get their slashes as they go (27102026 reads 27/10/2026),
 * ISO pasted from a spreadsheet is accepted, an impossible date (31/02) is
 * never rolled over into March, and a date outside min / max is refused with
 * a sentence rather than accepted.
 * ========================================================================== */
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dmy = (v: any) => { const s = String(v ?? '').slice(0, 10); return ISO.test(s) ? s.split('-').reverse().join('/') : ''; };

function makeDate(y: number, m: number, d: number): string | null {
  if (!(y >= 1900 && y <= 2200) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
/** What a person typed, as YYYY-MM-DD, or null. Day first, the Australian way. */
export function parseDmy(text: string): string | null {
  const t = String(text || '').trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t);
  if (m) return makeDate(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{4})$/.exec(t);
  if (m) return makeDate(+m[3], +m[2], +m[1]);
  m = /^(\d{2})(\d{2})(\d{4})$/.exec(t);
  if (m) return makeDate(+m[3], +m[2], +m[1]);
  return null;
}
function slashes(raw: string): string {
  if (!/^(\d{0,2}|\d{2}\/\d{0,2}|\d{2}\/\d{2}\/\d{0,4})$/.test(raw)) return raw;
  const d = raw.replace(/\D/g, '').slice(0, 8);
  if (d.length < 2) return d;
  if (d.length === 2) return d + '/';
  if (d.length === 3) return `${d.slice(0, 2)}/${d.slice(2)}`;
  if (d.length === 4) return `${d.slice(0, 2)}/${d.slice(2)}/`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

/* Styling (10 November, no inline styles): `className` goes on the box you type
   in; `wrapClassName` goes on the span that holds the box and the calendar
   button, and is where a width, flex, max/min width or top/bottom margin goes.
   Add `lg-date-input--fill` to wrapClassName when the box should fill that
   width (a width or flex of its own); otherwise it keeps its 11.5em. Add
   `lg-date-input--inline` to keep a filled box inline-block. */
export type DateInputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'style'> & { wrapClassName?: string };
export const DateInput = React.forwardRef<HTMLInputElement, DateInputProps>(function DateInput(props, ref) {
  const { value, onChange, wrapClassName, className, type: _type, min, max, placeholder, disabled, readOnly, name, onBlur, onFocus, ...rest } = props;
  const iso = String(value ?? '').slice(0, 10);
  const [text, setText] = useState(dmy(iso));
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  /* What was typed stays on screen while it is wrong, beside the sentence
     saying why, rather than snapping back to the old date. */
  useEffect(() => { if (!editing && !problem) setText(dmy(iso)); }, [iso, editing, problem]);

  const fire = (v: string) => {
    if (!onChange) return;
    const target: any = { value: v, name, id: rest.id, type: 'date' };
    onChange({ target, currentTarget: target, persist() {}, preventDefault() {}, stopPropagation() {} } as any);
  };
  const accept = (raw: string, final: boolean) => {
    const t = raw.trim();
    if (!t) { setProblem(''); if (iso) fire(''); return; }
    const p = parseDmy(t);
    if (!p) { if (final) setProblem('Type the date as DD/MM/YYYY, or use the calendar.'); return; }
    if (min && p < String(min)) { setProblem(`The earliest date allowed is ${dmy(min)}.`); return; }
    if (max && p > String(max)) { setProblem(`The latest date allowed is ${dmy(max)}.`); return; }
    setProblem('');
    if (p !== iso) fire(p);
  };
  const openCalendar = () => {
    const el: any = picker.current; if (!el) return;
    try { if (typeof el.showPicker === 'function') { el.showPicker(); return; } } catch { /* fall through */ }
    el.focus(); el.click();
  };
  /* A box with no width of its own keeps the width it always had, inline, so a
     date in a filter bar or a table cell does not suddenly fill the row. A field
     class (lg-input, lg-filter-input) is full width, like the style object it
     replaced. */
  const fill = /\blg-(input|filter-input)\b/.test(className || '') || /\blg-date-input--fill\b/.test(wrapClassName || '');
  const label = String(rest['aria-label'] || 'date');
  return (
    <span className={`lg-date-input lg-date-input__text${fill ? ' lg-date-input--fill' : ''}${wrapClassName ? ' ' + wrapClassName : ''}`}>
      <input {...rest} ref={ref} type="text" inputMode="numeric" autoComplete="off" name={name} disabled={disabled} readOnly={readOnly}
        placeholder={placeholder && !/^(yyyy|dd)/i.test(placeholder) ? placeholder : 'DD/MM/YYYY'}
        aria-invalid={problem ? true : rest['aria-invalid']} title={problem || rest.title}
        value={text}
        onFocus={(e) => { setEditing(true); onFocus?.(e); }}
        onChange={(e) => {
          const raw = e.target.value;
          const v = raw.length > text.length && /^[\d/]+$/.test(raw) ? slashes(raw) : raw;
          setText(v); setProblem('');
          /* Taken as soon as it is a whole date. A box rubbed out is only
             reported when the officer leaves it, so clearing it to type a new
             date does not make the screen reload half-way through. */
          if (/\d{4}\s*$/.test(v) && parseDmy(v)) accept(v, false);
        }}
        onBlur={(e) => { accept(text, true); setEditing(false); onBlur?.(e); }}
        onKeyDown={(e) => { if (e.key === 'Enter') accept(text, true); rest.onKeyDown?.(e); }}
        className={`${className ? className + ' ' : ''}lg-mt-0 lg-mb-0 lg-date-input__field${problem ? ' lg-date-input__field--problem' : ''}`} />
      {!readOnly && <button type="button" aria-label={`Open a calendar for ${label.toLowerCase()}`} title="Calendar" disabled={disabled} onClick={openCalendar}
        className="lg-flex lg-items-center lg-justify-center lg-p-0 lg-date-input__btn-pinned">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      </button>}
      {/* The browser's own calendar, opened by the button above and never shown
          as a box of its own, so its locale cannot decide what the officer reads. */}
      <input ref={picker} type="date" tabIndex={-1} aria-hidden="true" value={ISO.test(iso) ? iso : ''} min={min as any} max={max as any} disabled={disabled}
        onChange={(e) => { const v = e.target.value; setText(dmy(v)); setProblem(''); if (v !== iso) fire(v); }}
        className="lg-p-0 lg-date-input__input-pinned" />
      {/* Under the box without moving anything around it: a filter bar or a
          table row keeps its height, and the calendar button stays put. */}
      {problem && <span role="alert" className="lg-mt-1 lg-nowrap lg-fs-sm lg-date-input__text-pinned">{problem}</span>}
    </span>
  );
});
