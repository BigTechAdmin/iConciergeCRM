import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import { DateInput } from './DateInput';
import { codingSegments, forgetCodingSegments, splitAccount } from './AccountCode4';
import './styles/screens/glsetup52.css';

/* =============================================================================
 * GL SETUP (build 52, Changes v15)
 *
 *   FinancialYearSetup   the day the council's financial year starts (1 July by
 *                        default), each year checked against it, and a year put
 *                        right with its twelve periods rebuilt from its dates.
 *   AccountPartsSetup    what the council calls the four parts of the account
 *                        number, used on every screen that shows them.
 *   TrackingSetup        tracking categories, their values and the rules per
 *                        natural account.
 *   TrackingFields       the tags on a line, shown for the line's natural account.
 *   TrackingEnquiry      ledger lines by tag, AND or OR, with roll-ups and a CSV.
 * ========================================================================== */
export type SegmentNames = { costCentre: string; account: string; project: string; subProject: string };
export const DEFAULT_SEGMENT_NAMES: SegmentNames = { costCentre: 'Cost Centre', account: 'Natural Account', project: 'Project', subProject: 'Sub Project' };
/** What this council calls the four parts, from the same cache the account boxes use. */
export function useSegmentNames(): SegmentNames {
  const [n, setN] = useState<SegmentNames>(DEFAULT_SEGMENT_NAMES);
  useEffect(() => { codingSegments().then((s: any) => { if (s?.names) setN({ ...DEFAULT_SEGMENT_NAMES, ...s.names }); }).catch(() => undefined); }, []);
  return n;
}

function useMsg() {
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const go = async (fn: () => Promise<any>, done?: (r: any) => void) => { setErr(null); setMsg(null); try { const r = await fn(); done?.(r); return r; } catch (e: any) { setErr(e?.message || String(e)); return null; } };
  const show = <>{err && <div className="lg-err" role="alert">{err}</div>}{msg && <div className="lg-glsetup__ok" role="status">{msg}</div>}</>;
  return { go, setMsg, show };
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/* ---- the financial year ------------------------------------------------------------ */
export function FinancialYearSetup({ canEdit, onChanged }: { canEdit: boolean; onChanged?: () => void }) {
  const { go, setMsg, show } = useMsg();
  const [s, setS] = useState<any>(null);
  const [years, setYears] = useState<any[]>([]);
  const load = () => go(async () => { setS(await api.finSetupSettings()); setYears(await api.finSetupYears()); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  if (!s) return <section className="lg-glsetup__card">{show}</section>;
  const off = years.filter((y) => !y.datesRight || !y.periodsRight);
  return (
    <section className="lg-glsetup__card" aria-labelledby="glfy-h">
      <h3 id="glfy-h" className="lg-glsetup__h">The financial year</h3>
      <p className="lg-fs-md">Each financial year runs {s.fyDescription}. Its twelve periods are calendar months made from the year's own start and end dates, and every journal sits in the period its date falls in.</p>
      {show}
      <div className="lg-flex lg-gap-3 lg-items-end lg-wrap">
        <label className="lg-label">Starts in<select className="lg-input" disabled={!canEdit} value={s.fyStartMonth} onChange={(e) => setS({ ...s, fyStartMonth: Number(e.target.value) })}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>
        <label className="lg-label">On day<input type="number" min={1} max={28} className="lg-input lg-glsetup__day" disabled={!canEdit} value={s.fyStartDay} onChange={(e) => setS({ ...s, fyStartDay: e.target.value })} /></label>
        {canEdit && <button type="button" className="lg-btn" onClick={() => go(() => api.finSetupSaveSettings({ fyStartMonth: s.fyStartMonth, fyStartDay: Number(s.fyStartDay) }), (r) => { setS(r); setMsg('Saved. Check each year below against it.'); load(); })}>Save</button>}
      </div>
      <table className="lg-table lg-mt-3">
        <thead><tr><th className="lg-th">Year</th><th className="lg-th">Starts</th><th className="lg-th">Ends</th><th className="lg-th">Should be</th><th className="lg-th">Periods</th><th className="lg-th"></th></tr></thead>
        <tbody>{years.map((y) => <tr key={y.id} className={!y.datesRight || !y.periodsRight ? 'lg-glsetup__off' : ''}>
          <td className="lg-td">{y.code}{y.isCurrent ? ' (current)' : ''}</td><td className="lg-td">{y.startDate ? fmtDate(y.startDate) : ''}</td><td className="lg-td">{y.endDate ? fmtDate(y.endDate) : ''}</td>
          <td className="lg-td">{y.datesRight ? 'Right' : `${y.expectedStart ? fmtDate(y.expectedStart) : ''} to ${y.expectedEnd ? fmtDate(y.expectedEnd) : ''}`}</td>
          <td className="lg-td">{y.periodsRight ? '12, calendar months' : `${y.periods} period${y.periods === 1 ? '' : 's'}, ${y.offPeriods} not on the year's months`}</td>
          <td className="lg-td lg-nowrap">{canEdit && (!y.datesRight || !y.periodsRight) && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.finSetupRebuild(y.id, { fixDates: !y.datesRight }), (r) => { setMsg(`${y.code} is put right: ${r.periods.length} periods, ${r.periods[0]?.name} to ${r.periods[r.periods.length - 1]?.name}. Its ${r.journalsInYear} journals sit in the periods their dates fall in.`); load(); onChanged?.(); })}>{y.datesRight ? 'Rebuild the periods' : 'Correct the dates and periods'}</button>}</td></tr>)}</tbody>
      </table>
      {off.length > 0 && <div className="lg-fs-sm lg-text-muted lg-mt-1">A closed period stays closed when it is moved onto its correct dates.</div>}
    </section>
  );
}

/* ---- the four parts' names ----------------------------------------------------------- */
export function AccountPartsSetup({ canEdit }: { canEdit: boolean }) {
  const { go, setMsg, show } = useMsg();
  const [n, setN] = useState<SegmentNames | null>(null);
  useEffect(() => { go(async () => setN((await api.finSetupSettings()).segmentNames)); /* eslint-disable-next-line */ }, []);
  if (!n) return <section className="lg-glsetup__card">{show}</section>;
  const f = (k: keyof SegmentNames, label: string, hint: string) => <label className="lg-label">{label}<input className="lg-input" disabled={!canEdit} value={n[k]} onChange={(e) => setN({ ...n, [k]: e.target.value })} /><span className="lg-fs-xs lg-text-muted">{hint}</span></label>;
  return (
    <section className="lg-glsetup__card" aria-labelledby="glparts-h">
      <h3 id="glparts-h" className="lg-glsetup__h">The four parts of the account number</h3>
      <p className="lg-fs-md">Every amount is coded 9999-9999-9999-9999. Name the parts the way this council does (for example Cost Centre, Account or Resource, Service, Sub Service). The first two are required on every line; the third and fourth are optional, 0000 for none, on entry and in every file loaded.</p>
      {show}
      <div className="lg-glsetup__parts">
        {f('costCentre', 'Part 1 (required)', 'Usually the cost centre')}{f('account', 'Part 2 (required)', 'The natural account')}{f('project', 'Part 3 (optional)', 'For example Project or Service')}{f('subProject', 'Part 4 (optional)', 'For example Sub Project or Sub Service')}
      </div>
      {canEdit && <button type="button" className="lg-btn lg-mt-2" onClick={() => go(() => api.finSetupSaveSettings({ segmentNames: n }), (r) => { setN(r.segmentNames); forgetCodingSegments(); setMsg('Saved. Screens show the new names when next opened.'); })}>Save the names</button>}
    </section>
  );
}

/* ---- tracking categories --------------------------------------------------------------- */
const REQ: Record<string, string> = { HIDDEN: 'Hidden', OPTIONAL: 'Optional', REQUIRED: 'Required' };
export function TrackingSetup({ canEdit }: { canEdit: boolean }) {
  const { go, setMsg, show } = useMsg();
  const [cats, setCats] = useState<any[]>([]);
  const [cid, setCid] = useState('');
  const [nc, setNc] = useState<any>(null);
  const [nv, setNv] = useState<any>(null);
  const [rules, setRules] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [nr, setNr] = useState<any>({ accountId: '', categoryId: '', requirement: 'OPTIONAL', defaultValueId: '' });
  const load = () => go(async () => { const c = await api.trkCategories(); setCats(c); if (!c.some((x: any) => x.id === cid)) setCid(c[0]?.id || ''); setRules(await api.trkRules()); });
  useEffect(() => { load(); api.finAccounts().then((a: any[]) => setAccounts(a.filter((x: any) => ['income', 'expense', 'asset', 'liability'].includes(x.accountType || x.account_type) && x.parentCode != null))).catch(() => setAccounts([])); /* eslint-disable-next-line */ }, []);
  const cat = cats.find((x) => x.id === cid);
  return (
    <div>
      <section className="lg-glsetup__card">
        <h3 className="lg-glsetup__h">Tracking categories</h3>
        <p className="lg-fs-md">Tags on journal, bill, invoice, order, requisition and payroll lines, beside the account number and without changing it: the fund, the grant, the asset, the ward, the type of work, the vehicle. Each natural account says which tags it hides, offers or requires. A tag on an order goes onto its bill, and a bill's, an invoice's and a pay run's tags go onto the ledger.</p>
        {show}
        <div className="lg-glsetup__cats">
          {cats.map((k) => <button type="button" key={k.id} aria-pressed={k.id === cid} className={`lg-glsetup__cat${k.id === cid ? ' lg-glsetup__cat--on' : ''}${k.isActive ? '' : ' lg-glsetup__cat--off'}`} onClick={() => setCid(k.id)}><b>{k.code}</b><span>{k.name}</span><span className="lg-fs-xs">{k.valueCount} value{k.valueCount === 1 ? '' : 's'}, {k.ruleCount} rule{k.ruleCount === 1 ? '' : 's'}</span></button>)}
          {canEdit && <button type="button" className="lg-glsetup__cat lg-glsetup__cat--add" onClick={() => setNc({ code: '', name: '', description: '', balancePerValue: false, isActive: true })}>+ New category</button>}
        </div>
        {nc && <div className="lg-glsetup__form">
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
            <label className="lg-label">Code<input className="lg-input" value={nc.code} placeholder="WARD" onChange={(e) => setNc({ ...nc, code: e.target.value.toUpperCase() })} /></label>
            <label className="lg-label">Name<input className="lg-input" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} /></label>
            <label className="lg-label">Description<input className="lg-input" value={nc.description || ''} onChange={(e) => setNc({ ...nc, description: e.target.value })} /></label>
            <label className="lg-flex lg-items-center lg-gap-1"><input type="checkbox" checked={!!nc.balancePerValue} onChange={(e) => setNc({ ...nc, balancePerValue: e.target.checked })} /> Each value balances within a journal (a fund)</label>
            <label className="lg-flex lg-items-center lg-gap-1"><input type="checkbox" checked={nc.isActive !== false} onChange={(e) => setNc({ ...nc, isActive: e.target.checked })} /> In use</label>
            <button type="button" className="lg-btn" onClick={() => go(() => api.trkSaveCategory(nc), () => { setNc(null); setMsg('Category saved.'); load(); })}>Save</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setNc(null)}>Cancel</button>
          </div>
        </div>}
      </section>
      {cat && <section className="lg-glsetup__card">
        <div className="lg-glsetup__head">
          <h3 className="lg-glsetup__h">{cat.code} {cat.name}</h3>
          <div className="lg-flex lg-gap-2 lg-wrap">
            {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setNc({ ...cat })}>Edit the category</button>}
            {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setNv({ categoryId: cat.id, code: '', description: '', parentId: '', validFrom: '', validTo: '', isActive: true })}>Add a value</button>}
            {canEdit && ['GRANT', 'ASSET', 'FLEET', 'WARD'].includes(cat.code) && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.trkImport(cat.id, ({ GRANT: 'grant', ASSET: 'asset', FLEET: 'plant', WARD: 'ward' } as any)[cat.code]), (r) => { setMsg(`${r.added} value${r.added === 1 ? '' : 's'} brought in from the register (${r.found} found).`); load(); })}>Bring values in from the {({ GRANT: 'grants', ASSET: 'asset', FLEET: 'plant', WARD: 'ward' } as any)[cat.code]} register</button>}
          </div>
        </div>
        {cat.description && <p className="lg-fs-md lg-text-muted">{cat.description}</p>}
        {nv && <div className="lg-glsetup__form">
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
            <label className="lg-label">Code<input className="lg-input" value={nv.code} onChange={(e) => setNv({ ...nv, code: e.target.value })} /></label>
            <label className="lg-label">Description<input className="lg-input" value={nv.description} onChange={(e) => setNv({ ...nv, description: e.target.value })} /></label>
            <label className="lg-label">Rolls up into<select className="lg-input" value={nv.parentId || ''} onChange={(e) => setNv({ ...nv, parentId: e.target.value })}><option value="">Nothing (a top value)</option>{cat.values.filter((v: any) => v.id !== nv.id).map((v: any) => <option key={v.id} value={v.id}>{v.code} {v.description}</option>)}</select></label>
            <label className="lg-label">Valid from<DateInput className="lg-input" value={nv.validFrom || ''} onChange={(e) => setNv({ ...nv, validFrom: e.target.value })} /></label>
            <label className="lg-label">Valid to<DateInput className="lg-input" value={nv.validTo || ''} onChange={(e) => setNv({ ...nv, validTo: e.target.value })} /></label>
            <label className="lg-flex lg-items-center lg-gap-1"><input type="checkbox" checked={nv.isActive !== false} onChange={(e) => setNv({ ...nv, isActive: e.target.checked })} /> In use</label>
            <button type="button" className="lg-btn" onClick={() => go(() => api.trkSaveValue(nv), () => { setNv(null); setMsg('Value saved.'); load(); })}>Save</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setNv(null)}>Cancel</button>
          </div>
        </div>}
        <table className="lg-table lg-mt-2"><thead><tr><th className="lg-th">Code</th><th className="lg-th">Description</th><th className="lg-th">Rolls up into</th><th className="lg-th">Valid</th><th className="lg-th">In use</th><th className="lg-th">Lines</th><th className="lg-th"></th></tr></thead>
          <tbody>{cat.values.map((v: any) => <tr key={v.id} className={v.isActive ? '' : 'lg-glsetup__inactive'}><td className="lg-td lg-glsetup__mono">{v.code}</td><td className="lg-td">{v.description}{v.source ? <span className="lg-fs-xs lg-text-muted"> (from the {v.source} register)</span> : null}</td><td className="lg-td">{v.parentCode || ''}</td>
            <td className="lg-td lg-fs-sm">{v.validFrom || v.validTo ? `${v.validFrom ? fmtDate(v.validFrom) : 'any'} to ${v.validTo ? fmtDate(v.validTo) : 'any'}` : 'Always'}</td><td className="lg-td">{v.isActive ? 'Yes' : 'Switched off'}</td><td className="lg-td">{v.used}</td>
            <td className="lg-td lg-nowrap">{canEdit && <><button type="button" className="lg-btn--ghost" onClick={() => setNv({ ...v, parentId: v.parentId || '' })}>Edit</button> <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.trkRemoveValue(v.id), (r) => { setMsg(r.switchedOff ? `${v.code} is on ${r.used} lines, so it is switched off rather than removed.` : `${v.code} removed.`); load(); })}>{v.used ? 'Switch off' : 'Remove'}</button></>}</td></tr>)}
            {!cat.values.length && <tr><td className="lg-td lg-text-muted" colSpan={7}>No values yet.</td></tr>}</tbody></table>
      </section>}
      <section className="lg-glsetup__card">
        <h3 className="lg-glsetup__h">Rules by natural account</h3>
        <p className="lg-fs-md">A category with no rule for an account is offered as optional. Hidden takes it off that account's lines; Required refuses a journal, bill, invoice or pay run line without it. A default fills the tag when a line has none.</p>
        {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Natural account<select className="lg-input" value={nr.accountId} onChange={(e) => setNr({ ...nr, accountId: e.target.value })}><option value="">Choose</option>{accounts.map((a: any) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></label>
          <label className="lg-label">Category<select className="lg-input" value={nr.categoryId} onChange={(e) => setNr({ ...nr, categoryId: e.target.value, defaultValueId: '' })}><option value="">Choose</option>{cats.map((k) => <option key={k.id} value={k.id}>{k.code} {k.name}</option>)}</select></label>
          <label className="lg-label">Requirement<select className="lg-input" value={nr.requirement} onChange={(e) => setNr({ ...nr, requirement: e.target.value })}>{Object.entries(REQ).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="lg-label">Default<select className="lg-input" value={nr.defaultValueId} onChange={(e) => setNr({ ...nr, defaultValueId: e.target.value })}><option value="">None</option>{(cats.find((k) => k.id === nr.categoryId)?.values || []).filter((v: any) => v.isActive).map((v: any) => <option key={v.id} value={v.id}>{v.code} {v.description}</option>)}</select></label>
          <button type="button" className="lg-btn" onClick={() => go(() => api.trkSaveRule(nr), () => { setMsg('Rule saved.'); load(); })}>Save the rule</button>
        </div>}
        <table className="lg-table lg-mt-2"><thead><tr><th className="lg-th">Natural account</th><th className="lg-th">Category</th><th className="lg-th">Requirement</th><th className="lg-th">Default</th><th className="lg-th"></th></tr></thead>
          <tbody>{rules.map((r) => <tr key={r.id}><td className="lg-td">{r.accountCode} {r.accountName}</td><td className="lg-td">{r.categoryCode} {r.categoryName}</td><td className="lg-td">{REQ[r.requirement]}</td><td className="lg-td">{r.defaultCode || ''}</td>
            <td className="lg-td">{canEdit && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.trkRemoveRule(r.id), load)}>Remove</button>}</td></tr>)}
            {!rules.length && <tr><td className="lg-td lg-text-muted" colSpan={5}>No rules yet: every category is optional on every account.</td></tr>}</tbody></table>
      </section>
    </div>
  );
}

/* ---- the tags on one line ------------------------------------------------------------- */
const fieldCache = new Map<string, Promise<any[]>>();
/** The tracking fields for a line, by its account number (the natural account
 *  is its second part) or its account code. Shows nothing when no category is
 *  in use. `value` and `onChange` are { CATEGORY_CODE: VALUE_CODE }. */
export function TrackingFields({ accountString, accountCode, value, onChange, date, compact = false, disabled = false }: {
  accountString?: string | null; accountCode?: string | null; value: Record<string, string> | null | undefined; onChange: (v: Record<string, string>) => void; date?: string | null; compact?: boolean; disabled?: boolean;
}) {
  const code = accountCode || (accountString ? splitAccount(accountString)[1] : '') || '';
  const [fields, setFields] = useState<any[]>([]);
  useEffect(() => {
    const k = `${code}|${date || ''}`;
    if (!fieldCache.has(k)) fieldCache.set(k, api.trkFields({ accountCode: code || undefined, date: date || undefined }).catch(() => { fieldCache.delete(k); return []; }));
    let live = true;
    fieldCache.get(k)!.then((f) => { if (live) setFields(f); });
    return () => { live = false; };
  }, [code, date]);
  /* A default for the account fills an empty tag once. */
  useEffect(() => {
    if (!fields.length || disabled) return;
    const v = { ...(value || {}) }; let changed = false;
    for (const f of fields) if (!v[f.code] && f.defaultValueId) { const d = f.values.find((x: any) => x.id === f.defaultValueId); if (d) { v[f.code] = d.code; changed = true; } }
    if (changed) onChange(v);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [fields]);
  const shown = fields.filter((f) => f.values.length || f.requirement === 'REQUIRED');
  if (!shown.length) return null;
  return (
    <span className={`lg-trk${compact ? ' lg-trk--compact' : ''}`}>
      {shown.map((f) => (
        <label key={f.code} className="lg-trk__field">
          <span className="lg-trk__label">{f.name}{f.requirement === 'REQUIRED' ? <span className="lg-trk__req" aria-hidden="true"> *</span> : null}</span>
          <select className="lg-input lg-trk__select" disabled={disabled} aria-required={f.requirement === 'REQUIRED'} value={(value || {})[f.code] || ''}
            onChange={(e) => { const v = { ...(value || {}) }; if (e.target.value) v[f.code] = e.target.value; else delete v[f.code]; onChange(v); }}>
            <option value="">{f.requirement === 'REQUIRED' ? 'Choose (required)' : 'None'}</option>
            {f.values.map((v: any) => <option key={v.id} value={v.code}>{v.code} {v.description}</option>)}
          </select>
        </label>
      ))}
    </span>
  );
}

/* ---- the enquiry ------------------------------------------------------------------- */
export function TrackingEnquiry() {
  const { go, show } = useMsg();
  const [cats, setCats] = useState<any[]>([]);
  const [tags, setTags] = useState<Array<{ cat: string; val: string }>>([{ cat: '', val: '' }]);
  const [mode, setMode] = useState('and');
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [r, setR] = useState<any>(null);
  useEffect(() => { api.trkCategories().then(setCats).catch(() => setCats([])); }, []);
  const q = () => ({ tags: tags.filter((t) => t.cat && t.val).map((t) => `${t.cat}:${t.val}`).join(','), mode, ...(from ? { from } : {}), ...(to ? { to } : {}) });
  return (
    <section className="lg-glsetup__card" aria-labelledby="trkq-h">
      <h3 id="trkq-h" className="lg-glsetup__h">Search the ledger by tracking tag</h3>
      <p className="lg-fs-md">Choose one or more tags. All of them finds lines carrying every tag; Any of them finds lines carrying at least one. A value includes every value that rolls up into it.</p>
      {show}
      {tags.map((t, i) => <div key={i} className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mb-1">
        <label className="lg-label">Category<select className="lg-input" value={t.cat} onChange={(e) => setTags(tags.map((x, j) => (j === i ? { cat: e.target.value, val: '' } : x)))}><option value="">Choose</option>{cats.map((k) => <option key={k.id} value={k.code}>{k.code} {k.name}</option>)}</select></label>
        <label className="lg-label">Value<select className="lg-input" value={t.val} onChange={(e) => setTags(tags.map((x, j) => (j === i ? { ...x, val: e.target.value } : x)))}><option value="">Choose</option>{(cats.find((k) => k.code === t.cat)?.values || []).map((v: any) => <option key={v.id} value={v.code}>{v.code} {v.description}</option>)}</select></label>
        {tags.length > 1 && <button type="button" className="lg-btn--ghost" onClick={() => setTags(tags.filter((_, j) => j !== i))}>Remove</button>}
      </div>)}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-1">
        <button type="button" className="lg-btn--ghost" onClick={() => setTags([...tags, { cat: '', val: '' }])}>Add a tag</button>
        <fieldset className="lg-trk__mode"><legend className="lg-label">Lines carrying</legend>
          <label><input type="radio" name="trk-mode" checked={mode === 'and'} onChange={() => setMode('and')} /> All of them</label>
          <label><input type="radio" name="trk-mode" checked={mode === 'or'} onChange={() => setMode('or')} /> Any of them</label></fieldset>
        <label className="lg-label">From<DateInput className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="lg-label">To<DateInput className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={() => go(async () => setR(await api.trkEnquiry(q() as any)))}>Search</button>
        {r && <a className="lg-btn--ghost" href={api.trkEnquiryCsvUrl(q() as any)}>Download CSV (a column for each category)</a>}
      </div>
      {r && <>
        {r.totals.length > 0 && <table className="lg-table lg-mt-3"><thead><tr><th className="lg-th">Tag</th><th className="lg-th lg-text-right">Debit</th><th className="lg-th lg-text-right">Credit</th><th className="lg-th lg-text-right">Net</th></tr></thead>
          <tbody>{r.totals.map((t: any) => <tr key={t.tag} className={t.rollup ? 'lg-glsetup__rollup' : ''}><td className="lg-td">{t.tag}{t.rollup ? ' (rolled up)' : ''}</td><td className="lg-td lg-text-right">{fmtMoney(t.debit)}</td><td className="lg-td lg-text-right">{fmtMoney(t.credit)}</td><td className="lg-td lg-text-right">{fmtMoney(t.net)}</td></tr>)}</tbody></table>}
        <div className="lg-gridwrap lg-mt-3"><table className="lg-table"><thead><tr><th className="lg-th">Date</th><th className="lg-th">Journal</th><th className="lg-th">Account</th><th className="lg-th">Detail</th><th className="lg-th lg-text-right">Debit</th><th className="lg-th lg-text-right">Credit</th>{r.categories.map((k: any) => <th key={k.code} className="lg-th">{k.name}</th>)}</tr></thead>
          <tbody>{r.lines.map((l: any) => <tr key={l.id}><td className="lg-td">{fmtDate(l.date)}</td><td className="lg-td">{l.journalNumber}</td><td className="lg-td"><span className="lg-glsetup__mono">{l.accountString}</span> <span className="lg-text-muted">{l.accountName}</span></td><td className="lg-td">{l.detail}</td>
            <td className="lg-td lg-text-right">{l.debit ? fmtMoney(l.debit) : ''}</td><td className="lg-td lg-text-right">{l.credit ? fmtMoney(l.credit) : ''}</td>{r.categories.map((k: any) => <td key={k.code} className="lg-td">{l.tracking[k.code] || ''}</td>)}</tr>)}
            {!r.lines.length && <tr><td className="lg-td lg-text-muted" colSpan={6 + r.categories.length}>No ledger lines carry those tags.</td></tr>}</tbody></table></div>
      </>}
    </section>
  );
}
