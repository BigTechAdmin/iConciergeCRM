import { useEffect, useId, useMemo, useState } from 'react';
import { api } from './api';
import './styles/screens/account-code4.css';

/* =============================================================================
 * THE FOUR-PART ACCOUNT NUMBER (build 50, Changes v13)
 *
 *   Cost Centre - Natural Account - Project - Sub Project
 *   9999        - 9999            - 9999    - 9999
 *
 * Entered in four boxes wherever a line is coded to the ledger: requisitions,
 * orders, bills, journals and budgets. The first two are required; a Project
 * or Sub Project left blank is 0000. A whole number pasted into the first box
 * (1100-5400-0101-0002) fills all four. Each box offers the codes that exist,
 * and the names of the four parts are shown under them, so the number is
 * checked as it is typed rather than when it is saved.
 * ========================================================================== */
export type Segments = { costCentres: any[]; accounts: any[]; projects: any[]; subProjects: any[]; names?: { costCentre: string; account: string; project: string; subProject: string } };
let cache: Promise<Segments> | null = null;
export function codingSegments(): Promise<Segments> {
  if (!cache) cache = api.finCodingSegments().catch((e: any) => { cache = null; throw e; });
  return cache;
}
export function forgetCodingSegments() { cache = null; }

const NONE = '0000';
const pad = (s: string) => (/^[0-9]{1,4}$/.test(s) ? s.padStart(4, '0') : s);
export function splitAccount(v: string | null | undefined): [string, string, string, string] {
  const t = String(v || '').trim();
  if (/^[0-9]{16}$/.test(t)) return t.match(/.{4}/g) as any;
  // Dashes keep each part in its place, so "-1100" is an account with no cost centre.
  const p = t.includes('-') ? t.split('-').map((x) => x.trim()) : t.split(/[\s./]+/).filter((x) => x !== '');
  return [p[0] || '', p[1] || '', p[2] || '', p[3] || ''];
}
export function joinAccount(parts: string[]): string {
  const [a, b, c, d] = parts.map((x) => String(x || '').trim());
  if (!a && !b && !c && !d) return '';
  return [a, b, c || NONE, d || NONE].join('-');
}

export function AccountCode4({ value, onChange, label, defaultCostCentre, required = true, compact = false }: {
  value: string | null | undefined; onChange: (v: string) => void; label?: string; defaultCostCentre?: string | null; required?: boolean; compact?: boolean;
}) {
  const id = useId().replace(/:/g, '');
  const [seg, setSeg] = useState<Segments | null>(null);
  const [parts, setParts] = useState(() => splitAccount(value));
  useEffect(() => { codingSegments().then(setSeg).catch(() => setSeg({ costCentres: [], accounts: [], projects: [], subProjects: [] })); }, []);
  useEffect(() => { const s = splitAccount(value); if (s.join('-') !== parts.join('-')) setParts(s); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [value]);
  useEffect(() => {
    if (!value && defaultCostCentre && !parts[0]) setParts((p) => [defaultCostCentre, p[1], p[2], p[3]]);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [defaultCostCentre]);
  const set = (i: number, raw: string) => {
    // A whole account number pasted or typed into one box fills the four.
    if (/[-\s./]/.test(raw) || raw.length > 4) {
      const s = splitAccount(raw);
      if (s.filter(Boolean).length >= 2) { setParts(s); onChange(joinAccount(s)); return; }
    }
    const next = [...parts] as [string, string, string, string];
    next[i] = raw.replace(/[^0-9]/g, '').slice(0, 4);
    setParts(next); onChange(joinAccount(next));
  };
  const blur = (i: number) => { if (parts[i] && parts[i].length < 4) set(i, pad(parts[i])); };
  const subs = useMemo(() => (seg?.subProjects || []).filter((s: any) => !parts[2] || s.projectCode === pad(parts[2])), [seg, parts]);
  const find = (list: any[], code: string) => list.find((x: any) => x.code === pad(code));
  const cc = seg && parts[0] ? find(seg.costCentres, parts[0]) : null;
  const acct = seg && parts[1] ? find(seg.accounts, parts[1]) : null;
  const proj = seg && parts[2] && pad(parts[2]) !== NONE ? find(seg.projects, parts[2]) : null;
  const sub = seg && parts[3] && pad(parts[3]) !== NONE ? find(subs, parts[3]) : null;
  const problems: string[] = [];
  if (seg) {
    const n = { costCentre: 'Cost Centre', account: 'Natural Account', project: 'Project', subProject: 'Sub Project', ...(seg.names || {}) };
    if (parts[0] && !cc) problems.push(`There is no ${n.costCentre.toLowerCase()} ${pad(parts[0])}.`);
    if (parts[1] && !acct) problems.push(`There is no ${n.account.toLowerCase()} ${pad(parts[1])}.`);
    if (parts[2] && pad(parts[2]) !== NONE && !proj) problems.push(`There is no ${n.project.toLowerCase()} ${pad(parts[2])}.`);
    if (parts[3] && pad(parts[3]) !== NONE && !sub) problems.push(parts[2] && pad(parts[2]) !== NONE ? `${n.project} ${pad(parts[2])} has no ${n.subProject.toLowerCase()} ${pad(parts[3])}.` : `A ${n.subProject.toLowerCase()} needs its ${n.project.toLowerCase()}.`);
    if (required && (parts[0] || parts[1] || parts[2] || parts[3]) && (!parts[0] || !parts[1])) problems.push(`The ${n.costCentre.toLowerCase()} and the ${n.account.toLowerCase()} are both required.`);
  }
  const names = [cc?.name, acct?.name, proj?.name, sub?.name].filter(Boolean).join(' · ');
  /* Build 52: the parts are named the way this council names them. */
  const N = { costCentre: 'Cost Centre', account: 'Natural Account', project: 'Project', subProject: 'Sub Project', ...(seg?.names || {}) };
  const low = (t: string) => t.charAt(0) + t.slice(1).toLowerCase();
  /* Build 55 (styling fixes): the four boxes and their names sit in one grid,
     so each name is directly above its own box, left aligned, on one line, at
     the box's width; a hyphen has a column of its own with room either side.
     The boxes use the UI font with tabular figures, and the one control height. */
  const box = (i: number, list: string, title: string, ph: string, req: boolean) => (
    <input id={i === 0 ? `acct4-${id}` : undefined} className={`lg-acct4__part ${req ? 'lg-acct4__part--req' : ''}`} value={parts[i]} list={`${list}-${id}`} inputMode="numeric"
      aria-label={`${label ? label + ', ' : ''}${title}`} title={title} placeholder={ph} onChange={(e) => set(i, e.target.value)} onBlur={() => blur(i)} />
  );
  return (
    <span className="lg-acct4">
      <span className={`lg-acct4__grid${compact ? ' lg-acct4__grid--bare' : ''}`}>
        {!compact && <>
          <span className="lg-acct4__name lg-acct4__c1" aria-hidden="true" title={low(N.costCentre)}>{low(N.costCentre)}</span>
          <span className="lg-acct4__name lg-acct4__c3" aria-hidden="true" title={low(N.account)}>{low(N.account)}</span>
          <span className="lg-acct4__name lg-acct4__c5" aria-hidden="true" title={low(N.project)}>{low(N.project)}</span>
          <span className="lg-acct4__name lg-acct4__c7" aria-hidden="true" title={low(N.subProject)}>{low(N.subProject)}</span>
        </>}
        {box(0, 'cc', `${low(N.costCentre)} (required)`, '9999', true)}<span className="lg-acct4__dash" aria-hidden="true">-</span>
        {box(1, 'na', `${low(N.account)} (required)`, '9999', true)}<span className="lg-acct4__dash" aria-hidden="true">-</span>
        {box(2, 'pr', `${low(N.project)} (optional, 0000 for none)`, '0000', false)}<span className="lg-acct4__dash" aria-hidden="true">-</span>
        {box(3, 'sp', `${low(N.subProject)} (optional, 0000 for none)`, '0000', false)}
      </span>
      <datalist id={`cc-${id}`}>{(seg?.costCentres || []).map((x: any) => <option key={x.id} value={x.code}>{x.name}</option>)}</datalist>
      <datalist id={`na-${id}`}>{(seg?.accounts || []).map((x: any) => <option key={x.id} value={x.code}>{x.name}</option>)}</datalist>
      <datalist id={`pr-${id}`}>{(seg?.projects || []).map((x: any) => <option key={x.id} value={x.code}>{x.name}</option>)}</datalist>
      <datalist id={`sp-${id}`}>{subs.map((x: any) => <option key={x.id} value={x.code}>{x.name}</option>)}</datalist>
      {problems.length ? <span className="lg-acct4__err" role="alert">{problems.join(' ')}</span> : names ? <span className="lg-acct4__names">{names}</span> : null}
    </span>
  );
}

/** The four names on their own, in the same grid as the boxes, for a column
 *  heading over a list of lines whose boxes are drawn `compact` (build 55). */
export function AccountCode4Legend({ className = '' }: { className?: string }) {
  const [seg, setSeg] = useState<Segments | null>(null);
  useEffect(() => { codingSegments().then(setSeg).catch(() => setSeg(null)); }, []);
  const N = { costCentre: 'Cost Centre', account: 'Natural Account', project: 'Project', subProject: 'Sub Project', ...(seg?.names || {}) };
  const low = (t: string) => t.charAt(0) + t.slice(1).toLowerCase();
  return (
    <span className={`lg-acct4__grid lg-acct4__grid--legend${className ? ' ' + className : ''}`}>
      <span className="lg-acct4__name lg-acct4__c1" title={low(N.costCentre)}>{low(N.costCentre)}</span>
      <span className="lg-acct4__name lg-acct4__c3" title={low(N.account)}>{low(N.account)}</span>
      <span className="lg-acct4__name lg-acct4__c5" title={low(N.project)}>{low(N.project)}</span>
      <span className="lg-acct4__name lg-acct4__c7" title={low(N.subProject)}>{low(N.subProject)}</span>
    </span>
  );
}
