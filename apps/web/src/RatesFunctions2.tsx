import { useEffect, useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { api, downloadCsv, ensureDownloadTicket } from './api';
import { fmtDate, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useDialogForm, RequiredMark } from './Dialog';
import { Drawer } from './Drawer';
import { RowCog } from './RowCog';
import { DataGrid, emptyState } from './DataGrid';
import { NoPerm, Panel, Stat } from './RatesFunctions';
import { AssessmentDrawers } from './AssessmentDrawers';
import { FileImport } from './RatesImport';
import { NoticeProductionPanel } from './NoticeProduction';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

// Small assessment picker (search by number/address) reused across functions.
/* `inputId` and `required` are optional and exist for one reason: a screen that
 * declares the assessment a REQUIRED field needs the marker in the label and
 * `aria-required` on the control to agree (see the note above require() in
 * Dialog.tsx), and useDialogForm's refusal moves the cursor into the first
 * missing field by its id. Without a way to put either on the search box the
 * cursor would have nowhere to go and the requirement would be an asterisk only
 * a sighted reader ever meets. */
/* `field` is how this picker takes part in the required-field rule in Dialog.tsx:
   spread whatever require() returned and the id, aria-required and aria-invalid
   land on the SEARCH BOX, so a refused press can name this field and focus it.
   `inputId` and `required` predate it and still work on their own for the screens
   that only need a label target. Nothing is spread onto the chosen-assessment
   row: by then the field is filled and there is nowhere to send anybody. */
export function AssessmentPicker({ value, onPick, placeholder, inputId, required, field }: { value: any; onPick: (a: any) => void; placeholder?: string; inputId?: string; required?: boolean; field?: Record<string, unknown> }) {
  const [q, setQ] = useState(''); const [opts, setOpts] = useState<any[]>([]); const [open, setOpen] = useState(false);
  const t = useRef<ReturnType<typeof setTimeout>>();
  function search(v: string) {
    setQ(v); clearTimeout(t.current);
    if (!v.trim()) { setOpts([]); return; }
    // Deliberately silent: this runs on every keystroke (debounced) and the next
    // one retries, so a banner here would flash on and off while typing.
    t.current = setTimeout(async () => { const d = await api.assessments({ assessment_number: v }, 1).catch(() => null); const d2 = d && d.rows.length ? d : await api.assessments({ address: v }, 1).catch(() => null); setOpts(d2?.rows || []); setOpen(true); }, 220);
  }
  if (value) return (
    <div className="lg-flex lg-items-center lg-justify-between lg-rates-functions2__assessment-picker-card">
      <span className="lg-fs-base"><b>{value.assessmentNumber}</b> · {value.address}</span>
      <button className="lg-btn--sm" onClick={() => { onPick(null); setQ(''); }}>Change</button>
    </div>
  );
  return (
    <div className="lg-rates-functions2__assessment-picker-layer">
      <input id={inputId} aria-required={required || undefined} {...(field || {})} className="lg-input" value={q} onChange={(e) => search(e.target.value)} onFocus={() => opts.length && setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 160)} placeholder={placeholder || 'Search assessment number or address…'} />
      {open && opts.length > 0 && (
        <FloatList className="lg-rates-functions2__floatlist-i13" maxHeight={240}>
          {/* Each suggestion was a `<div onMouseDown>` and nothing else, so an
              assessment could only be picked with a mouse: WCAG 2.1.1 Keyboard,
              Level A. A <button> with onClick covers the mouse, Enter and Space
              alike — the input's blur closes this list on a 160ms timer, which
              a click comfortably beats. */}
          {opts.map((o) => <button type="button" key={o.id} className="lg-menu-item lg-block lg-w-full lg-text-left lg-pointer lg-rates-functions2__assessment-picker-btn" onClick={() => { onPick(o); setOpen(false); }}><b>{o.assessment_number}</b> · {o.address} · {fmtMoney(o.balance)}</button>)}
        </FloatList>
      )}
    </div>
  );
}

// ---- Write-Offs / ledger -----------------------------------------------------
export function WriteOffs({ canRun = true }: { canRun?: boolean }) {
  const [a, setA] = useState<any>(null);
  const [ledger, setLedger] = useState<any[]>([]);
  const [detail, setDetail] = useState<any>(null);
  const [form, setForm] = useState<any>({ type: 'writeoff' });
  const [busy, setBusy] = useState(false);
  /* Was `msg`, a private state on its own three-second setTimeout, drawn as
     purple hint text under the Post button. It is the shared confirmation now:
     one duration, one live region that exists before it has anything to say, and
     cleared when the screen goes. See useFlash in ui.ts. */
  const { setFlash, flashRegion } = useFlash('lg-mt-2 lg-mb-0');
  /* The confirmation is "Posted." and nothing else. A refused write-off
     or a refused refund used to be written into it and shown in the same purple
     hint text under the Post button, which is the line that means it worked. On
     a screen that moves a ratepayer's balance that is the worst shape this takes.
     `err` is the refusal, in red, and the ledger load has a catch at last. */
  const [err, setErr] = useState<string | null>(null);
  const load = async (id: string) => {
    try { setLedger(await api.assessmentLedger(id)); setDetail(await api.assessment(id)); setErr(null); }
    catch (e: any) { setErr(`This assessment's ledger could not be read, so the balance and transactions below are not showing. ${String(e?.message || e)}`); }
  };
  useEffect(() => { if (a) load(a.id); }, [a?.id]);
  async function post() {
    setBusy(true); setFlash(null); setErr(null);
    try { await api.postTransaction(a.id, form); setForm({ type: form.type }); await load(a.id); setFlash('Posted.'); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Panel title="Write-Offs & Adjustments" blurb="Post write-offs, payments, interest and adjustments to an assessment's ledger, each with a reason and full audit trail. The balance updates automatically (write-offs and payments reduce it; interest increases it).">
      {!canRun && <NoPerm action="posting a write-off, payment or adjustment" perm="rates.writeoff" />}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-mb-4 lg-rates-functions2__write-offs-col"><AssessmentPicker value={a} onPick={setA} /></div>
      {a && detail && (
        <>
          <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions2__div-i1">
            <Stat label="Assessment" value={detail.assessmentNumber} />
            <Stat label="Current balance" value={fmtMoney(detail.balance)} accent />
          </div>
          {canRun && <div className="lg-p-4 lg-mb-4 lg-rates-functions2__write-offs-card">
            <div className="lg-group-head lg-mt-0" >Post a transaction</div>
            <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
              <Field label="Type"><select className="lg-input lg-mb-0" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                {['writeoff', 'payment', 'interest', 'legal_fee', 'adjustment', 'refund'].map((t) => <option key={t} value={t}>{t === 'legal_fee' ? 'Legal fee' : t[0].toUpperCase() + t.slice(1)}</option>)}</select></Field>
              <Field label="Amount ($)" w={120}><input className="lg-input lg-mb-0" value={form.amount ?? ''} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
              {form.type === 'adjustment' && <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-pb-2"><input type="checkbox" checked={!!form.increase} onChange={(e) => setForm({ ...form, increase: e.target.checked })} /> increase balance</label>}
              <Field label="Reason / reference"><input className="lg-input lg-mb-0" value={form.reason ?? ''} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
              <button className="lg-btn" disabled={busy} onClick={post}>Post</button>
            </div>
            {flashRegion}
          </div>}
          <div className="lg-group-head">Ledger</div>
          <table className="lg-table"><thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Type</th><th className="lg-th--last">Reason / ref</th><th className="lg-th--last lg-text-right" >Amount</th></tr></thead>
            <tbody>{ledger.map((t) => <tr key={t.id}><td className="lg-td">{fmtDate(t.date)}</td><td className="lg-td lg-capitalize" >{t.type}</td><td className="lg-td">{t.reason || t.reference || '—'}</td><td className={`lg-td lg-text-right lg-fw-600 ${(Number(t.amount) < 0) ? 'lg-rates-functions2__td-i2--v1a' : 'lg-rates-functions2__td-i2--v1b'}`}>{fmtMoney(t.amount)}</td></tr>)}
              {ledger.length === 0 && <tr><td className="lg-td" colSpan={4}>No ledger transactions yet.</td></tr>}</tbody></table>
        </>
      )}
    </Panel>
  );
}

// ---- Classifications ---------------------------------------------------------
export function Classifications({ canEdit = true }: { canEdit?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [catId, setCatId] = useState('');
  /* Was a private `msg` on a three-and-a-half second setTimeout, drawn as purple
     hint text beside the Apply button. See useFlash in ui.ts. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [busy, setBusy] = useState<string | null>(null);
  const form = useDialogForm();
  /* Neither load had a catch. The assessment list and the rating-category list
     both just stopped: an unhandled rejection, an empty grid and an empty
     category dropdown, and the officer was left looking at a screen that said
     the council had no assessments to reclassify. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.assessments({}, 1).then((d) => { setErr(null); setRows(d.rows); }).catch((e: any) => { setErr(e.message || String(e)); setRows([]); });
  useEffect(() => { load(); api.rateCategories().then(setCats).catch((e: any) => setErr(e.message || String(e))); }, []);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  /* The confirmation, and the confirmation only. A refused re-classification used
     to go through it too, so "403 rates.edit required" appeared exactly where
     "Re-classified 12 assessments" does. Refusals go to `err`, the red alert this
     screen already has, and a failure is never on a timer. */
  const flash = (m: string) => setFlash(m);
  async function apply() {
    setErr(null);
    try { const r = await api.classify([...sel], catId); flash(`Re-classified ${r.updated} assessment(s).`); setSel(new Set()); await load(); }
    catch (e: any) { setFlash(null); setErr(e.message || String(e)); }
  }
  // change one row's category immediately
  async function setOne(id: string, categoryId: string) {
    if (!categoryId) return; setBusy(id); setErr(null);
    try { await api.classify([id], categoryId); await load(); flash('Category updated.'); } catch (e: any) { setFlash(null); setErr(e.message || String(e)); } finally { setBusy(null); }
  }
  const catIdFor = (code: string) => cats.find((c) => c.name === code || c.code === code)?.id || '';
  return (
    <Panel title="Classifications" blurb="Assign or change the rating category on assessments — the basis for differential rating. Change one directly in its row, or tick several and apply a category in bulk.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {flashRegion}
      {form.banner}
      {!canEdit && <NoPerm action="changing a rating category" perm="rates.edit" />}
      {/* The category is a field, so it is marked and named on a refusal. How
          many assessments are ticked is NOT a field, and the button's own words
          are "Apply to 0 selected", which says what it is waiting for and where
          — so that one condition stays on the button. */}
      {canEdit && <div className="lg-flex lg-gap-3 lg-items-center lg-mb-3 lg-wrap">
        {/* Was `<span>Bulk:</span>` beside a select whose only name was an
            aria-label, so the words a voice-control user could see were not in
            the name they had to say (WCAG 2.5.3). It is a real label now,
            carrying the marker, and it is the select's accessible name. */}
        <label className="lg-hint lg-mb-0" htmlFor={form.id('catId')}>Bulk category<RequiredMark /></label>
        <select {...form.require('catId', 'Rating category', catId)} className="lg-input lg-mb-0 lg-rates-functions2__select-i3" value={catId} onChange={(e) => setCatId(e.target.value)}><option value="">Choose category…</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <button {...form.saveButton(apply, { busy: sel.size === 0 })} className="lg-btn">Apply to {sel.size} selected</button>
        {form.whyDisabled}
      </div>}
      <table className="lg-table"><thead><tr><th className="lg-th--last lg-rates-functions2__classifications-head-cell"></th><th className="lg-th--last">Assessment #</th><th className="lg-th--last">Property</th><th className="lg-th--last lg-rates-functions2__classifications-head-cell-2">Rating category</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}>
            <td className="lg-td"><input type="checkbox" aria-label={`Select assessment ${r.assessment_number}`} disabled={!canEdit} checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>
            <td className="lg-td lg-fw-600 lg-text-brand" >{r.assessment_number}</td>
            <td className="lg-td">{r.address || '—'}</td>
            <td className="lg-td">
              <select aria-label={`Rating category for ${r.assessment_number}`} className={`lg-input lg-mb-0 ${(busy === r.id) ? 'lg-rates-functions2__select-i4--v1a' : 'lg-rates-functions2__select-i4--v1b'}`} disabled={!canEdit || busy === r.id}
                value={cats.find((c) => c.name === r.category)?.id || ''} onChange={(e) => setOne(r.id, e.target.value)}>
                <option value="">— unclassified —</option>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </td>
          </tr>
        ))}</tbody></table>
    </Panel>
  );
}

// ---- Disputes ----------------------------------------------------------------
const D_TYPES = ['valuation', 'rating_category', 'charge', 'other'];
const D_STATUS = ['open', 'under_review', 'upheld', 'rejected', 'withdrawn'];
export function Disputes({ canEdit = true }: { canEdit?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [picked, setPicked] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  /* The assessment carried an asterisk and nothing else: the requirement was
     enforced only by the Save button going dead, which is the same defect as the
     ones the census counts — it is simply written in a shape the census cannot
     see (`(!editing.id && !picked)`). Same contract as everywhere else. */
  const form = useDialogForm();
  // Had no catch: a failed load left an empty dispute register with nothing said.
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.disputes().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(e.message || String(e)); setRows([]); });
  useEffect(() => { load(); }, []);
  /* This save had a `try` with only a `finally`. A REFUSED save still ran the
     lines after the await? No: it threw, so `setEditing(null)` never ran and the
     drawer stayed open, but the rejection went nowhere and nothing appeared, so
     the officer pressed Save on a valuation objection and simply watched the
     form sit there. */
  async function save() {
    setSaving(true); setErr(null);
    try { await api.saveDispute({ ...editing, assessmentId: editing.id ? editing.assessmentId : picked?.id }); setEditing(null); setPicked(null); await load(); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setSaving(false); }
  }
  return (
    <Panel title="Disputes & Objections" blurb="Log rating and valuation objections and appeals against an assessment, track their status and record the outcome — a complete history for each.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!canEdit && <NoPerm action="logging or editing a dispute" perm="rates.edit" />}
      {canEdit && <div className="lg-flex lg-justify-end lg-mb-3"><button className="lg-btn" onClick={() => { setPicked(null); setEditing({ type: 'valuation', status: 'open' }); }}>+ Log a dispute</button></div>}
      <table className="lg-table"><thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last">Property</th><th className="lg-th--last">Type</th><th className="lg-th--last">Status</th><th className="lg-th--last">Lodged</th></tr></thead>
        <tbody>{rows.map((d) => <tr key={d.id}><td className="lg-td lg-fw-600 lg-text-brand" >{d.assessmentNumber}</td><td className="lg-td">{d.address || '—'}</td><td className="lg-td lg-capitalize" >{String(d.type).replace('_', ' ')}</td>
          <td className="lg-td"><span className="lg-capitalize">{String(d.status).replace('_', ' ')}</span></td><td className="lg-td lg-flex lg-justify-between" >{fmtDate(d.lodgedDate)}<RowCog actions={canEdit ? [{ label: 'Edit', onClick: () => { setPicked(null); setEditing({ id: d.id, assessmentId: d.assessmentId, type: d.type, status: d.status, description: d.description, outcome: d.outcome, resolvedDate: d.resolvedDate ? String(d.resolvedDate).slice(0, 10) : '' }); } }] : []} /></td></tr>)}
          {rows.length === 0 && <tr><td className="lg-td" colSpan={5}>No disputes logged.</td></tr>}</tbody></table>
      {editing && <Drawer width={560} title={editing.id ? 'Edit dispute' : 'Log a dispute'} onClose={() => setEditing(null)}
        footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={() => setEditing(null)}>Cancel</button><button {...form.saveButton(save, { busy: saving })} className="lg-btn">{saving ? 'Saving…' : 'Save'}</button></>}>
        <div className="lg-drawer-body">
          {/* The drawer is aria-modal, so the banner on the page behind it is
              neither visible nor in the accessibility tree. */}
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          {form.banner}
          {!editing.id && <div className="lg-field"><label className="lg-label" htmlFor={form.id('assessment')}>Assessment<RequiredMark /></label><AssessmentPicker inputId={form.require('assessment', 'Assessment', picked?.id).id} required value={picked} onPick={setPicked} /></div>}
          <div className="lg-flex lg-gap-3">
            <Field label="Type"><select className="lg-input" value={editing.type} onChange={(e) => setEditing({ ...editing, type: e.target.value })}>{D_TYPES.map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select></Field>
            <Field label="Status"><select className="lg-input" value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>{D_STATUS.map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select></Field>
          </div>
          <div className="lg-field"><label className="lg-label">Description</label><textarea className="lg-input lg-rates-functions2__disputes-textarea" value={editing.description ?? ''} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></div>
          <div className="lg-field"><label className="lg-label">Outcome</label><textarea className="lg-input lg-rates-functions2__disputes-textarea-2" value={editing.outcome ?? ''} onChange={(e) => setEditing({ ...editing, outcome: e.target.value })} /></div>
          <Field label="Resolved date"><DateInput type="date" className="lg-input" value={editing.resolvedDate ?? ''} onChange={(e) => setEditing({ ...editing, resolvedDate: e.target.value })} /></Field>
        </div>
      </Drawer>}
    </Panel>
  );
}

// ---- Supplementary -----------------------------------------------------------
export function Supplementary({ canEdit = true }: { canEdit?: boolean }) {
  const [picked, setPicked] = useState<any>(null);
  const [charges, setCharges] = useState<any[]>([]);
  const [form, setForm] = useState<any>({});
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const req = useDialogForm();
  // Had no catch: a failed load left the charge picker empty and a supplementary
  // levy could not be raised, with nothing on screen saying why.
  useEffect(() => { api.rateCharges().then(setCharges).catch((e: any) => setError(e.message || String(e))); }, []);
  async function raise() {
    setError(null); setResult(null);
    try { setResult(await api.raiseSupplementary({ ...form, assessmentId: picked?.id })); }
    catch (e: any) { setError(e.message || String(e)); }
  }
  return (
    <Panel title="Supplementary Rates" blurb="Raise a supplementary (interim) charge for a mid-year change — a new dwelling, subdivision or valuation change — pro-rated by days from the effective date to year end.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <div className="lg-rates-functions2__supplementary-col">
        {req.banner}
        {req.requiredLegend}
        {/* Both of these already carried the asterisk and neither was enforced
            anywhere the officer could see: the button went dead for the
            assessment and said nothing at all about the charge. The marker, the
            aria-required and the refusal now agree. */}
        <div className="lg-field"><label className="lg-label" htmlFor={req.id('assessment')}>Assessment<RequiredMark /></label><AssessmentPicker inputId={req.require('assessment', 'Assessment', picked?.id).id} required value={picked} onPick={setPicked} /></div>
        <div className="lg-field"><label className="lg-label" htmlFor={req.id('rateChargeId')}>Charge<RequiredMark /></label><select {...req.require('rateChargeId', 'Charge', form.rateChargeId)} className="lg-input" value={form.rateChargeId ?? ''} onChange={(e) => setForm({ ...form, rateChargeId: e.target.value })}><option value="">Not set</option>{charges.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="lg-flex lg-gap-3">
          <Field label="Annual amount ($)"><input className="lg-input" value={form.annualAmount ?? ''} onChange={(e) => setForm({ ...form, annualAmount: e.target.value })} placeholder="e.g. 1200" /></Field>
          <Field label="From"><DateInput type="date" className="lg-input" value={form.periodFrom ?? ''} onChange={(e) => setForm({ ...form, periodFrom: e.target.value })} /></Field>
          <Field label="To"><DateInput type="date" className="lg-input" value={form.periodTo ?? ''} onChange={(e) => setForm({ ...form, periodTo: e.target.value })} /></Field>
        </div>
        {canEdit
          ? <div className="lg-flex lg-items-center lg-gap-3"><button {...req.saveButton(raise)} className="lg-btn">Raise supplementary</button>{req.whyDisabled}</div>
          : <NoPerm action="raising a supplementary charge" perm="rates.edit" />}
        {error && <div className="lg-err lg-mt-3" role="alert">{error}</div>}
        {result && <div className="lg-banner lg-mt-3" role="status">Raised a supplementary charge of <b>{fmtMoney(result.amount)}</b> ({result.days} days pro-rata).</div>}
      </div>
    </Panel>
  );
}

// ---- Payment Methods ---------------------------------------------------------
export function PaymentMethods({ canEdit = true }: { canEdit?: boolean }) {
  const [cfg, setCfg] = useState<any>(null);
  /* Was `msg` on its own three-second setTimeout, drawn as purple hint text
     beside Save and carrying no role at all, so nothing was announced. */
  const { setFlash, flashRegion } = useFlash('lg-mt-3 lg-mb-0');
  /* The load had no catch, so a failure left this screen saying "Loading…" for
     ever; and the save had none either, so a refused save threw away the
     rejection and the officer was left with a button that appeared to do
     nothing. The success message is set only after the call resolves. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.paymentMethods().then((r) => { setErr(null); setCfg(r); }).catch((e: any) => setErr(e.message || String(e))); }, []);
  if (!cfg) return <Panel title="Payment Methods" blurb={err ? '' : 'Loading…'}>{err ? <div className="lg-err" role="alert">These settings could not be loaded. {err}</div> : null}</Panel>;
  const m = cfg.methods || {};
  const setM = (k: string, v: boolean) => setCfg({ ...cfg, methods: { ...m, [k]: v } });
  async function save() {
    setErr(null);
    try { await api.savePaymentMethods(cfg); setFlash('Payment methods saved.'); }
    catch (e: any) { setErr(e.message || String(e)); }
  }
  return (
    <Panel title="Payment Methods" blurb="Configure the payment channels and instalment plan offered to ratepayers — these feed rate notices and (later) the customer portal.">
      <div className="lg-p-4 lg-rates-functions2__payment-methods-card">
        <div className="lg-group-head">Channels offered</div>
        {[['bpay', 'BPAY'], ['auspost', 'Australia Post'], ['directDebit', 'Direct debit'], ['centrepay', 'Centrepay'], ['card', 'Credit / debit card'], ['eft', 'EFT / bank transfer']].map(([k, label]) => (
          <label key={k} className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-rates-functions2__payment-methods-label"><input type="checkbox" checked={!!m[k]} onChange={(e) => setM(k, e.target.checked)} /> {label}</label>
        ))}
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <Field label="BPAY biller code"><input className="lg-input" value={cfg.bpayBiller ?? ''} onChange={(e) => setCfg({ ...cfg, bpayBiller: e.target.value })} /></Field>
          <Field label="Instalment plan"><select className="lg-input" value={cfg.instalments ?? 'quarterly'} onChange={(e) => setCfg({ ...cfg, instalments: e.target.value })}>{['annual', 'quarterly', 'monthly'].map((o) => <option key={o} value={o}>{o}</option>)}</select></Field>
        </div>
        {m.directDebit && (
          <div className="lg-mt-3 lg-pt-3 lg-rates-functions2__payment-methods-box">
            <div className="lg-group-head lg-mt-0" >Direct debit — council bank details (for the ABA file)</div>
            <div className="lg-flex lg-gap-3">
              <Field label="BSB"><input className="lg-input" value={cfg.directDebitBsb ?? ''} onChange={(e) => setCfg({ ...cfg, directDebitBsb: e.target.value })} placeholder="000-000" /></Field>
              <Field label="Account number"><input className="lg-input" value={cfg.directDebitAccount ?? ''} onChange={(e) => setCfg({ ...cfg, directDebitAccount: e.target.value })} /></Field>
              <Field label="APCA user ID"><input className="lg-input" value={cfg.directDebitUserId ?? ''} onChange={(e) => setCfg({ ...cfg, directDebitUserId: e.target.value })} placeholder="6 digits" /></Field>
              {/* The three-letter bank abbreviation the ABA descriptive record
                  carries at positions 21 to 23. It is the bank the council
                  banks with and nothing in this product can infer it; without
                  it the file is still 120 characters but the field is blank,
                  which some banks accept and some reject. */}
              <Field label="Bank"><input className="lg-input" maxLength={3} value={cfg.directDebitBankCode ?? ''} onChange={(e) => setCfg({ ...cfg, directDebitBankCode: e.target.value.toUpperCase() })} placeholder="WBC" /></Field>
            </div>
          </div>
        )}
        {canEdit
          ? <button className="lg-btn lg-mt-3" onClick={save}>Save</button>
          : <div className="lg-mt-3"><NoPerm action="changing the payment channels offered" perm="rates.edit" /></div>}
        {flashRegion}
      </div>
    </Panel>
  );
}

// ---- Payment Arrangements / Direct Debit -------------------------------------
const ARR_FREQ = ['weekly', 'fortnightly', 'monthly', 'quarterly'];
// "Awaiting verification" is first after All deliberately: these are direct debits
// a resident set up in the app, and until an officer checks the bank details they
// are excluded from every direct-debit run and ABA file. A queue nobody can see is
// a queue nobody works.
const ARR_STATUS_TABS = [['', 'All'], ['pending', 'Awaiting verification'], ['active', 'Active'], ['defaulted', 'Defaulted'], ['completed', 'Completed'], ['cancelled', 'Cancelled']];
/* `statusStyle` was here: a private pair of colours per status, with its own
 * amber (#8a5a00), its own green (#256029), its own red (#a03) and a
 * grey-blue for completed. All five are meanings the kit already has one colour
 * each for, so this draws StatusChip instead — and `statusTone` gained
 * 'defaulted' rather than this screen passing a colour, because a defaulted
 * arrangement means the same thing as a failure anywhere else. Completed moves
 * from grey to the shared green, which is the one change of meaning here and the
 * right one: an arrangement that has paid itself off is good news. */
export function Arrangements({ canRun = true }: { canRun?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<any | null>(null);
  const [picked, setPicked] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [payFor, setPayFor] = useState<any | null>(null);
  const [payAmt, setPayAmt] = useState('');
  const [payBusy, setPayBusy] = useState(false);
  /* Same as the dispute drawer: the assessment carried an asterisk and was
     enforced only by the Save button going dead. */
  const form = useDialogForm();
  // Had no catch: a failed load emptied the arrangements register, which reads
  // as "nobody is on a payment plan" rather than as a request that failed.
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.arrangements(filter ? { status: filter } : {}).then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(e.message || String(e)); setRows([]); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [filter]);
  /* Every refusal on this panel used to be flashed through `msg`, the green
     role="status" banner, so a refused arrangement, a refused payment and a
     refused status change all read as confirmations, and then cleared
     themselves after four and a half seconds. `writeErr` is the refusal, red,
     rendered on the page AND inside each drawer, because a drawer is aria-modal
     and the page behind it is neither visible nor in the accessibility tree. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  /* The confirmation was a private state on a FOUR AND A HALF second timer, the
     longest of the six this product held for the same kind of sentence. One
     duration now, from the kit. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const flash = (m: string) => { setWriteErr(null); setFlash(m); };
  const fail = (e: any) => { setFlash(null); setWriteErr(String(e?.message || e)); };
  const isDD = (k?: string) => k === 'direct_debit';
  function newArrangement() { setWriteErr(null); setPicked(null); setEditing({ kind: 'arrangement', frequency: 'fortnightly', amount: '' }); }
  async function save() {
    setSaving(true); setWriteErr(null);
    try {
      await api.saveArrangement({ ...editing, assessmentId: editing.id ? editing.assessmentId : picked?.id });
      setEditing(null); setPicked(null); await load(); flash('Arrangement saved.');
    } catch (e: any) { fail(e); } finally { setSaving(false); }
  }
  async function pay() {
    setPayBusy(true); setWriteErr(null);
    try {
      const r = await api.arrangementPay(payFor.id, payAmt ? Number(payAmt) : undefined);
      setPayFor(null); setPayAmt(''); await load();
      flash(`Payment of ${fmtMoney(r.paid)} recorded — balance now ${fmtMoney(r.balance)}${r.completed ? ' · arrangement completed' : ''}.`);
    } catch (e: any) { fail(e); } finally { setPayBusy(false); }
  }
  async function setStatus(id: string, status: string) {
    setWriteErr(null);
    try { await api.arrangementStatus(id, status); await load(); flash(`Arrangement marked ${status}.`); } catch (e: any) { fail(e); }
  }
  async function review() {
    setWriteErr(null);
    try { const r = await api.reviewArrangementDefaults(); await load(); flash(r.defaulted ? `Flagged ${r.defaulted} overdue arrangement(s) as defaulted.` : 'No overdue arrangements — all up to date.'); } catch (e: any) { fail(e); }
  }
  const overdue = (r: any) => r.status === 'active' && r.nextDueDate && String(r.nextDueDate).slice(0, 10) < new Date().toISOString().slice(0, 10);
  return (
    <Panel title="Payment Arrangements & Direct Debit" blurb="Set up a ratepayer to pay off rates and arrears by regular instalments — either a manual arrangement or an automatic direct debit. Each recorded payment posts to the assessment's ledger, reduces the balance and advances the next due date; the arrangement completes automatically once the balance clears. Review defaults flags any whose payment is overdue.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-4 lg-wrap">
        {ARR_STATUS_TABS.map(([k, lbl]) => (
          <button key={k} className={filter === k ? 'lg-btn lg-rates-functions2__status-tab' : 'lg-btn--ghost lg-rates-functions2__status-tab'} onClick={() => setFilter(k)}>{lbl}</button>
        ))}
        <div className="lg-flex-1" />
        {canRun && <button className="lg-btn--ghost" onClick={review}>↻ Review defaults</button>}
        {canRun && <button className="lg-btn" onClick={newArrangement}>+ New arrangement</button>}
      </div>
      {!canRun && <NoPerm action="creating, editing or taking payment on an arrangement" perm="rates.receipt" />}
      {flashRegion}
      {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
      <table className="lg-table"><thead><tr>
        <th className="lg-th--last">Assessment</th><th className="lg-th--last">Ratepayer</th><th className="lg-th--last">Type</th>
        <th className="lg-th--last lg-text-right" >Amount</th><th className="lg-th--last">Frequency</th><th className="lg-th--last">Next due</th>
        <th className="lg-th--last lg-text-right" >Paid to date</th><th className="lg-th--last lg-text-right" >Balance</th>
        <th className="lg-th--last">Status</th><th className="lg-th--last lg-rates-functions2__arrangements-head-cell"></th>
      </tr></thead>
        <tbody>{rows.map((r) => {
          return (
            <tr key={r.id}>
              <td className="lg-td lg-fw-600 lg-text-brand" >{r.assessmentNumber}<div className="lg-fw-400 lg-text-muted lg-fs-sm">{r.address || '—'}</div></td>
              {/* The ratepayer of record where there is one, and otherwise whoever
                  lodged the mandate in the resident app. An officer verifying a bank
                  account has to know whose it is, and this column used to read "—"
                  on precisely the rows somebody has to pick up and act on. */}
              <td className="lg-td">
                {r.ratepayer || r.lodgedBy || '—'}
                {!r.ratepayer && r.lodgedBy && <div className="lg-text-muted lg-fs-sm">lodged in the app</div>}
              </td>
              <td className="lg-td">{isDD(r.kind) ? <span>Direct debit{r.bankAccountMasked ? <span className="lg-text-muted lg-fs-sm"> · {r.bankBsb || ''} {r.bankAccountMasked}</span> : null}{r.bankAccountName ? <div className="lg-text-muted lg-fs-sm">{r.bankAccountName}</div> : null}</span> : 'Arrangement'}</td>
              <td className="lg-td lg-text-right" >{fmtMoney(r.amount)}</td>
              <td className={`lg-td ${(r.paymentPlan && r.paymentPlan !== 'fixed') ? 'lg-rates-functions2__td-i5--v1a' : 'lg-rates-functions2__td-i5--v1b'}`}>{r.paymentPlan === 'instalments' ? 'Each instalment on the notice' : r.paymentPlan === 'annual' ? 'Full year, first due date' : r.frequency}</td>
              <td className={`lg-td ${(overdue(r)) ? 'lg-rates-functions2__td-i6--v1a' : 'lg-rates-functions2__td-i6--v1b'}`}>{fmtDate(r.nextDueDate)}{r.missedCount > 0 && <span className="lg-text-danger lg-fs-sm"> · {r.missedCount} missed</span>}</td>
              <td className="lg-td lg-text-right" >{fmtMoney(r.paidToDate)}{r.targetAmount ? <span className="lg-text-muted lg-fs-sm"> / {fmtMoney(r.targetAmount)}</span> : null}</td>
              <td className="lg-td lg-text-right" >{fmtMoney(r.balance)}</td>
              <td className="lg-td">
                <StatusChip status={r.status} label={r.status === 'pending' ? 'Awaiting verification' : undefined} />
                {r.source === 'resident' && <div className="lg-text-muted lg-fs-sm lg-mt-1">Set up in the resident app</div>}
              </td>
              <td className="lg-td lg-text-right" >
                <RowCog actions={!canRun ? [] : [
                  // Activating is the moment this starts taking money, so it is
                  // its own labelled action rather than a generic "Reactivate".
                  ...(r.status === 'pending' ? [{ label: 'Verify & activate', onClick: () => setStatus(r.id, 'active') }] : []),
                  ...(r.status === 'active' || r.status === 'defaulted' ? [{ label: 'Record payment', onClick: () => { setPayFor(r); setPayAmt(String(r.amount ?? '')); } }] : []),
                  { label: 'Edit', onClick: () => { setPicked(null); setEditing({ id: r.id, assessmentId: r.assessmentId, assessmentNumber: r.assessmentNumber, kind: r.kind, amount: r.amount, frequency: r.frequency, startDate: r.startDate ? String(r.startDate).slice(0, 10) : '', nextDueDate: r.nextDueDate ? String(r.nextDueDate).slice(0, 10) : '', targetAmount: r.targetAmount ?? '', bankAccountName: r.bankAccountName || '', bankBsb: r.bankBsb || '', bankAccountMasked: r.bankAccountMasked || '', reference: r.reference || '', notes: r.notes || '' }); } },
                  ...(r.status !== 'active' && r.status !== 'pending' ? [{ label: 'Reactivate', onClick: () => setStatus(r.id, 'active') }] : []),
                  ...(r.status !== 'cancelled' && r.status !== 'completed' ? [{ label: 'Cancel arrangement', onClick: () => setStatus(r.id, 'cancelled') }] : []),
                ]} />
              </td>
            </tr>
          );
        })}
          {rows.length === 0 && <tr><td className="lg-td" colSpan={10}>No payment arrangements{filter ? ` with status “${filter}”` : ''} yet.</td></tr>}</tbody></table>

      {/* Create / edit drawer */}
      {editing && <Drawer width={580} title={editing.id ? 'Edit arrangement' : 'New payment arrangement'} onClose={() => setEditing(null)}
        footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={() => setEditing(null)}>Cancel</button><button {...form.saveButton(save, { busy: saving })} className="lg-btn">{saving ? 'Saving…' : 'Save arrangement'}</button></>}>
        <div className="lg-drawer-body">
          {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
          {form.banner}
          {editing.id
            ? <div className="lg-field"><label className="lg-label">Assessment</label><div className="lg-fw-600 lg-text-brand">{editing.assessmentNumber}</div></div>
            : <div className="lg-field"><label className="lg-label" htmlFor={form.id('assessment')}>Assessment<RequiredMark /></label><AssessmentPicker inputId={form.require('assessment', 'Assessment', picked?.id).id} required value={picked} onPick={setPicked} /></div>}
          <div className="lg-flex lg-gap-3">
            <Field label="Type"><select className="lg-input" value={editing.kind} onChange={(e) => setEditing({ ...editing, kind: e.target.value })}><option value="arrangement">Arrangement (manual)</option><option value="direct_debit">Direct debit</option></select></Field>
            <Field label="Frequency"><select className="lg-input" value={editing.frequency} onChange={(e) => setEditing({ ...editing, frequency: e.target.value })}>{ARR_FREQ.map((f) => <option key={f} value={f}>{f[0].toUpperCase() + f.slice(1)}</option>)}</select></Field>
          </div>
          <div className="lg-flex lg-gap-3">
            <Field label="Payment amount ($)"><input className="lg-input" value={editing.amount ?? ''} onChange={(e) => setEditing({ ...editing, amount: e.target.value })} placeholder="e.g. 100" /></Field>
            <Field label="Target total ($)"><input className="lg-input" value={editing.targetAmount ?? ''} onChange={(e) => setEditing({ ...editing, targetAmount: e.target.value })} placeholder="optional — clears when met" /></Field>
          </div>
          <div className="lg-flex lg-gap-3">
            <Field label="Start date"><DateInput type="date" className="lg-input" value={editing.startDate ?? ''} onChange={(e) => setEditing({ ...editing, startDate: e.target.value })} /></Field>
            <Field label="Next due date"><DateInput type="date" className="lg-input" value={editing.nextDueDate ?? ''} onChange={(e) => setEditing({ ...editing, nextDueDate: e.target.value })} placeholder="auto if blank" /></Field>
          </div>
          {isDD(editing.kind) && (
            <div className="lg-p-3 lg-mb-1 lg-rates-functions2__write-offs-card">
              <div className="lg-group-head lg-mt-0" >Bank account (direct debit)</div>
              <Field label="Account name"><input className="lg-input" value={editing.bankAccountName ?? ''} onChange={(e) => setEditing({ ...editing, bankAccountName: e.target.value })} /></Field>
              <div className="lg-flex lg-gap-3">
                <Field label="BSB"><input className="lg-input" value={editing.bankBsb ?? ''} onChange={(e) => setEditing({ ...editing, bankBsb: e.target.value })} placeholder="000-000" /></Field>
                <Field label="Account number">
                  <input className="lg-input" value={editing.bankAccount ?? ''} onChange={(e) => setEditing({ ...editing, bankAccount: e.target.value })} placeholder={editing.bankAccountMasked ? `on file: ${editing.bankAccountMasked}` : 'e.g. 12345678'} />
                </Field>
              </div>
              <div className="lg-hint">For privacy, only the last 3 digits are stored (e.g. {editing.bankAccountMasked || '***678'}).</div>
            </div>
          )}
          <Field label="Reference"><input className="lg-input" value={editing.reference ?? ''} onChange={(e) => setEditing({ ...editing, reference: e.target.value })} placeholder="e.g. arrangement letter no." /></Field>
          <div className="lg-field"><label className="lg-label">Notes</label><textarea className="lg-input lg-rates-functions2__arrangements-textarea" value={editing.notes ?? ''} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} /></div>
        </div>
      </Drawer>}

      {/* Record payment drawer */}
      {payFor && <Drawer width={460} title="Record arrangement payment" onClose={() => setPayFor(null)}
        footer={<><button className="lg-btn--ghost" onClick={() => setPayFor(null)}>Cancel</button><button className="lg-btn" disabled={payBusy} onClick={pay}>{payBusy ? 'Posting…' : 'Record payment'}</button></>}>
        <div className="lg-drawer-body">
          {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
          <div className="lg-mb-3"><b className="lg-text-brand">{payFor.assessmentNumber}</b> · {payFor.address || '—'}</div>
          <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions2__div-i7">
            <Stat label="Current balance" value={fmtMoney(payFor.balance)} accent />
            <Stat label="Scheduled amount" value={fmtMoney(payFor.amount)} />
          </div>
          <Field label="Amount to record ($)"><input className="lg-input" value={payAmt} onChange={(e) => setPayAmt(e.target.value)} /></Field>
          <div className="lg-hint">Posts a payment to the ledger, reduces the balance and advances the next due date. Leave as the scheduled amount unless the ratepayer paid a different sum.</div>
        </div>
      </Drawer>}
    </Panel>
  );
}

// ---- Modelling ---------------------------------------------------------------
export function Modelling({ canEdit = true }: { canEdit?: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [data, setData] = useState<any>(null);
  const [ovr, setOvr] = useState<Record<string, string>>({});
  // Neither had a catch: a failed year load left the selector empty, and a failed
  // model run left the previous figures on screen looking like the new ones.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch((e: any) => setErr(e.message || String(e))); }, []);
  const run = (o: Record<string, number> = {}) => api.rateModel(yearId, o).then((r) => { setErr(null); setData(r); }).catch((e: any) => { setErr(e.message || String(e)); setData(null); });
  useEffect(() => { if (yearId) run(); }, [yearId]);
  function recompute() { const o: Record<string, number> = {}; for (const [k, v] of Object.entries(ovr)) if (v !== '') o[k] = Number(v); run(o); }
  return (
    <Panel title="Rate Modelling" blurb="Model a rating structure before adopting it. Adjust the rate-in-$ per category and see the projected yield against the current one — nothing is written to live charges.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4">
        <label className="lg-label lg-mb-0" >Financial year</label>
        {/* The name overrode the label beside it, so the words a voice-control
            user can see ("Financial year") were not in the name they have to
            say (WCAG 2.5.3). It leads with the label now and explains after. */}
        <select aria-label="Financial year, the rating year to model" className="lg-input lg-mb-0 lg-rates-functions2__select-i8" value={yearId} onChange={(e) => setYearId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select>
        {canEdit && <button className="lg-btn" onClick={recompute}>Recompute model</button>}
      </div>
      {!canEdit && <NoPerm action="running a rating model" perm="rates.edit" />}
      {data && (<>
        <div className="lg-grid lg-gap-3 lg-mb-4 lg-rates-functions2__div-i9">
          <Stat label="Current total yield" value={fmtMoney(data.currentTotal)} />
          <Stat label="Modelled total yield" value={fmtMoney(data.modelledTotal)} accent />
          <Stat label="Difference" value={fmtMoney(data.modelledTotal - data.currentTotal)} />
        </div>
        <table className="lg-table"><thead><tr><th className="lg-th--last">Category</th><th className="lg-th--last lg-text-right" >Assessments</th><th className="lg-th--last lg-text-right" >Rateable value</th><th className="lg-th--last lg-text-right" >Current rate-in-$</th><th className="lg-th--last lg-text-right" >Model rate-in-$</th><th className="lg-th--last lg-text-right" >Current yield</th><th className="lg-th--last lg-text-right" >Modelled yield</th></tr></thead>
          <tbody>{data.rows.map((r: any) => <tr key={r.code}><td className="lg-td">{r.name}</td><td className="lg-td lg-text-right" >{r.assessments}</td><td className="lg-td lg-text-right" >{fmtMoney(r.totalValue)}</td><td className="lg-td lg-text-right" >{Number(r.rateInDollar).toFixed(5)}</td>
            <td className="lg-td lg-text-right" ><input className="lg-input lg-mb-0 lg-text-right lg-rates-functions2__modelling-input" value={ovr[r.code] ?? ''} placeholder={Number(r.rateInDollar).toFixed(5)} onChange={(e) => setOvr({ ...ovr, [r.code]: e.target.value })} /></td>
            <td className="lg-td lg-text-right" >{fmtMoney(r.currentYield)}</td><td className="lg-td lg-text-right lg-fw-600" >{fmtMoney(r.modelledYield)}</td></tr>)}</tbody></table>
      </>)}
    </Panel>
  );
}

// ---- Section 721 + Sale of land (s713) --------------------------------------
const SALE_STAGE: Record<string, [string, string]> = { opened: ['var(--lg-grey-550)', 'Opened'], resolved: ['var(--lg-cyan-650)', 'Resolved to sell'], notice_given: ['var(--lg-amber-750-3)', 'Notice given'], advertised: ['var(--lg-orange-700-5)', 'Advertised'], sold: ['var(--lg-success)', 'Sold'], completed: ['var(--lg-success)', 'Completed'], withdrawn: ['var(--lg-grey-550)', 'Withdrawn'] };
export function Section721() {
  const [rows, setRows] = useState<any[]>([]);
  const [viewId, setViewId] = useState<string | null>(null);
  const [years, setYears] = useState(5);
  const [cases, setCases] = useState<any[]>([]);
  const [caseId, setCaseId] = useState<string | null>(null);
  /* This one had no timer at all: "Sale case … opened for assessment …" was set
     and cleared by nothing, so an officer opening several cases read a
     confirmation about an earlier one. */
  const { setFlash, flashRegion } = useFlash();
  const [err, setErr] = useState<string | null>(null);
  /* Neither load had its failure surfaced. The register is a list of assessments
     eligible for recovery BY SALE OF LAND: an empty grid there reads as "nobody
     is in arrears far enough to act on", which is the opposite of what a failed
     request means. DataGrid takes an `error` and shows it in a role="alert" cell
     in place of the empty row.

     There are TWO registers on this panel, fed by two different requests, so
     there are two errors. They shared `err`, which meant a refused sale-case
     read printed itself across the eligibility register above it, telling the
     officer that no assessment qualifies for recovery when what actually failed
     was the list of cases already open. Opening a case is a WRITE, and its
     refusal says nothing about the contents of either register, so it is kept
     out of both grids and reported on the panel. */
  const [casesErr, setCasesErr] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  /* The sale-case register returns 500 and the grid filters THOSE in the browser. A
     council opens a handful of these a year, so the row cap will almost never bite
     here - the MONEY is why the count is fetched. Arrears recovered, the costs of
     recovery and the surplus held in trust for a dispossessed former owner are
     financial-statement figures, and a total summed over whatever 500 cases happened
     to be most recent would look perfectly plausible and be wrong. All four come back
     summed in the database over the whole register. */
  const [caseCount, setCaseCount] = useState<CountState<{ totalArrears: number; totalCleared: number; totalCosts: number; totalSurplus: number }>>(null);
  const load = (n: number) => {
    api.section721(n).then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(e.message || String(e)); setRows([]); });
    api.saleCases().then((c) => { setCasesErr(null); setCases(c); }).catch((e: any) => { setCasesErr(e.message || String(e)); setCases([]); });
    api.saleCasesCount().then(setCaseCount).catch(() => setCaseCount(countUnavailable()));
  };
  useEffect(() => { load(years); /* eslint-disable-next-line */ }, [years]);
  async function openCase(r: any) {
    setActionErr(null); setFlash(null);
    try { const res = await api.saleOpen(r.id); setFlash(`Sale case ${res.caseNumber} opened for assessment ${r.assessmentNumber}.`); load(years); }
    catch (e: any) { setActionErr(e.message || String(e)); }
  }
  const openCaseByAsmt = new Set(cases.filter((c) => !['completed', 'withdrawn'].includes(c.status)).map((c) => c.assessmentId));
  const caseRead = countRead(caseCount);
  return (
    <Panel title="Section 721 — Recovery & Sale of Land (s713)" blurb="Assessments where rates have remained UNPAID beyond the threshold (from when they became payable) — the statutory test for recovery by sale of land under the Local Government Act. Open a sale case to progress an eligible assessment through the statutory stages; on sale the proceeds clear the outstanding rates and any surplus is held in trust.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {actionErr && <div className="lg-err" role="alert">The sale case was not opened. {actionErr}</div>}
      {flashRegion}
      <div className="lg-flex lg-items-center lg-gap-3 lg-mb-4">
        <label className="lg-label lg-mb-0" >Unpaid for more than</label>
        <select className="lg-input lg-mb-0 lg-rates-functions2__select-i10" value={years} onChange={(e) => setYears(Number(e.target.value))}>
          {[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{n} year{n === 1 ? '' : 's'}</option>)}
        </select>
        <span className="lg-hint">NSW uses 5 years.</span>
      </div>
      <DataGrid gridId="rates-s721" rows={rows} error={err} onRowClick={(r) => setViewId(r.id)}
        columns={[
          { key: 'assessmentNumber', label: 'Reference', render: (r: any) => <span className="lg-fw-600 lg-text-brand">{r.assessmentNumber}</span> },
          { key: 'address', label: 'Property', render: (r: any) => r.address || '—' },
          { key: 'ratepayer', label: 'Ratepayer', render: (r: any) => r.ratepayer || '—' },
          { key: 'since', label: 'Unpaid since', render: (r: any) => fmtDate(r.since), value: (r: any) => r.since },
          { key: 'arrearsOutstanding', label: 'Arrears outstanding', align: 'right' as const, render: (r: any) => <span className="lg-fw-600 lg-text-danger">{fmtMoney(r.arrearsOutstanding)}</span> },
          { key: 'balance', label: 'Balance', align: 'right' as const, render: (r: any) => fmtMoney(r.balance) },
        ]}
        actions={[
          { label: 'Open assessment', onClick: (r: any) => setViewId(r.id) },
          { label: 'Open sale case (s713)', onClick: (r: any) => openCase(r), hide: (r: any) => openCaseByAsmt.has(r.id) },
        ]} empty="No assessments have rates unpaid beyond this threshold." />

      <div className="lg-group-head lg-mt-6" >Sale of land cases (s713)</div>
      {/* The grid is rendered unconditionally. It used to be wrapped in
          `cases.length === 0 ? <hint> : <DataGrid>`, so the empty state written
          onto the grid could never appear: the officer got the two words instead
          of the sentence saying how a case is opened, which is the one thing they
          needed on a register with no create button. */}
      {casesErr && <div className="lg-err" role="alert">The sale of land cases could not be loaded, so none are listed. {casesErr}</div>}
      {isCapped(caseCount, cases.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-rates-functions2__section721-block">
          {/* All five ride on the count endpoint. These are financial-statement
              figures, one of them a trust balance, so when the count did not
              answer they say so rather than vanishing or reading as nothing. */}
          <span>Cases opened: <b>{caseRead ? caseRead.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Arrears at open: <b>{caseRead ? fmtMoney(caseRead.totalArrears) : COUNT_UNREAD}</b></span>
          <span>Arrears cleared: <b>{caseRead ? fmtMoney(caseRead.totalCleared) : COUNT_UNREAD}</b></span>
          <span>Recovery costs: <b>{caseRead ? fmtMoney(caseRead.totalCosts) : COUNT_UNREAD}</b></span>
          <span>Surplus held in trust: <b>{caseRead ? fmtMoney(caseRead.totalSurplus) : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={cases.length} count={caseCount} noun="cases"
        advice={<>{caseRead ? 'The five figures above are for every sale case ever opened, so the surplus held in trust is the real balance and not the balance of this page. ' : 'Do not take a surplus-held-in-trust balance off this page until the figures above read: totalled over this page alone it would be a smaller number that looks perfectly plausible. '}These rows are the most recently opened; an older case is reachable from its assessment, which carries the case on its record.</>} />
      {(
        <DataGrid gridId="rates-sale-cases" rows={cases} error={casesErr} onRowClick={(r) => setCaseId(r.id)}
          columns={[
            { key: 'caseNumber', label: 'Case', render: (r: any) => <span className="lg-fw-600 lg-text-brand">{r.caseNumber}</span> },
            { key: 'assessmentNumber', label: 'Assessment', render: (r: any) => r.assessmentNumber },
            { key: 'address', label: 'Property', render: (r: any) => r.address || '—' },
            { key: 'status', label: 'Stage', render: (r: any) => { const s = SALE_STAGE[r.status] || ['var(--lg-grey-800)', r.status]; return <span className="lg-fw-600 lg-rates-functions2__span-i11" style={cssVars({ '--lg-rates-functions2-i11-color': cssPx(s[0]) })}>{s[1]}</span>; } },
            { key: 'arrearsAtOpen', label: 'Arrears at open', align: 'right' as const, render: (r: any) => fmtMoney(r.arrearsAtOpen) },
            { key: 'salePrice', label: 'Sale price', align: 'right' as const, render: (r: any) => r.salePrice != null ? fmtMoney(r.salePrice) : '—' },
            { key: 'surplus', label: 'Surplus (trust)', align: 'right' as const, render: (r: any) => r.status === 'completed' ? fmtMoney(r.surplus) : '—' },
          ]}
          actions={[{ label: 'Manage case', onClick: (r: any) => setCaseId(r.id) }]} empty={emptyState('No sale of land cases.', 'A case is the statutory process under section 713 for recovering rates unpaid for years. Open one with the Open sale case (s713) action on the list above, and only when every earlier recovery step has failed.')} />
      )}
      {caseId && <SaleCaseDrawer id={caseId} onClose={() => setCaseId(null)} onChanged={() => load(years)} />}
      <AssessmentDrawers id={viewId} onClose={() => setViewId(null)} onChanged={() => load(years)} />
    </Panel>
  );
}

function SaleCaseDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [c, setC] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sale, setSale] = useState<any>({});
  const form = useDialogForm();
  const load = () => api.saleCase(id).then(setC).catch((e) => setErr(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  async function advance(stage: string) { setErr(null); try { await api.saleAdvance(id, { stage }); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function complete() { setErr(null); try { await api.saleComplete(id, { salePrice: Number(sale.salePrice || 0), recoveryCosts: Number(sale.recoveryCosts || 0), purchaser: sale.purchaser }); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function withdraw() { setErr(null); try { await api.saleWithdraw(id, { reason: sale.reason || 'Withdrawn' }); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } }
  if (!c) return <Drawer width={620} title="Sale case" onClose={onClose}><div className="lg-p-5">{err ? <div className="lg-err" role="alert">{err}</div> : 'Loading…'}</div></Drawer>;
  const done = c.status === 'completed' || c.status === 'withdrawn';
  const next: Record<string, { stage: string; label: string }> = { opened: { stage: 'resolved', label: 'Record resolution to sell (s715)' }, resolved: { stage: 'notice_given', label: 'Record notice to owner (s716)' }, notice_given: { stage: 'advertised', label: 'Record advertising (Gazette)' } };
  const n = next[c.status];
  return (
    <Drawer width={640} title={`Sale of land — ${c.caseNumber}`} onClose={onClose}>
      <div className="lg-drawer-body">
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-fs-base lg-mb-2"><b>{c.assessmentNumber}</b> · {c.address || '—'}{c.titleDisplay ? ` · ${c.titleDisplay}` : ''}</div>
        <div className="lg-hint">Ratepayer: {c.ratepayer || '—'} · Unpaid since {fmtDate(c.oldestSince)}</div>
        <div className="lg-flex lg-gap-5 lg-wrap lg-rates-functions2__sale-case-drawer-block">
          <div><div className="lg-hint">Arrears at open</div><div className="lg-fw-800 lg-text-danger">{fmtMoney(c.arrearsAtOpen)}</div></div>
          <div><div className="lg-hint">Current balance</div><div className="lg-fw-800">{fmtMoney(c.balance)}</div></div>
          {c.status === 'completed' && <>
            <div><div className="lg-hint">Sale price</div><div className="lg-fw-800">{fmtMoney(c.sale_price)}</div></div>
            <div><div className="lg-hint">Rates cleared</div><div className="lg-fw-800 lg-text-success">{fmtMoney(c.arrears_cleared)}</div></div>
            <div><div className="lg-hint">Surplus (trust)</div><div className="lg-fw-800 lg-text-brand">{fmtMoney(c.surplus)}</div></div>
          </>}
        </div>
        <div className="lg-group-head">Statutory progress</div>
        <table className="lg-w-full lg-collapse lg-fs-md">
          <tbody>{(c.events || []).map((e: any, i: number) => (
            <tr key={i}><td className="lg-text-muted lg-rates-functions2__sale-case-drawer-cell">{fmtDate(e.eventDate)}</td><td className="lg-fw-600 lg-rates-functions2__sale-case-drawer-cell-2">{(SALE_STAGE[e.stage] || ['var(--lg-grey-800)', e.stage])[1]}</td><td className="lg-text-muted lg-rates-functions2__sale-case-drawer-cell-2">{e.notes || ''}</td></tr>
          ))}</tbody>
        </table>
        {!done && (
          <div className="lg-mt-4">
            {n && <button className="lg-btn lg-mr-2" onClick={() => advance(n.stage)}>{n.label}</button>}
            {(c.status === 'advertised') && <div className="lg-mt-3 lg-p-3 lg-rates-functions2__sale-case-drawer-panel">
              <div className="lg-group-head lg-mt-0" >Complete the sale</div>
              {form.banner}
              <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
                <div><label className="lg-label" htmlFor={form.id('salePrice')}>Sale price<RequiredMark /></label><input {...form.require('salePrice', 'Sale price', Number(sale.salePrice) > 0 ? sale.salePrice : '')} type="number" className="lg-input lg-rates-functions2__sale-case-drawer-input" value={sale.salePrice ?? ''} onChange={(e) => setSale((s: any) => ({ ...s, salePrice: e.target.value }))} /></div>
                <div><label className="lg-label">Recovery costs</label><input type="number" className="lg-input lg-rates-functions2__sale-case-drawer-input" value={sale.recoveryCosts ?? ''} onChange={(e) => setSale((s: any) => ({ ...s, recoveryCosts: e.target.value }))} /></div>
                <div className="lg-flex-1 lg-rates-functions2__div-i12"><label className="lg-label">Purchaser</label><input className="lg-input" value={sale.purchaser || ''} onChange={(e) => setSale((s: any) => ({ ...s, purchaser: e.target.value }))} /></div>
                <button {...form.saveButton(complete)} className="lg-btn">Record sale</button>
                {form.whyDisabled}
              </div>
            </div>}
            <button className="lg-btn--ghost lg-mt-3 lg-text-danger lg-rates-functions2__sale-case-drawer-btn" onClick={withdraw}>Withdraw case</button>
          </div>
        )}
      </div>
    </Drawer>
  );
}

// ---- EOFY --------------------------------------------------------------------
export function EOFY({ canRun = true }: { canRun?: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  // Had no catch: a failed load left the screen with no current year and no
  // explanation of why the end-of-year run could not be started.
  const load = () => api.rateYears().then((y) => { setError(null); setYears(y); }).catch((e: any) => setError(e.message || String(e)));
  useEffect(() => { load(); }, []);
  const cur = years.find((y) => y.isCurrent);
  /* The button used to be `disabled={busy || !cur}`, and without a current
     rating year there was nothing to fill in and nothing to press — just a dead
     button beside a dash. There is no field to name here, so the button stays
     live and answers the question at the moment it is asked. */
  async function run() {
    if (!cur) { setError('There is no current rating year, so there is nothing to close. Open one in Rating Years first — the rollover closes the current year and makes the next one current.'); return; }
    setBusy(true); setError(null);
    try { setResult(await api.eofy()); await load(); } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Panel title="End of Financial Year Process" blurb="Close the current rating year and open the next. The current year is marked closed and the following year becomes current (created automatically if it doesn't exist yet), ready for the new levy. Any unpaid rates are carried forward as dated arrears, so the debt keeps its original age for recovery purposes.">
      <div className="lg-p-4 lg-rates-functions2__payment-methods-card">
        <div className="lg-mb-3">Current rating year: <b>{cur ? cur.code : '—'}</b></div>
        {canRun
          ? <button className="lg-btn" disabled={busy} onClick={run}>{busy ? 'Running…' : '↻ Run EOFY rollover'}</button>
          : <NoPerm action="rolling the financial year over" perm="rates.levy" />}
        {error && <div className="lg-err lg-mt-3" role="alert">{error}</div>}
        {result && <div className="lg-banner lg-mt-3" role="status">Closed <b>{result.closed}</b> and opened <b>{result.opened}</b> as the current year.{result.arrearsCarriedForward > 0 && <> Carried forward unpaid rates as arrears on <b>{result.arrearsCarriedForward}</b> assessment{result.arrearsCarriedForward === 1 ? '' : 's'}.</>}</div>}
      </div>
    </Panel>
  );
}

// ---- Notice Dispatch ---------------------------------------------------------
export function NoticeDispatch({ canEdit = true }: { canEdit?: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [type, setType] = useState('annual');
  const [instSeq, setInstSeq] = useState(1);
  const [instCount, setInstCount] = useState(4);
  const [rows, setRows] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  /* Was `msg`, drawn as purple hint text beside the Generate button, set and
     cleared by nothing at all — so "Generated 412 annual notice(s)" stayed on
     screen while the next run was being set up. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const form = useDialogForm();
  const [viewId, setViewId] = useState<string | null>(null);
  /* None of these three had their failure surfaced. The notice list showed "No
     notices for this year yet." on a failed load, which is a statement about the
     council's rating year rather than about a request that did not come back,
     and the year selector was left empty with no way to tell why. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = (yid: string) => api.notices(yid).then((r) => { setLoadErr(null); setRows(r); }).catch((e: any) => { setLoadErr(e.message || String(e)); setRows([]); });
  /* THE REGISTER SAYS WHEN IT IS NOT SHOWING EVERYTHING.
     A notice run issues one notice per assessment, so a council of 40,000
     assessments generates 40,000 notices for the year and four times that again
     if it notices instalments. This table returned the most recent 500 and the
     filters below looked only at those, so an officer checking a notice number a
     ratepayer had read down the phone was told the year held no such notice.
     Counted on its own endpoint so the register read is unchanged, and read once
     per year change rather than on every keystroke.
     A FAILED COUNT IS STILL NOT AN ERROR ON THIS SCREEN — the notices themselves
     loaded — but it used to be DROPPED, and dropping it took the completeness
     notice away with it, which is the whole defect restored by a second request
     failing. `countUnavailable()` keeps the notice and leaves out the one number
     it cannot print. See CappedRegisterNotice.tsx. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => { setCount(null); if (yearId) api.noticesCount(yearId).then(setCount).catch(() => setCount(countUnavailable())); }, [yearId]);
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch((e: any) => setLoadErr(e.message || String(e))); }, []);
  useEffect(() => { api.instalmentPlans().then((p) => { const d = p.find((x: any) => x.isDefault) || p[0]; if (d?.numberOfInstalments) setInstCount(Number(d.numberOfInstalments)); }).catch((e: any) => setLoadErr(e.message || String(e))); }, []);
  useEffect(() => { if (yearId) load(yearId); }, [yearId]);
  /* A refused generation used to be written into `msg`, which is the purple
     hint text beside the button that says how many notices went out. `genErr`
     is the refusal, in red. */
  const [genErr, setGenErr] = useState<string | null>(null);
  async function gen() { setBusy(true); setFlash(null); setGenErr(null); try { const r = await api.generateNotices(yearId, type, type === 'instalment' ? instSeq : undefined); setFlash(`Generated ${r.generated} ${type === 'instalment' ? `instalment ${instSeq}` : type} notice(s).`); await load(yearId); } catch (e: any) { setGenErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Panel title="Notice Dispatch" blurb="Generate rate and instalment notices in bulk for a year. An annual notice is a full statement listing every instalment; an instalment notice is a coupon for one instalment showing what's due (any part-payments already made are reflected, with the remainder carried forward). Open any notice to view, print or Save as PDF.">
      {flashRegion}
      {form.banner}
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4 lg-wrap">
        <label className="lg-hint lg-mb-0" htmlFor={form.id('yearId')}>Rating year<RequiredMark /></label>
        <select {...form.require('yearId', 'Rating year', yearId)} className="lg-input lg-mb-0 lg-rates-functions2__select-i8" value={yearId} onChange={(e) => setYearId(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select>
        <select aria-label="Notice type" className="lg-input lg-mb-0 lg-rates-functions2__select-i14" value={type} onChange={(e) => setType(e.target.value)}>{['annual', 'instalment', 'supplementary'].map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}</select>
        {type === 'instalment' && <select aria-label="Instalment number" className="lg-input lg-mb-0 lg-rates-functions2__select-i15" value={instSeq} onChange={(e) => setInstSeq(Number(e.target.value))}>{Array.from({ length: instCount }, (_, i) => i + 1).map((n) => <option key={n} value={n}>Instalment {n}</option>)}</select>}
        {canEdit && <button {...form.saveButton(gen, { busy })} className="lg-btn">{busy ? 'Generating…' : 'Generate notices'}</button>}
        {form.whyDisabled}
      </div>
      {genErr && <div className="lg-err" role="alert">{genErr}</div>}
      {!canEdit && <NoPerm action="generating a batch of notices" perm="rates.edit" />}
      {loadErr && <div className="lg-err" role="alert">{loadErr}</div>}
      <CappedRegisterNotice shown={rows.length} count={count} noun="notices"
        advice={<>Choose a different rating year above to move the window, or open the assessment from the Assessments register and print or reprint its notice from there.</>} />
      <table className="lg-table"><thead><tr><th className="lg-th--last">Notice #</th><th className="lg-th--last">Assessment</th><th className="lg-th--last">Property</th><th className="lg-th--last">Type</th><th className="lg-th--last">Issued</th><th className="lg-th--last lg-text-right" >Amount</th><th className="lg-th--last lg-rates-functions2__notice-dispatch-head-cell"></th></tr></thead>
        {/* ---- Opening a notice from the keyboard ---------------------------
            The row was a `<tr onClick>`: not focusable, no key handling, so the
            only way into a notice was a mouse (WCAG 2.1.1, Level A). The fix is
            NOT role="button" on the row, a row with a button role stops being a
            row and its cells lose the parent their implicit roles need. Instead
            the notice number in the first cell is a real button carrying the
            same action, and the row keeps its onClick for the mouse. */}
        <tbody>{rows.map((n) => <tr key={n.id} className="lg-pointer" onClick={() => setViewId(n.assessmentId)}><td className="lg-td lg-fw-600 lg-text-brand" ><button type="button" onClick={(e) => { e.stopPropagation(); setViewId(n.assessmentId); }} className="lg-p-0 lg-fw-600 lg-pointer lg-text-left lg-rates-functions2__notice-dispatch-btn">{n.noticeNumber}</button></td><td className="lg-td">{n.assessmentNumber}</td><td className="lg-td">{n.address || '—'}</td><td className="lg-td lg-capitalize" >{n.type}{n.instalmentSeq ? ` ${n.instalmentSeq}` : ''}</td><td className="lg-td">{fmtDate(n.issuedDate)}</td><td className="lg-td lg-text-right lg-fw-600" >{fmtMoney(n.amount)}</td><td className="lg-td lg-text-right" onClick={(e) => e.stopPropagation()}><button className="lg-btn--ghost" onClick={() => window.open(api.noticePrintUrl(n.id), '_blank')}>Print</button> <button className="lg-btn--ghost" onClick={() => window.open(api.asPdf(api.noticePrintUrl(n.id)), '_blank')}>PDF</button></td></tr>)}
          {rows.length === 0 && (loadErr
            ? <tr><td className="lg-td lg-text-danger" role="alert" colSpan={7}>{loadErr}</td></tr>
            : <tr><td className="lg-td" colSpan={7}>No notices for this year yet.</td></tr>)}</tbody></table>
      <NoticeProductionPanel yearId={yearId} canEdit={canEdit} instCount={instCount} />
      <AssessmentDrawers id={viewId} onClose={() => setViewId(null)} onChanged={() => yearId && load(yearId)} />
    </Panel>
  );
}

// ---- Imports (BPAY payments / VG valuations) — file + column mapping ---------
export function BpayImport({ canRun = true }: { canRun?: boolean }) {
  if (!canRun) return <Panel title="BPAY / Bank Payment Import" blurb="Import a payment spreadsheet and post the receipts to the ledger, matched to assessments by number."><NoPerm action="importing payments" perm="rates.receipt" /></Panel>;
  return (
    <FileImport
      title="BPAY / Bank Payment Import"
      blurb="Import a payment spreadsheet and post the receipts to the ledger, matched to assessments by number."
      templateName="bpay-payments-template.csv"
      fields={[
        { code: 'reference', label: 'Assessment number', required: true, aliases: ['assessment', 'ref', 'reference', 'number', 'biller reference', 'crn'] },
        { code: 'amount', label: 'Amount', required: true, aliases: ['paid', 'payment', 'value'] },
        { code: 'date', label: 'Payment date', aliases: ['paid date', 'date paid', 'when'] },
      ]}
      onImport={(rows) => api.importPayments(rows.map((r) => ({ reference: r.reference, amount: Number(r.amount), date: r.date })))}
      formatResult={(r) => `Applied ${r.applied} payment(s); ${r.unmatched} unmatched${r.unmatched ? ` (${r.unmatchedRefs.join(', ')})` : ''}.`}
    />
  );
}
export function VgImport({ canEdit = true }: { canEdit?: boolean }) {
  if (!canEdit) return <Panel title="Valuer General (VG) Import" blurb="Import land values from the Valuer General."><NoPerm action="importing valuations" perm="rates.edit" /></Panel>;
  return (
    <FileImport
      title="Valuer General (VG) Import"
      blurb="Import land values from the Valuer General and update the rateable value on each assessment (re-run the levy afterwards to apply the new values)."
      templateName="vg-valuations-template.csv"
      fields={[
        { code: 'reference', label: 'Assessment number', required: true, aliases: ['assessment', 'ref', 'number', 'property'] },
        { code: 'landValue', label: 'Land value', required: true, aliases: ['land value', 'lv', 'value', 'valuation', 'uv', 'unimproved value'] },
      ]}
      onImport={(rows) => api.importValuations(rows.map((r) => ({ reference: r.reference, landValue: Number(r.landValue) })))}
      /* THE ROWS THAT WERE NEITHER APPLIED NOR UNMATCHED USED TO BE INVISIBLE.
         This said "Updated N; M unmatched" and stopped, while the server silently
         dropped any row whose land value did not parse — a thousands separator, a
         blank cell, a footer line, a repeated heading. N + M was less than the
         file and nothing on this screen said so, which is how sixty properties
         end up levied on last year's valuation for a whole year. The server now
         returns `rows` and `skipped`, and this sentence accounts for the file. */
      formatResult={(r) => `Read ${r.rows ?? (Number(r.updated || 0) + Number(r.unmatched || 0))} row(s): updated ${r.updated} valuation(s); `
        + `${r.unmatched} unmatched${r.unmatched ? ` (${r.unmatchedRefs.join(', ')})` : ''}`
        + (r.skipped ? `; ${r.skipped} could not be read and were NOT applied — `
          + `${(r.skippedRows || []).map((s: any) => `row ${s.row} ${s.reference}: ${s.reason}`).join('; ')}`
          + `${(r.skippedRows || []).length < r.skipped ? ', and more' : ''}` : '')
        + '.'}
    />
  );
}

// ---- Import / Export ---------------------------------------------------------
export function ImportExport() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // This WAS `<a href="/api/grid/ALL_ASSESSMENTS/export.csv">`, and two separate
  // things were wrong with it. The URL is RELATIVE, so the browser resolved it
  // against the WEBSITE origin (:5173) instead of the API (:3000) — and there is
  // no /api proxy in vite.config.ts or serve.cjs, so staff got "Not found". Even
  // pointed at the API it carried no credentials, so it would then have been a
  // 401. `downloadCsv` is the one correct path for this: it fetches with the
  // session token attached and saves the response as a file. (Print/file links
  // that genuinely must open in a new tab use api.withToken(...) instead, which
  // is absolute and carries a short-lived GET-only download ticket.)
  async function exportCsv() {
    setBusy(true); setErr(null);
    try { await downloadCsv('ALL_ASSESSMENTS', {}, 'assessments.csv'); }
    catch (e: any) { setErr(e?.message || 'The export could not be downloaded.'); }
    finally { setBusy(false); }
  }
  return (
    <Panel title="Import / Export" blurb="Export the rate roll, or bring assessments in from a legacy system.">
      <div className="lg-flex lg-gap-3 lg-wrap">
        <button className="lg-btn" disabled={busy} onClick={exportCsv}>{busy ? 'Preparing…' : 'Export assessments (CSV)'}</button>
      </div>
      {err && <div className="lg-err lg-mt-3" role="alert">{err}</div>}
      <div className="lg-hint lg-mt-3 lg-rates-functions2__import-export-col">The export uses the same configurable grid as the Assessments register (the columns you've chosen there). Bulk import of assessments and opening balances from a legacy rating system uses the same column-mapped wizard as the other modules and is being wired next; VG valuations and BPAY payments can already be imported from their own tabs.</div>
    </Panel>
  );
}

// ---- S603 Certificates -------------------------------------------------------
export function S603Certs() {
  const [picked, setPicked] = useState<any>(null);
  const [cert, setCert] = useState<any>(null);
  const [issued, setIssued] = useState<any[]>([]);
  const [form, setForm] = useState<any>({});
  const [busy, setBusy] = useState(false);
  /* The receipt line ("Issued certificate S603-00412 — $95.00 receipted") had no
     timer, so it stayed under the button while the next certificate was being
     keyed, against the previous applicant's name. */
  const { setFlash, flashRegion } = useFlash('lg-mt-2 lg-mb-0');
  const [feeInfo, setFeeInfo] = useState<{ fee?: number | null; glAccount?: string | null } | null>(null);
  const [issueErr, setIssueErr] = useState<string | null>(null);
  /* None of the three loads below surfaced a failure. The worst of them is the
     certificate itself: `api.s603` had no catch at all, so a refused fetch left
     the screen sitting on the picker as though nothing had been chosen, and the
     fee load showed an em dash that reads as "no fee applies" rather than "the
     fee schedule did not load". A s603 certificate is a legal document issued
     for money; none of that may be guessed at. */
  const [err, setErr] = useState<string | null>(null);
  const loadIssued = (pid: string) => api.propertyCertificates(pid).then((cs) => setIssued(cs.filter((c) => c.typeCode === 'S603'))).catch((e: any) => setErr(e.message || String(e)));
  useEffect(() => { api.certificateTypes().then((ts) => setFeeInfo(ts.find((t) => t.code === 'S603') || null)).catch((e: any) => setErr(e.message || String(e))); }, []);
  useEffect(() => {
    setErr(null);
    if (picked) { api.s603(picked.id).then((c) => { setCert(c); if (c.propertyId) loadIssued(c.propertyId); }).catch((e: any) => setErr(e.message || String(e))); }
    else { setCert(null); setIssued([]); }
  }, [picked?.id]);
  /* A refused issue used to go into `msg`, the purple line under the button
     that otherwise reads "Issued certificate S603-00412 — $95.00 receipted".
     A s603 is a legal document issued for money; a refusal reported where a
     receipt is reported is the one thing this screen must not do. */
  async function issue() {
    if (!cert?.propertyId) { setFlash(null); setIssueErr('This assessment has no linked property to certify.'); return; }
    setBusy(true); setFlash(null); setIssueErr(null);
    try {
      const r = await api.issueCertificate({ propertyId: cert.propertyId, typeCode: 'S603', applicantName: form.applicant, applicantReference: form.reference, waiveFee: form.waive || undefined });
      setFlash(`Issued certificate ${r.certificateNumber}${r.feeWaived ? ' (fee waived)' : r.fee != null ? ` — ${fmtMoney(r.fee)} receipted` : ''}.`); setForm({}); await loadIssued(cert.propertyId);
      await ensureDownloadTicket();
      window.open(api.certificatePrintUrl(r.id), '_blank');
    } catch (e: any) { setIssueErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Panel title="Section 603 Certificates" blurb="Issue a Section 603 Certificate of the rates and charges owing on a property (the conveyancing rates certificate). Pick an assessment, enter the applicant and fee, and issue — a numbered, printable certificate is saved against the property.">
      <div className="lg-mb-4 lg-rates-functions2__write-offs-col"><AssessmentPicker value={picked} onPick={setPicked} /></div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {cert && (
        <div className="lg-flex lg-gap-5 lg-wrap lg-items-start">
          <div className="lg-rates-functions2__s603-certs-box lg-rates-functions2__div-i16">
            <div className="lg-text-white lg-fw-700 lg-rates-functions2__s603-certs-panel">Section 603 Certificate — {cert.assessmentNumber}</div>
            <div className="lg-p-4">
              <Row k="Property" v={cert.address || '—'} />
              <Row k="Title" v={cert.title || '—'} />
              <Row k="Ratepayer" v={cert.ratepayer || '—'} />
              <Row k="Rating category" v={cert.category || '—'} />
              <div className="lg-group-head lg-mt-4" >Current-year charges</div>
              <table className="lg-table"><tbody>{(cert.charges || []).map((ch: any, i: number) => <tr key={i}><td className="lg-td">{ch.charge}</td><td className="lg-td lg-text-right" >{fmtMoney(ch.amount)}</td></tr>)}</tbody></table>
              <div className="lg-flex lg-justify-between lg-mt-3 lg-fw-700 lg-text-brand lg-rates-functions2__s603-certs-panel-2">
                <span>Total rates &amp; charges owing</span><span>{fmtMoney(cert.balance)}</span>
              </div>
            </div>
          </div>
          <div className="lg-rates-functions2__s603-certs-col lg-rates-functions2__div-i17">
            <div className="lg-p-4 lg-rates-functions2__write-offs-card">
              <div className="lg-group-head lg-mt-0" >Issue certificate</div>
              <Field label="Applicant name"><input className="lg-input" value={form.applicant ?? ''} onChange={(e) => setForm({ ...form, applicant: e.target.value })} /></Field>
              <Field label="Applicant reference"><input className="lg-input" value={form.reference ?? ''} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></Field>
              <Field label="Fee">
                <div className={`lg-fs-lg lg-fw-600 ${(form.waive) ? 'lg-rates-functions2__div-i18--v1a' : 'lg-rates-functions2__div-i18--v1b'}`}>
                  {fmtMoney(feeInfo?.fee)}
                </div>
                <div className="lg-hint lg-mt-1" >From the adopted Fees &amp; Charges schedule; receipted to the ledger on issue.</div>
                <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mt-2">
                  <input type="checkbox" checked={!!form.waive} onChange={(e) => setForm({ ...form, waive: e.target.checked })} /> Waive fee (concession)
                </label>
              </Field>
              <button className="lg-btn" disabled={busy} onClick={issue}>{busy ? 'Issuing…' : 'Issue & print'}</button>
              {flashRegion}
              {issueErr && <div className="lg-err lg-mt-2 lg-mb-0" role="alert">{issueErr}</div>}
            </div>
            {issued.length > 0 && (<>
              <div className="lg-group-head">Previously issued</div>
              <table className="lg-table"><tbody>{issued.map((c) => (
                <tr key={c.id}><td className="lg-td lg-fw-600 lg-text-brand" >{c.certificateNumber}</td><td className="lg-td">{fmtDate(c.issuedAt)}</td>
                  <td className="lg-td lg-text-right" ><button className="lg-btn--sm lg-text-brand" onClick={async () => { await ensureDownloadTicket(); window.open(api.certificatePrintUrl(c.id), '_blank'); }}>Print</button></td></tr>
              ))}</tbody></table>
            </>)}
          </div>
        </div>
      )}
    </Panel>
  );
}

// ---- Small helpers -----------------------------------------------------------
function Field({ label, children, w }: { label: string; children: any; w?: number }) {
  return <div className={`lg-field lg-rates-functions2__div-i19 ${(w) ? '' : 'lg-rates-functions2__div-i19--v1b'}`} style={cssVars({ '--lg-rates-functions2-i19-width': cssPx(w) })}><label className="lg-label">{label}</label>{children}</div>;
}
function Row({ k, v }: { k: string; v: any }) {
  return <div className="lg-flex lg-rates-functions2__row-box"><div className="lg-text-muted lg-fs-md lg-rates-functions2__sale-case-drawer-input">{k}</div><div className="lg-flex-1 lg-fs-base">{v}</div></div>;
}
