import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, useFlash, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Drawer } from './Drawer';
import { RowCog } from './RowCog';
import { RegisterHead, RegisterScroll, HeadCol } from './GridChrome';
import { RequiredMark } from './Dialog';
import { InterestHoldsPanel } from './RatesExtras';
import './styles/screens/batch3.css';

const TABS = ['Financial Years', 'Rating Categories', 'Subcategories / Zones', 'Charges & Levies', 'Rate Configuration', 'Rebates & Concessions', 'Instalment Plans', 'Interest', 'GL Accounts'] as const;
type Tab = typeof TABS[number];

/** Rates configuration — the data-driven rating engine (years, categories,
 *  charge types and per-year rate rules). Edit/Delete via the standard cog menu;
 *  add/edit opens a drawer, consistent with the rest of the system. */
export function RateSetup() {
  const [tab, setTab] = useState<Tab>('Financial Years');
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 4-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  const flash = (m: string) => { setFlash(m); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Rates', 'Configuration')} />
      <div className="lg-flex lg-gap-0 lg-rate-setup__panel">
        {TABS.map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`lg-pointer lg-fs-md lg-fw-600 lg-nowrap lg-rate-setup__btn ${(tab === t) ? 'lg-rate-setup__button-i1--v1a' : 'lg-rate-setup__button-i1--v1b'}`}>{t}</button>
        ))}
      </div>
      {flashRegion}
      <div className="lg-p-4">
        {tab === 'Financial Years' && <Years flash={flash} />}
        {tab === 'Rating Categories' && <Categories flash={flash} />}
        {tab === 'Subcategories / Zones' && <Zones flash={flash} />}
        {tab === 'Charges & Levies' && <Charges flash={flash} />}
        {tab === 'Rate Configuration' && <Config flash={flash} />}
        {tab === 'Rebates & Concessions' && <Rebates flash={flash} />}
        {tab === 'Instalment Plans' && <InstalmentPlans flash={flash} />}
        {tab === 'Interest' && <InterestSettings flash={flash} />}
        {tab === 'Interest' && <div className="lg-mt-5"><h3 className="lg-fs-base lg-fw-700 lg-mb-2">Interest free periods for every assessment</h3><InterestHoldsPanel allAssessments /></div>}
        {tab === 'GL Accounts' && <GlAccounts flash={flash} />}
      </div>
    </div>
  );
}

// ---- Financial years ---------------------------------------------------------
function Years({ flash }: { flash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<any | null>(null);
  /* A refused delete used to close this confirm and flash the server's reason
     through the screen's GREEN banner, so "this category is in use" read as a
     confirmation that it had been deleted. The confirm stays open and says so. */
  const [delErr, setDelErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Had no catch: a failed load emptied the register silently.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.rateYears().then((r) => { setLoadErr(null); setRows(r); }).catch((e: any) => { setLoadErr(e.message || String(e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const open = (e: any) => { setErr(null); setEditing(e); };
  const save = async () => {
    const missing = ['code', 'startDate', 'endDate'].filter((k) => !editing[k]);
    if (missing.length) { setErr('Please fill in: ' + missing.map((m) => ({ code: 'Code', startDate: 'Start date', endDate: 'End date' } as any)[m]).join(', ') + '.'); return; }
    setSaving(true); setErr(null);
    try { await api.saveRateYear({ ...editing, label: editing.label || editing.code }); setEditing(null); await load(); flash('Financial year saved.'); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setSaving(false); }
  };
  const remove = async () => { setDelErr(null); try { await api.deleteRateYear(del.id); setDel(null); await load(); flash('Financial year deleted.'); } catch (e: any) { setDelErr(e.message || String(e)); } };
  return (
    <>
      <AddBar label="financial year" onAdd={() => open({ status: 'future' })} />
      <Table cols={['Code', 'Label', 'Start', 'End', 'Status', 'Peg %', 'Interest %', 'Current']}
        rows={rows.map((r) => [r.code, r.label, fmtDate(r.startDate), fmtDate(r.endDate), cap(r.status), r.ratePegPercent ?? '—', r.interestRatePercent ?? '—', r.isCurrent ? '★' : '',
          <RowCog actions={[{ label: 'Edit', onClick: () => open({ id: r.id, code: r.code, label: r.label, startDate: dt(r.startDate), endDate: dt(r.endDate), status: r.status, ratePegPercent: r.ratePegPercent, interestRatePercent: r.interestRatePercent, isCurrent: r.isCurrent }) }, { label: 'Delete', danger: true, onClick: () => setDel(r) }]} />])} error={loadErr} />
      {editing && <EditDrawer title={editing.id ? `Edit ${editing.code || 'financial year'}` : 'Add financial year'} onClose={() => setEditing(null)} onSave={save} saving={saving} error={err}>
        <Inp label="Code" req v={editing.code} on={(v) => setEditing({ ...editing, code: v })} ph="2026/27" />
        <Inp label="Label" v={editing.label} on={(v) => setEditing({ ...editing, label: v })} ph="2026/2027 Rating Year" />
        <Row2>
          <Inp label="Start date" req type="date" v={editing.startDate} on={(v) => setEditing({ ...editing, startDate: v })} />
          <Inp label="End date" req type="date" v={editing.endDate} on={(v) => setEditing({ ...editing, endDate: v })} />
        </Row2>
        <Row2>
          <Sel label="Status" v={editing.status} on={(v) => setEditing({ ...editing, status: v })} opts={['future', 'open', 'closed']} />
          <Inp label="Rate peg %" v={editing.ratePegPercent} on={(v) => setEditing({ ...editing, ratePegPercent: v })} ph="3.8" />
          <Inp label="Overdue interest %" v={editing.interestRatePercent} on={(v) => setEditing({ ...editing, interestRatePercent: v })} ph="10.5" />
        </Row2>
        <Chk label="This is the current rating year" v={!!editing.isCurrent} on={(v) => setEditing({ ...editing, isCurrent: v })} />
      </EditDrawer>}
      {del && <Confirm label={del.label || del.code} error={delErr} onCancel={() => { setDel(null); setDelErr(null); }} onConfirm={remove} />}
    </>
  );
}

// ---- Rating categories -------------------------------------------------------
function Categories({ flash }: { flash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<any | null>(null);
  /* A refused delete used to close this confirm and flash the server's reason
     through the screen's GREEN banner, so "this category is in use" read as a
     confirmation that it had been deleted. The confirm stays open and says so. */
  const [delErr, setDelErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Had no catch: a failed load emptied the register silently.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.rateCategories().then((r) => { setLoadErr(null); setRows(r); }).catch((e: any) => { setLoadErr(e.message || String(e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const open = (e: any) => { setErr(null); setEditing(e); };
  const save = async () => {
    if (!editing.code || !editing.name) { setErr('Code and Name are required.'); return; }
    setSaving(true); setErr(null);
    try { await api.saveRateCategory(editing); setEditing(null); await load(); flash('Category saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setSaving(false); }
  };
  const remove = async () => { setDelErr(null); try { await api.deleteRateCategory(del.id); setDel(null); await load(); flash('Category deleted.'); } catch (e: any) { setDelErr(e.message || String(e)); } };
  return (
    <>
      <AddBar label="category" onAdd={() => open({})} />
      <Table cols={['Code', 'Name', 'Description']}
        rows={rows.map((r) => [r.code, r.name, r.description || '—',
          <RowCog actions={[{ label: 'Edit', onClick: () => open({ id: r.id, code: r.code, name: r.name, description: r.description }) }, { label: 'Delete', danger: true, onClick: () => setDel(r) }]} />])} error={loadErr} />
      {editing && <EditDrawer title={editing.id ? `Edit ${editing.name || 'category'}` : 'Add rating category'} onClose={() => setEditing(null)} onSave={save} saving={saving} error={err}>
        <Inp label="Code" req v={editing.code} on={(v) => setEditing({ ...editing, code: v })} ph="RESIDENTIAL" />
        <Inp label="Name" req v={editing.name} on={(v) => setEditing({ ...editing, name: v })} ph="Residential" />
        <Inp label="Description" v={editing.description} on={(v) => setEditing({ ...editing, description: v })} />
      </EditDrawer>}
      {del && <Confirm label={del.name} error={delErr} onCancel={() => { setDel(null); setDelErr(null); }} onConfirm={remove} />}
    </>
  );
}

// ---- Zones / localities ------------------------------------------------------
function Zones({ flash }: { flash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<any | null>(null);
  /* A refused delete used to close this confirm and flash the server's reason
     through the screen's GREEN banner, so "this category is in use" read as a
     confirmation that it had been deleted. The confirm stays open and says so. */
  const [delErr, setDelErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Had no catch: a failed load emptied the register silently.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.rateZones().then((r) => { setLoadErr(null); setRows(r); }).catch((e: any) => { setLoadErr(e.message || String(e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const open = (e: any) => { setErr(null); setEditing(e); };
  const save = async () => {
    if (!editing.code || !editing.name) { setErr('Code and Name are required.'); return; }
    setSaving(true); setErr(null);
    try { await api.saveRateZone(editing); setEditing(null); await load(); flash('Zone saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setSaving(false); }
  };
  const remove = async () => { setDelErr(null); try { await api.deleteRateZone(del.id); setDel(null); await load(); flash('Zone deleted.'); } catch (e: any) { setDelErr(e.message || String(e)); } };
  return (
    <>
      <div className="lg-hint lg-mb-3 lg-rate-setup__zones-max-w-720">Subcategories (zones or localities) let you rate differently within a category, for example Residential, Lockhart and Residential, The Rock, or Business in the town centre at a different rate from other Business land. Set a zone on an assessment, then add a zone-specific rate rule under Rate Configuration; assessments without a matching zone rule use the category default.</div>
      <AddBar label="subcategory" onAdd={() => open({})} />
      <Table cols={['Code', 'Name', 'Description']}
        rows={rows.map((r) => [r.code, r.name, r.description || '—',
          <RowCog actions={[{ label: 'Edit', onClick: () => open({ id: r.id, code: r.code, name: r.name, description: r.description }) }, { label: 'Delete', danger: true, onClick: () => setDel(r) }]} />])} error={loadErr} />
      {editing && <EditDrawer title={editing.id ? `Edit ${editing.name || 'zone'}` : 'Add a subcategory'} onClose={() => setEditing(null)} onSave={save} saving={saving} error={err}>
        <Inp label="Code" req v={editing.code} on={(v) => setEditing({ ...editing, code: v })} ph="CBD" />
        <Inp label="Name" req v={editing.name} on={(v) => setEditing({ ...editing, name: v })} ph="Central Business" />
        <Inp label="Description" v={editing.description} on={(v) => setEditing({ ...editing, description: v })} />
      </EditDrawer>}
      {del && <Confirm label={del.name} error={delErr} onCancel={() => { setDel(null); setDelErr(null); }} onConfirm={remove} />}
    </>
  );
}

// ---- Charges & levies --------------------------------------------------------
const KINDS = ['general', 'differential', 'municipal', 'service', 'special', 'environmental', 'waste', 'water', 'sewer', 'drainage', 'fire', 'esl', 'transport', 'other'];
const METHODS = ['ad_valorem', 'base', 'minimum', 'fixed', 'per_area', 'tiered'];
function Charges({ flash }: { flash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<any | null>(null);
  /* A refused delete used to close this confirm and flash the server's reason
     through the screen's GREEN banner, so "this category is in use" read as a
     confirmation that it had been deleted. The confirm stays open and says so. */
  const [delErr, setDelErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Had no catch: a failed load emptied the register silently.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.rateCharges().then((r) => { setLoadErr(null); setRows(r); }).catch((e: any) => { setLoadErr(e.message || String(e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const open = (e: any) => { setErr(null); setEditing(e); };
  const save = async () => {
    if (!editing.code || !editing.name) { setErr('Code and Name are required.'); return; }
    setSaving(true); setErr(null);
    try { await api.saveRateCharge(editing); setEditing(null); await load(); flash('Charge saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setSaving(false); }
  };
  const remove = async () => { setDelErr(null); try { await api.deleteRateCharge(del.id); setDel(null); await load(); flash('Charge deleted.'); } catch (e: any) { setDelErr(e.message || String(e)); } };
  return (
    <>
      <AddBar label="charge / levy" onAdd={() => open({ chargeKind: 'general', calcMethod: 'ad_valorem' })} />
      <Table cols={['Code', 'Name', 'Kind', 'Method', 'Basis', 'Unit']}
        rows={rows.map((r) => [r.code, r.name, r.chargeKind, r.calcMethod, r.valueBasis || '—', r.unit || '—',
          <RowCog actions={[{ label: 'Edit', onClick: () => open({ id: r.id, code: r.code, name: r.name, chargeKind: r.chargeKind, calcMethod: r.calcMethod, valueBasis: r.valueBasis, unit: r.unit }) }, { label: 'Delete', danger: true, onClick: () => setDel(r) }]} />])} error={loadErr} />
      {editing && <EditDrawer title={editing.id ? `Edit ${editing.name || 'charge'}` : 'Add charge / levy'} onClose={() => setEditing(null)} onSave={save} saving={saving} error={err}>
        <Inp label="Code" req v={editing.code} on={(v) => setEditing({ ...editing, code: v })} ph="ORD_GEN" />
        <Inp label="Name" req v={editing.name} on={(v) => setEditing({ ...editing, name: v })} ph="Ordinary Rate" />
        <Row2>
          <Sel label="Kind" v={editing.chargeKind} on={(v) => setEditing({ ...editing, chargeKind: v })} opts={KINDS} />
          <Sel label="Calculation method" v={editing.calcMethod} on={(v) => setEditing({ ...editing, calcMethod: v })} opts={METHODS} />
        </Row2>
        <Row2>
          <Inp label="Value basis" v={editing.valueBasis} on={(v) => setEditing({ ...editing, valueBasis: v })} ph="land_value" />
          <Inp label="Unit" v={editing.unit} on={(v) => setEditing({ ...editing, unit: v })} ph="per service" />
        </Row2>
        <Row2>
          <Sel label="Penalty interest on this charge" v={editing.interestExempt ? 'exempt' : 'charged'} on={(v) => setEditing({ ...editing, interestExempt: v === 'exempt' })} opts={[{ v: 'charged', l: 'Charged' }, { v: 'exempt', l: 'Exempt' }]} />
          <Inp label="Its own interest rate % (blank for the year's)" v={editing.interestRatePercent ?? ''} on={(v) => setEditing({ ...editing, interestRatePercent: v })} ph="" />
        </Row2>
      </EditDrawer>}
      {del && <Confirm label={del.name} error={delErr} onCancel={() => { setDel(null); setDelErr(null); }} onConfirm={remove} />}
    </>
  );
}

// ---- Per-year rate configuration --------------------------------------------
function Config({ flash }: { flash: (m: string) => void }) {
  const [years, setYears] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [charges, setCharges] = useState<any[]>([]);
  const [zones, setZones] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<any | null>(null);
  /* A refused delete used to close this confirm and flash the server's reason
     through the screen's GREEN banner, so "this category is in use" read as a
     confirmation that it had been deleted. The confirm stays open and says so. */
  const [delErr, setDelErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Had no catch: a failed load emptied the register silently.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  /* The four lists a rate rule is built from. None of them had a catch either,
     so a failed load left the year selector and the Category / Charge / Zone
     dropdowns empty and no rule could be written, with nothing on screen saying
     why.

     Kept APART from `loadErr`. `loadErr` is the rate-rule register's own
     failure and is what the table below prints in place of its rows; a dropdown
     that could not be filled is a different fact about a different fetch, and
     routing it into the table would have said "this year has no rate rules"
     when what actually failed was the list of categories. */
  const [listsErr, setListsErr] = useState<string | null>(null);
  useEffect(() => {
    const fail = (e: any) => setListsErr(e.message || String(e));
    api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); }).catch(fail);
    api.rateCategories().then(setCats).catch(fail); api.rateCharges().then(setCharges).catch(fail); api.rateZones().then(setZones).catch(fail);
  }, []);
  const load = (yid: string) => api.rateConfig(yid).then((r) => { setLoadErr(null); setRows(r); }).catch((e: any) => { setLoadErr(e.message || String(e)); setRows([]); });
  useEffect(() => { if (yearId) load(yearId); }, [yearId]);

  const open = (e: any) => { setErr(null); setEditing(e); };
  const save = async () => {
    if (!editing.ratingCategoryId || !editing.rateChargeId) { setErr('Choose a Category and a Charge.'); return; }
    setSaving(true); setErr(null);
    try { await api.saveRateConfig({ ...editing, financialYearId: yearId }); setEditing(null); await load(yearId); flash('Rate rule saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setSaving(false); }
  };
  const remove = async () => { setDelErr(null); try { await api.deleteRateConfig(del.id); setDel(null); await load(yearId); flash('Rate rule deleted.'); } catch (e: any) { setDelErr(e.message || String(e)); } };

  return (
    <>
      {listsErr && <div className="lg-err" role="alert">The financial years, categories, charges or zones could not be loaded, so the pickers below may be empty and a rate rule cannot be written. {listsErr}</div>}
      <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-mb-3 lg-wrap">
        <div className="lg-flex lg-items-center lg-gap-3">
          <label className="lg-label lg-mb-0" >Financial year</label>
          <select aria-label="Financial year" className="lg-input lg-mb-0 lg-rate-setup__config-max-w-220" value={yearId} onChange={(e) => setYearId(e.target.value)}>
            {years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}
          </select>
        </div>
        <button className="lg-btn" onClick={() => open({ adValorem: true })}>+ Add rate rule</button>
      </div>

      <Table cols={['Category', 'Subcategory', 'Charge', 'Method', 'Rate in $', 'Base', 'Minimum', 'Fixed', 'Rebate?', 'Pegged?']}
        rows={rows.map((r) => [r.categoryName, r.zoneName || <span className="lg-text-muted">all</span>, r.chargeName, r.adValorem ? 'ad valorem' : 'fixed', r.rateInDollar ?? '—', fmtMoney(r.baseAmount), fmtMoney(r.minimumAmount), fmtMoney(r.fixedAmount), r.rebateEligible ? '✓' : '—', r.capEligible ? '✓' : '—',
          <RowCog actions={[{ label: 'Edit', onClick: () => open({ id: r.id, ratingCategoryId: r.ratingCategoryId, rateChargeId: r.rateChargeId, ratingZoneId: r.ratingZoneId, adValorem: r.adValorem, rateInDollar: r.rateInDollar, baseAmount: r.baseAmount, minimumAmount: r.minimumAmount, fixedAmount: r.fixedAmount, rebateEligible: r.rebateEligible, capEligible: r.capEligible }) }, { label: 'Delete', danger: true, onClick: () => setDel(r) }]} />])} error={loadErr} />

      {editing && <EditDrawer title={editing.id ? 'Edit rate rule' : 'Add rate rule'} onClose={() => setEditing(null)} onSave={save} saving={saving} error={err}>
        <div className="lg-hint lg-mb-3" >For {years.find((y) => y.id === yearId)?.code}.</div>
        <Sel label="Category" req v={editing.ratingCategoryId} on={(v) => setEditing({ ...editing, ratingCategoryId: v })} opts={cats.map((c) => ({ v: c.id, l: c.name }))} />
        <Sel label="Subcategory (blank = the whole category)" v={editing.ratingZoneId} on={(v) => setEditing({ ...editing, ratingZoneId: v })} opts={zones.map((z) => ({ v: z.id, l: z.name }))} />
        <Sel label="Charge" req v={editing.rateChargeId} on={(v) => setEditing({ ...editing, rateChargeId: v })} opts={charges.map((c) => ({ v: c.id, l: c.name }))} />
        <Chk label="Ad valorem (rate applied to the value)" v={editing.adValorem !== false} on={(v) => setEditing({ ...editing, adValorem: v })} />
        {editing.adValorem !== false ? <Row2>
          <Inp label="Rate in $" v={editing.rateInDollar} on={(v) => setEditing({ ...editing, rateInDollar: v })} ph="0.00184" />
          <Inp label="Base amount $" v={editing.baseAmount} on={(v) => setEditing({ ...editing, baseAmount: v })} />
          <Inp label="Minimum $" v={editing.minimumAmount} on={(v) => setEditing({ ...editing, minimumAmount: v })} />
        </Row2> : <Inp label="Fixed amount $" v={editing.fixedAmount} on={(v) => setEditing({ ...editing, fixedAmount: v })} ph="480" />}
        <Chk label="Pensioner / special rebate can apply to this charge" v={!!editing.rebateEligible} on={(v) => setEditing({ ...editing, rebateEligible: v })} />
        <Chk label="Subject to the rate peg (cap the increase over last year)" v={!!editing.capEligible} on={(v) => setEditing({ ...editing, capEligible: v })} />
      </EditDrawer>}
      {del && <Confirm label={`${del.categoryName} · ${del.chargeName}`} error={delErr} onCancel={() => { setDel(null); setDelErr(null); }} onConfirm={remove} />}
    </>
  );
}

// ---- Pensioner & special rebates --------------------------------------------
const REBATE_TYPES = [{ v: 'pensioner', l: 'Pensioner' }, { v: 'special', l: 'Special / hardship' }, { v: 'extra_pension', l: 'Extra pension' }];
const REBATE_BASES = [{ v: 'percentage', l: 'Percentage of eligible rates' }, { v: 'flat', l: 'Flat amount' }, { v: 'combination', l: 'Flat + percentage' }];
function Rebates({ flash }: { flash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<any | null>(null);
  /* A refused delete used to close this confirm and flash the server's reason
     through the screen's GREEN banner, so "this category is in use" read as a
     confirmation that it had been deleted. The confirm stays open and says so. */
  const [delErr, setDelErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Had no catch: a failed load emptied the register silently.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.rateRebates().then((r) => { setLoadErr(null); setRows(r); }).catch((e: any) => { setLoadErr(e.message || String(e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const open = (e: any) => { setErr(null); setEditing(e); };
  const save = async () => {
    if (!editing.code || !editing.name) { setErr('Code and Name are required.'); return; }
    setSaving(true); setErr(null);
    try { await api.saveRateRebate(editing); setEditing(null); await load(); flash('Rebate saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setSaving(false); }
  };
  const remove = async () => { setDelErr(null); try { await api.deleteRateRebate(del.id); setDel(null); await load(); flash('Rebate deleted.'); } catch (e: any) { setDelErr(e.message || String(e)); } };
  const basisLabel = (r: any) => r.calcBasis === 'flat' ? fmtMoney(r.flatAmount) : r.calcBasis === 'combination' ? `${fmtMoney(r.flatAmount)} + ${r.percent}%` : `${r.percent}%`;
  return (
    <>
      <div className="lg-hint lg-mb-3 lg-rate-setup__zones-max-w-720">Rebates and concessions reduce the rates on eligible assessments. A rebate is granted on an assessment (see the assessment’s Edit screen), and applies to the charges you’ve marked “rebate-eligible” under Rate Configuration. The government/council split is tracked for reporting.</div>
      <AddBar label="rebate / concession" onAdd={() => open({ rebateType: 'pensioner', calcBasis: 'percentage', governmentSharePercent: 0 })} />
      <Table cols={['Code', 'Name', 'Type', 'Basis', 'Max', 'Govt share', 'Active']}
        rows={rows.map((r) => [r.code, r.name, cap(r.rebateType?.replace('_', ' ')), basisLabel(r), fmtMoney(r.maxAmount), r.governmentSharePercent ? `${r.governmentSharePercent}%` : '—', r.isActive ? '✓' : '—',
          <RowCog actions={[
            { label: 'Edit', onClick: () => open({ id: r.id, code: r.code, name: r.name, rebateType: r.rebateType, calcBasis: r.calcBasis, percent: r.percent, maxAmount: r.maxAmount, flatAmount: r.flatAmount, governmentSharePercent: r.governmentSharePercent, proRata: r.proRata, isActive: r.isActive, notes: r.notes }) },
            { label: 'Delete', danger: true, onClick: () => setDel(r) }]} />])} error={loadErr} />
      {editing && <EditDrawer title={editing.id ? `Edit ${editing.name || 'rebate'}` : 'Add rebate / concession'} onClose={() => setEditing(null)} onSave={save} saving={saving} error={err}>
        <Row2>
          <Inp label="Code" req v={editing.code} on={(v) => setEditing({ ...editing, code: v })} ph="NSW_PENSIONER" />
          <Sel label="Type" v={editing.rebateType} on={(v) => setEditing({ ...editing, rebateType: v })} opts={REBATE_TYPES} />
        </Row2>
        <Inp label="Name" req v={editing.name} on={(v) => setEditing({ ...editing, name: v })} ph="NSW Pensioner Concession" />
        <Sel label="Calculation basis" v={editing.calcBasis} on={(v) => setEditing({ ...editing, calcBasis: v })} opts={REBATE_BASES} />
        <Row2>
          {editing.calcBasis !== 'flat' && <Inp label="Percentage %" v={editing.percent} on={(v) => setEditing({ ...editing, percent: v })} ph="50" />}
          {editing.calcBasis !== 'percentage' && <Inp label="Flat amount $" v={editing.flatAmount} on={(v) => setEditing({ ...editing, flatAmount: v })} ph="250" />}
          <Inp label="Maximum $ (cap)" v={editing.maxAmount} on={(v) => setEditing({ ...editing, maxAmount: v })} ph="250" />
        </Row2>
        <Inp label="Government-funded share %" v={editing.governmentSharePercent} on={(v) => setEditing({ ...editing, governmentSharePercent: v })} ph="55" />
        <Chk label="Pro-rata by eligibility period" v={!!editing.proRata} on={(v) => setEditing({ ...editing, proRata: v })} />
        <Chk label="Active" v={editing.isActive !== false} on={(v) => setEditing({ ...editing, isActive: v })} />
        <Inp label="Notes" v={editing.notes} on={(v) => setEditing({ ...editing, notes: v })} />
      </EditDrawer>}
      {del && <Confirm label={del.name} error={delErr} onCancel={() => { setDel(null); setDelErr(null); }} onConfirm={remove} />}
    </>
  );
}

// ---- Instalment plans --------------------------------------------------------
const MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function InstalmentPlans({ flash }: { flash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<any | null>(null);
  /* A refused delete used to close this confirm and flash the server's reason
     through the screen's GREEN banner, so "this category is in use" read as a
     confirmation that it had been deleted. The confirm stays open and says so. */
  const [delErr, setDelErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Had no catch: a failed load emptied the register silently.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.instalmentPlans().then((r) => { setLoadErr(null); setRows(r); }).catch((e: any) => { setLoadErr(e.message || String(e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const open = (e: any) => { setErr(null); setEditing(e); };
  const setLine = (i: number, patch: any) => setEditing((ed: any) => ({ ...ed, lines: ed.lines.map((l: any, j: number) => j === i ? { ...l, ...patch } : l) }));
  const addLine = () => setEditing((ed: any) => ({ ...ed, lines: [...(ed.lines || []), { dueMonth: 8, dueDay: 31, percent: 25 }] }));
  const rmLine = (i: number) => setEditing((ed: any) => ({ ...ed, lines: ed.lines.filter((_: any, j: number) => j !== i) }));
  const save = async () => {
    if (!editing.code || !editing.name) { setErr('Code and Name are required.'); return; }
    setSaving(true); setErr(null);
    try { await api.saveInstalmentPlan(editing); setEditing(null); await load(); flash('Instalment plan saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setSaving(false); }
  };
  const remove = async () => { setDelErr(null); try { await api.deleteInstalmentPlan(del.id); setDel(null); await load(); flash('Instalment plan deleted.'); } catch (e: any) { setDelErr(e.message || String(e)); } };
  const pctTotal = (editing?.lines || []).reduce((s: number, l: any) => s + Number(l.percent || 0), 0);
  return (
    <>
      <div className="lg-hint lg-mb-3 lg-rate-setup__zones-max-w-720">Instalment plans set the due dates and the share of the year’s net levy payable at each instalment. The default plan applies to every assessment unless one is chosen on the assessment. Due dates roll into the next calendar year for Jan–Jun months.</div>
      <AddBar label="instalment plan" onAdd={() => open({ graceDays: 0, lines: [{ dueMonth: 8, dueDay: 31, percent: 25 }, { dueMonth: 11, dueDay: 30, percent: 25 }, { dueMonth: 2, dueDay: 28, percent: 25 }, { dueMonth: 5, dueDay: 31, percent: 25 }] })} />
      <Table cols={['Code', 'Name', 'Instalments', 'Grace days', 'Due dates', 'Default']}
        rows={rows.map((r) => [r.code, r.name, r.numberOfInstalments, r.graceDays, (r.lines || []).map((l: any) => `${l.dueDay} ${MONTHS[l.dueMonth]}`).join(', '), r.isDefault ? '★' : '',
          <RowCog actions={[
            { label: 'Edit', onClick: () => open({ id: r.id, code: r.code, name: r.name, graceDays: r.graceDays, adminFee: r.adminFee, interestRatePercent: r.interestRatePercent, isDefault: r.isDefault, isActive: r.isActive, notes: r.notes, lines: (r.lines || []).map((l: any) => ({ dueMonth: l.dueMonth, dueDay: l.dueDay, percent: l.percent })) }) },
            { label: 'Delete', danger: true, onClick: () => setDel(r) }]} />])} error={loadErr} />
      {editing && <EditDrawer title={editing.id ? `Edit ${editing.name || 'plan'}` : 'Add instalment plan'} onClose={() => setEditing(null)} onSave={save} saving={saving} error={err}>
        <Row2>
          <Inp label="Code" req v={editing.code} on={(v) => setEditing({ ...editing, code: v })} ph="NSW_QUARTERLY" />
          <Inp label="Grace days" v={editing.graceDays} on={(v) => setEditing({ ...editing, graceDays: v })} ph="0" />
          <Inp label="Fee on each instalment after the first ($, WA)" v={editing.adminFee} on={(v) => setEditing({ ...editing, adminFee: v })} ph="0" />
          <Inp label="Instalment interest (% a year, WA)" v={editing.interestRatePercent} on={(v) => setEditing({ ...editing, interestRatePercent: v })} ph="0" />
        </Row2>
        <Inp label="Name" req v={editing.name} on={(v) => setEditing({ ...editing, name: v })} ph="NSW Quarterly (4 instalments)" />
        <div className="lg-label lg-mt-2" >Instalments <span className={`lg-fw-400 ${(pctTotal === 100) ? 'lg-rate-setup__span-i2--v1a' : 'lg-rate-setup__span-i2--v1b'}`}>· total {pctTotal}%{pctTotal !== 100 ? ' (must be 100%)' : ''}</span></div>
        <table className="lg-table lg-mb-2" >
          <thead><tr><th className="lg-th--last">#</th><th className="lg-th--last">Due month</th><th className="lg-th--last">Due day</th><th className="lg-th--last">% of levy</th><th className="lg-th--last lg-rate-setup__instalment-plans-w-40"></th></tr></thead>
          <tbody>
            {(editing.lines || []).map((l: any, i: number) => (
              <tr key={i}>
                <td className="lg-td">{i + 1}</td>
                <td className="lg-td"><select className="lg-input lg-mb-0" value={l.dueMonth} onChange={(e) => setLine(i, { dueMonth: Number(e.target.value) })}>{MONTHS.slice(1).map((m, j) => <option key={j} value={j + 1}>{m}</option>)}</select></td>
                <td className="lg-td"><input className="lg-input lg-mb-0 lg-rate-setup__instalment-plans-w-70" value={l.dueDay} onChange={(e) => setLine(i, { dueDay: Number(e.target.value) })} /></td>
                <td className="lg-td"><input className="lg-input lg-mb-0 lg-rate-setup__instalment-plans-w-80" value={l.percent} onChange={(e) => setLine(i, { percent: Number(e.target.value) })} /></td>
                <td className="lg-td"><button className="lg-btn--ghost lg-text-danger lg-rate-setup__instalment-plans-btn" aria-label={`Remove instalment ${i + 1}`} title="Remove this instalment" onClick={() => rmLine(i)}><span aria-hidden="true">✕</span></button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="lg-btn--ghost" onClick={addLine}>+ Add instalment</button>
        <div className="lg-mt-3"><Chk label="Make this the default plan" v={!!editing.isDefault} on={(v) => setEditing({ ...editing, isDefault: v })} /></div>
      </EditDrawer>}
      {del && <Confirm label={del.name} error={delErr} onCancel={() => { setDel(null); setDelErr(null); }} onConfirm={remove} />}
    </>
  );
}

// ---- Interest settings -------------------------------------------------------
function InterestSettings({ flash }: { flash: (m: string) => void }) {
  const [s, setS] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { api.rateSettings().then(setS).catch((e) => setErr(String(e.message || e))); }, []);
  const save = async () => {
    setSaving(true); setErr(null);
    try { await api.saveRateSettings(s); flash('Interest settings saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setSaving(false); }
  };
  if (!s) return <div className="lg-hint">{err ? <span className="lg-text-danger">{err}</span> : 'Loading…'}</div>;
  return (
    <div className="lg-rate-setup__interest-settings-max-w-620">
      <div className="lg-hint lg-mb-4" >How overdue interest is calculated on unpaid rates. The interest <b>rate</b> is set per financial year (Financial Years tab, “Overdue interest %”) — NSW councils use the Minister’s maximum each year. These settings control the method. Run interest from the <b>Interest Run</b> screen.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Row2>
        <Sel label="Calculation method" v={s.interestMethod} on={(v) => setS({ ...s, interestMethod: v })} opts={[{ v: 'daily', l: 'Daily (simple)' }, { v: 'monthly', l: 'Monthly' }]} />
        <Inp label="Default interest rate % (fallback)" v={s.defaultInterestRate} on={(v) => setS({ ...s, defaultInterestRate: v })} ph="10.5" />
      </Row2>
      <Row2>
        <Inp label="Minimum balance to charge $" v={s.interestMinBalance} on={(v) => setS({ ...s, interestMinBalance: v })} ph="1.00" />
        <Inp label="Grace days after due date" v={s.interestGraceDays} on={(v) => setS({ ...s, interestGraceDays: v })} ph="0" />
      </Row2>
      <Row2>
        <Sel label="Interest on legal and recovery fees" v={s.interestOnLegalFees === false ? 'no' : 'yes'} on={(v) => setS({ ...s, interestOnLegalFees: v === 'yes' })} opts={[{ v: 'yes', l: 'Charged' }, { v: 'no', l: 'Not charged' }]} />
        <Sel label="Interest on interest already charged" v={s.interestOnInterest === false ? 'no' : 'yes'} on={(v) => setS({ ...s, interestOnInterest: v === 'yes' })} opts={[{ v: 'yes', l: 'Charged' }, { v: 'no', l: 'Not charged' }]} />
      </Row2>
      <div className="lg-hint lg-mb-2" >A charge can be exempt from penalty interest, or carry its own rate, on the Charges tab.</div>
      <div className="lg-group-head lg-mt-4" >Payment allocation</div>
      <div className="lg-hint lg-mb-2" >The order payments &amp; write-offs are applied across an assessment’s balance fields. Drag-free ordering: the balance breakdown on each assessment uses this sequence.</div>
      <AllocationOrder value={s.paymentAllocation || 'interest,legal,arrears,current'} onChange={(v) => setS({ ...s, paymentAllocation: v })} />
      <button className="lg-btn lg-mt-4" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save interest & allocation settings'}</button>
    </div>
  );
}

// A simple up/down orderer for the payment-allocation buckets.
const BUCKET_LABELS: Record<string, string> = { interest: 'Interest', legal: 'Legal fees', land: 'One-off land charges', arrears: 'Arrears', current: 'Current levy', other: 'Other' };
function AllocationOrder({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const all = ['interest', 'legal', 'land', 'arrears', 'current', 'other'];
  let order = value.split(',').map((x) => x.trim()).filter((x) => all.includes(x));
  for (const k of all) if (!order.includes(k)) order.push(k);
  const move = (i: number, d: number) => {
    const j = i + d; if (j < 0 || j >= order.length) return;
    const n = order.slice(); [n[i], n[j]] = [n[j], n[i]]; onChange(n.join(','));
  };
  return (
    <div className="lg-rate-setup__allocation-order-max-w-360">
      {order.map((k, i) => (
        <div key={k} className="lg-flex lg-items-center lg-justify-between lg-mb-2 lg-rate-setup__allocation-order-panel">
          <span className="lg-fs-base"><b className="lg-text-brand">{i + 1}.</b> {BUCKET_LABELS[k]}</span>
          {/* The two arrows are a single glyph each, so the arrow WAS the whole
              accessible name: a screen reader read "up arrow, button" twice per
              row and there was nothing to say what would move, or where to.
              WCAG 4.1.2 Name, Role, Value, Level A. */}
          <span>
            <button className="lg-btn--ghost lg-rate-setup__instalment-plans-btn" aria-label={`Move ${BUCKET_LABELS[k]} up`} title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button className="lg-btn--ghost lg-ml-1 lg-rate-setup__instalment-plans-btn" aria-label={`Move ${BUCKET_LABELS[k]} down`} title="Move down" disabled={i === order.length - 1} onClick={() => move(i, 1)}>↓</button>
          </span>
        </div>
      ))}
    </div>
  );
}

// ---- GL accounts + posting rules ---------------------------------------------
const ACCT_TYPES = ['asset', 'liability', 'income', 'expense', 'equity'];
function GlAccounts({ flash }: { flash: (m: string) => void }) {
  const [accts, setAccts] = useState<any[]>([]);
  const [rules, setRules] = useState<any[]>([]);
  const [editing, setEditing] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<any | null>(null);
  /* A refused delete used to close this confirm and flash the server's reason
     through the screen's GREEN banner, so "this category is in use" read as a
     confirmation that it had been deleted. The confirm stays open and says so. */
  const [delErr, setDelErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Neither load had a catch, so a refused or failed fetch left the chart of
  // accounts and the posting rules both empty with nothing said, and the rules
  // table read as "this council has configured no GL postings".
  /* Kept apart from `err`, which is the edit drawer's validation message. This
     one is about the SCREEN: neither load had a catch, so a refused or failed
     fetch left the chart of accounts and the posting rules both empty with
     nothing said, and the rules table read as "this council has configured no
     GL postings at all". */
  /* Two registers, two fetches, so two errors. They shared one `loadErr`, and
     because the accounts fetch CLEARED it on success while the rules fetch did
     not, whichever of the pair finished last decided what the screen said: a
     refused posting-rules read was wiped by a chart of accounts that arrived a
     moment later, and the rules table went back to reading as "this council has
     configured no GL postings at all". */
  const [acctsErr, setAcctsErr] = useState<string | null>(null);
  const [rulesErr, setRulesErr] = useState<string | null>(null);
  const load = () => {
    api.glAccounts().then((r) => { setAcctsErr(null); setAccts(r); }).catch((e: any) => { setAccts([]); setAcctsErr(e.message || String(e)); });
    api.glRules().then((r) => { setRulesErr(null); setRules(r); }).catch((e: any) => { setRules([]); setRulesErr(e.message || String(e)); });
  };
  useEffect(() => { load(); }, []);
  const open = (e: any) => { setErr(null); setEditing(e); };
  const save = async () => {
    if (!editing.code || !editing.name) { setErr('Code and Name are required.'); return; }
    setSaving(true); setErr(null);
    try { await api.saveGlAccount(editing); setEditing(null); await load(); flash('Account saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setSaving(false); }
  };
  const remove = async () => { setDelErr(null); try { await api.deleteGlAccount(del.id); setDel(null); await load(); flash('Account deleted.'); } catch (e: any) { setDelErr(e.message || String(e)); } };
  /* This write had NO catch. Choosing a debit or credit account for a posting
     rule fired the save and reloaded; when the server refused, the rejection
     went nowhere, the reload put the OLD account back in the dropdown, and the
     officer was left watching their choice silently revert with no explanation.
     On a posting rule that is money going to the wrong ledger account.

     It is held in its OWN state rather than in the rules register's load error,
     because the `finally` below reloads the rules and a successful reload would
     otherwise clear the very refusal this was written to show. */
  const [ruleSaveErr, setRuleSaveErr] = useState<string | null>(null);
  const setRule = async (rule: any, field: string, value: string) => {
    setRuleSaveErr(null);
    try { await api.saveGlRule({ eventCode: rule.eventCode, description: rule.description, debitAccountId: field === 'debit' ? value : rule.debitAccountId, creditAccountId: field === 'credit' ? value : rule.creditAccountId }); }
    catch (e: any) { setRuleSaveErr(e.message || String(e)); }
    finally { load(); }
  };
  return (
    <>
      <div className="lg-hint lg-mb-3 lg-rate-setup__gl-accounts-max-w-760">The chart of accounts and posting rules used when rates activity is posted to the general ledger (Rates → General Ledger). Each rates event debits and credits the accounts below.</div>
      {ruleSaveErr && <div className="lg-err" role="alert">The posting rule was not saved, so the account on it is still the one that was set before. {ruleSaveErr}</div>}
      <div className="lg-group-head">Chart of accounts</div>
      <AddBar label="account" onAdd={() => open({ accountType: 'asset', normalSide: 'debit' })} />
      <Table cols={['Code', 'Name', 'Type', 'Normal side', 'Control']}
        rows={accts.map((a) => [a.code, a.name, a.accountType, a.normalSide, a.isControl ? '★' : '',
          <RowCog actions={[{ label: 'Edit', onClick: () => open({ id: a.id, code: a.code, name: a.name, accountType: a.accountType, normalSide: a.normalSide, isControl: a.isControl, sortOrder: a.sortOrder }) }, { label: 'Delete', danger: true, onClick: () => setDel(a) }]} />])} error={acctsErr} />

      <div className="lg-group-head lg-mt-5" >Posting rules</div>
      {rulesErr && <div className="lg-err" role="alert">The posting rules could not be loaded, so none are listed below. This is not the same as the council having configured none. {rulesErr}</div>}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Event</th><th className="lg-th--last">Debit account</th><th className="lg-th--last">Credit account</th></tr></thead>
        <tbody>
          {rules.map((r) => (
            <tr key={r.eventCode}>
              <td className="lg-td"><b className="lg-capitalize">{r.eventCode}</b><div className="lg-fs-sm lg-text-muted">{r.description}</div></td>
              <td className="lg-td"><select className="lg-input lg-mb-0" value={r.debitAccountId || ''} onChange={(e) => setRule(r, 'debit', e.target.value)}><option value="">Not set</option>{accts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></td>
              <td className="lg-td"><select className="lg-input lg-mb-0" value={r.creditAccountId || ''} onChange={(e) => setRule(r, 'credit', e.target.value)}><option value="">Not set</option>{accts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></td>
            </tr>
          ))}
        </tbody>
      </table>

      {editing && <EditDrawer title={editing.id ? `Edit ${editing.name || 'account'}` : 'Add account'} onClose={() => setEditing(null)} onSave={save} saving={saving} error={err}>
        <Row2>
          <Inp label="Code" req v={editing.code} on={(v) => setEditing({ ...editing, code: v })} ph="1200" />
          <Inp label="Name" req v={editing.name} on={(v) => setEditing({ ...editing, name: v })} ph="Rates Debtors" />
        </Row2>
        <Row2>
          <Sel label="Type" v={editing.accountType} on={(v) => setEditing({ ...editing, accountType: v })} opts={ACCT_TYPES} />
          <Sel label="Normal side" v={editing.normalSide} on={(v) => setEditing({ ...editing, normalSide: v })} opts={['debit', 'credit']} />
        </Row2>
        <Chk label="Control account (e.g. rates debtors)" v={!!editing.isControl} on={(v) => setEditing({ ...editing, isControl: v })} />
      </EditDrawer>}
      {del && <Confirm label={del.name} error={delErr} onCancel={() => { setDel(null); setDelErr(null); }} onConfirm={remove} />}
    </>
  );
}

// ---- Shared bits -------------------------------------------------------------
function cap(s: string) { return s ? s[0].toUpperCase() + s.slice(1) : s; }
/* ISO yyyy-mm-dd, which is the ONLY thing an <input type="date"> accepts as a
   value: this seeds the edit drawer, it is not a display format. What the
   officer READS in the register goes through fmtDate. */
function dt(d: any) { return d ? String(d).slice(0, 10) : ''; }
function AddBar({ label, onAdd }: { label: string; onAdd: () => void }) {
  return <div className="lg-flex lg-justify-end lg-mb-3"><button className="lg-btn" onClick={onAdd}>+ Add {label}</button></div>;
}
function EditDrawer({ title, children, onSave, onClose, saving, error }: { title: string; children: any; onSave: () => void; onClose: () => void; saving: boolean; error?: string | null }) {
  return (
    <Drawer width={560} title={title} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={saving} onClick={onSave}>{saving ? 'Saving…' : 'Save'}</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        {children}
      </div>
    </Drawer>
  );
}
function Confirm({ label, error, onCancel, onConfirm }: { label: string; error?: string | null; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Drawer width={420} title="Delete" onClose={onCancel}
      footer={<><button className="lg-btn--ghost" onClick={onCancel}>Cancel</button><button className="lg-btn lg-rate-setup__confirm-btn" onClick={onConfirm}>Delete</button></>}>
      <div className="lg-drawer-body">
        {/* A refusal belongs here, not on the page behind the overlay. */}
        {error && <div className="lg-err lg-mb-3" role="alert">{error}</div>}
        Delete <b>{label}</b>? This can’t be undone. Items already in use can’t be deleted.
      </div>
    </Drawer>
  );
}
function Row2({ children }: { children: any }) { return <div className="lg-flex lg-gap-3">{children}</div>; }
function Inp({ label, v, on, ph, type, req }: { label: string; v: any; on: (v: string) => void; ph?: string; type?: string; req?: boolean }) {
  return <div className="lg-field lg-flex-1" ><label className="lg-label">{label}{req && <RequiredMark />}</label><input type={type || 'text'} className="lg-input" value={v ?? ''} onChange={(e) => on(e.target.value)} placeholder={ph} /></div>;
}
function Sel({ label, v, on, opts, req }: { label: string; v: any; on: (v: string) => void; opts: Array<string | { v: string; l: string }>; req?: boolean }) {
  return <div className="lg-field lg-flex-1" ><label className="lg-label">{label}{req && <RequiredMark />}</label>
    <select className="lg-input" value={v ?? ''} onChange={(e) => on(e.target.value)}>
      <option value="">Not set</option>
      {opts.map((o) => typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.v} value={o.v}>{o.l}</option>)}
    </select></div>;
}
function Chk({ label, v, on }: { label: string; v: boolean; on: (v: boolean) => void }) {
  return <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-rate-setup__chk-label">
    <input type="checkbox" checked={v} onChange={(e) => on(e.target.checked)} /> {label}</label>;
}
/** Config-register table — filter header, ▦ Columns show/hide, and the row cog
 *  that call sites already pass as each row's last cell. Consistent with the
 *  metadata grid used on the Assessments register. Rows are [cell, …, <RowCog/>]. */
/** `error` is what a failed load looks like in a config register.
 *  Before it existed every `load` here was written `api.x().then(setRows)` with
 *  no catch at all: a refused or failed fetch left an empty table under the
 *  words "Nothing matches your filters", which tells the officer their filter is
 *  too narrow when in fact the council's rating categories, charges or GL
 *  accounts never arrived. Same contract as DataGrid's `error`. */
function Table({ cols, rows, error }: { cols: string[]; rows: any[][]; error?: string | null }) {
  const gridId = 'ratecfg:' + cols.join('|');
  const [filters, setFilters] = useState<Record<number, string>>({});
  const [showCols, setShowCols] = useState(false);
  const [colsBtn, setColsBtn] = useState<{ top: number; left: number } | null>(null);
  const [hidden, setHidden] = useState<Set<number>>(() => { try { return new Set(JSON.parse(localStorage.getItem(gridId) || '[]')); } catch { return new Set(); } });
  useEffect(() => { try { localStorage.setItem(gridId, JSON.stringify([...hidden])); } catch { /* ignore */ } }, [gridId, hidden]);
  const filtered = rows.filter((r) => Object.entries(filters).every(([i, v]) => {
    if (!v) return true; const cell = r[Number(i)];
    return (typeof cell === 'string' || typeof cell === 'number') && String(cell).toLowerCase().includes(v.toLowerCase());
  }));
  return (
    <div>
      <div className="lg-flex lg-justify-end lg-mb-2">
        <button className="lg-btn--ghost" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setColsBtn({ top: r.bottom + 4, left: Math.max(8, r.right - 240) }); setShowCols((v) => !v); }}>▦ Columns</button>
      </div>
      {/* The header is GridChrome's, not this component's — a config register
          looks and behaves exactly like every other register, and its filter
          boxes had drifted to their own colours and their own 2px rule. */}
      <RegisterScroll>
        <RegisterHead cols={[
          ...cols.flatMap((c, i) => hidden.has(i) ? [] : [{
            key: String(i),
            label: c,
            filter: <input aria-label={`Filter by ${c}`} placeholder="Filter…" className="lg-filter-input" value={filters[i] ?? ''}
              onChange={(e) => setFilters((f) => ({ ...f, [i]: e.target.value }))} />,
          } as HeadCol]),
          { key: '__actions', width: 60, srLabel: 'Row actions' },
        ]} />
        <tbody>
          {filtered.map((r, i) => <tr key={i}>{r.map((cell, j) => hidden.has(j) ? null : <td key={j} className={`lg-td ${(j === r.length - 1) ? 'lg-rate-setup__td-i3--v1a' : 'lg-rate-setup__td-i3--v1b'}`}>{cell}</td>)}</tr>)}
          {filtered.length === 0 && (rows.length === 0 && error
            ? <tr><td className="lg-td lg-text-danger" role="alert" colSpan={cols.length + 1 - hidden.size}>{error}</td></tr>
            : <tr><td className="lg-td" colSpan={cols.length + 1 - hidden.size}>Nothing matches your filters.</td></tr>)}
        </tbody>
      </RegisterScroll>
      {showCols && colsBtn && (
        <>
          <div className="lg-rate-setup__table-layer" onClick={() => setShowCols(false)} />
          <div className="lg-rate-setup__table-layer-2 lg-rate-setup__div-i4" style={cssVars({ '--lg-rate-setup-i4-top': cssPx(colsBtn.top), '--lg-rate-setup-i4-left': cssPx(colsBtn.left) })}>
            <div className="lg-fs-xs lg-uppercase lg-text-muted lg-fw-700 lg-rate-setup__table-box">Columns</div>
            {cols.map((c, i) => (
              <label key={i} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-pointer lg-rate-setup__table-label">
                <input type="checkbox" checked={!hidden.has(i)} onChange={(e) => setHidden((h) => { const n = new Set(h); if (e.target.checked) n.delete(i); else n.add(i); return n; })} />{c}
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
