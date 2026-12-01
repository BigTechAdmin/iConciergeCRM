import { useEffect, useState } from 'react';
import { api } from './api';
import { useFlash, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { useConfirm } from './Dialog';
import { CappedRegisterNotice, RegisterCountLine, countUnavailable, type CountState } from './CappedRegisterNotice';
import './styles/screens/batch5.css';

/* Subdivision / Consolidation Proposals (i_pr050) — record the proposed plan
 * (title type, plan number, subdivision name, lot range), the development consent
 * and the parent titles, then execute it into a registered subdivision and
 * optionally raise a rates assessment for each new parcel. */

const fmtDate = (d: any) => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';

export function ProposalsScreen({ canEdit = true }: { canEdit?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<string | 'new' | null>(null);
  const confirm = useConfirm();
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 5-second timer, one of the nine lengths of time the
     product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [reloadKey, setReloadKey] = useState(0);
  /* `.catch(() => setRows([]))` drew an empty register over a failed read,
     which reads as a council with no subdivisions or consolidations on foot. */
  const [listErr, setListErr] = useState<string | null>(null);
  /* =======================================================================
   * HOW MANY PROPOSALS THERE REALLY ARE — AND WHY THIS ONE IS AN HONEST CAP
   * RATHER THAN A SERVER-SIDE SEARCH.
   *
   * The read returns the newest 500 and the grid filters, sorts and pages THOSE in
   * the browser. This register is permanent and it is consulted years later: a
   * proposal is the paper trail for how one parcel became several, and somebody
   * opens it when a title or a rate assessment that came out of it is queried. A
   * growing council lodges a few hundred a year, so on a council a decade in the
   * proposal being looked for is off the end of the register — and the officer who
   * typed its number into the column filter was told it does not exist.
   *
   * The register that needed this most in this pass (community contacts) had its
   * search moved INTO the header row on a `serverFiltered` grid. This one
   * deliberately did not, and the reason is worth stating so the next reader does
   * not "finish the job": `serverFiltered` switches off the grid's own filtering
   * for EVERY column, and the proposals endpoint takes exactly one parameter — a
   * `q` over the proposal number, the proposed plan number and the subdivision
   * name. Seven of the ten columns here (type, plan title type, lots, consent,
   * parent title, status, created) have no server predicate at all, so turning it
   * on would trade three columns that search the whole register for seven that stop
   * searching anything. A half-migrated register is worse than an honest capped
   * one. The honest cap is what this screen gets until the endpoint can answer for
   * the other columns too.
   * ===================================================================== */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => {
    api.proposals().then((r) => { setRows(r); setListErr(null); }).catch((e: any) => { setRows([]); setListErr(`The proposals could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); });
    /* `countUnavailable()` rather than null: null means "not asked yet" and would
       take the notice off the screen, which is the capped-register defect restored.
       See CappedRegisterNotice.tsx. */
    api.proposalsCount().then(setCount).catch(() => setCount(countUnavailable()));
  }, [reloadKey]);
  const reload = (m?: string) => { setReloadKey((k) => k + 1); if (m) setFlash(m); };

  const cols: GridCol[] = [
    { key: 'proposalNumber', label: 'Proposal' },
    { key: 'kind', label: 'Type', render: (r) => r.kind === 'consolidation' ? 'Consolidation' : 'Subdivision' },
    { key: 'proposedPlanNumber', label: 'Proposed Plan' },
    { key: 'subdivisionName', label: 'Subdivision Name' },
    { key: 'proposedPlanTitleType', label: 'Plan Title Type' },
    { key: 'numberOfLots', label: 'Lots', align: 'right' as const },
    { key: 'consentType', label: 'Consent', render: (r) => [r.consentType, r.consentNumber].filter(Boolean).join(' ') || '—', value: (r) => r.consentNumber },
    { key: 'parentParcel', label: 'Parent Title' },
    { key: 'status', label: 'Status', render: (r) => <span className="lg-fw-700 lg-proposals-screen__span-i1" style={cssVars({ '--lg-proposals-screen-i1-color': cssPx(r.status === 'registered' ? 'var(--lg-green-750)' : r.status === 'cancelled' ? 'var(--lg-danger-text)' : 'var(--lg-orange-650)') })}>{r.status}</span>, value: (r) => r.status },
    { key: 'createdAt', label: 'Created', render: (r) => fmtDate(r.createdAt), value: (r) => r.createdAt },
  ];
  const actions: GridAction[] = [
    { label: 'Open', onClick: (r) => setEdit(r.id) },
    {
      label: 'Delete',
      onClick: async (r) => {
        if (await confirm.ask({
          title: `Delete proposal ${r.proposalNumber}?`,
          consequence: 'The proposal and its draft lots are removed. If it was lodged in error, cancelling it leaves a record of what happened; deleting it does not.',
          confirmLabel: 'Delete it', danger: true,
        }) === null) return;
        /* Was `alert(e.message)`: a browser box outside the page that a screen
           reader never sees and that reads as the browser failing rather than
           the delete. This screen already has an error line. */
        /* `setListErr` is what this screen hands to `DataGrid error=`, so a
           refused delete used to take the place of the register's own read
           failure and, on an empty register, be drawn in the grid's body as
           though it explained the emptiness. The failure banner instead. */
        try { await api.deleteProposal(r.id); reload('Proposal deleted.'); } catch (e: any) { setFlash(`That proposal was not deleted. ${e?.message || String(e)}`.trim(), 'fail'); }
      },
      hide: (r) => !canEdit || r.status === 'registered',
    },
  ];
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Property', 'Subdivision / Consolidation Proposals')} />
      <div className="lg-p-5">
        {flashRegion}
        {listErr && <div className="lg-err" role="alert">{listErr}</div>}
        {confirm.node}
        <CappedRegisterNotice shown={rows.length} count={count} noun="proposals"
          advice={<>To reach an older proposal, open the parcel or the assessment that came out of it: a registered proposal is linked from the parcel it created, and from the parent titles it consumed, so the property record is the way in to the history this page cannot show.</>} />
        <DataGrid gridId="subdivision-proposals" columns={cols} rows={rows} actions={actions} error={listErr}
          createLabel={canEdit ? 'Create a Proposal' : undefined} onCreate={canEdit ? () => setEdit('new') : undefined}
          toolbarExtra={<RegisterCountLine shown={rows.length} count={count} noun="proposals" />}
          onRowClick={(r) => setEdit(r.id)} empty={emptyState('No proposals yet.', 'A proposal is a plan to split one property into several, or to merge several into one, before the new titles exist. Start one with Create a Proposal and the resulting parcels are created when it is registered.')} />
      </div>
      {edit && <ProposalForm id={edit === 'new' ? null : edit} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); reload(m); }} />}
    </div>
  );
}

function ProposalForm({ id, canEdit, onClose, onSaved }: { id: string | null; canEdit: boolean; onClose: () => void; onSaved: (msg: string) => void }) {
  const [titleTypes, setTitleTypes] = useState<any[]>([]);
  const [consentTypes, setConsentTypes] = useState<any[]>([]);
  const [ratCats, setRatCats] = useState<any[]>([]);
  const [f, setF] = useState<any>({ kind: 'subdivision', planType: 'torrens' });
  const [parents, setParents] = useState<any[]>([]);
  const [parcelQ, setParcelQ] = useState(''); const [parcelHits, setParcelHits] = useState<any[]>([]);
  const [pickTarget, setPickTarget] = useState<'attribute' | 'parent'>('attribute');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [outputs, setOutputs] = useState<any[] | null>(null);
  const [exec, setExec] = useState<{ createAssessments: boolean; ratingCategoryCode: string; rateableValue: string }>({ createAssessments: true, ratingCategoryCode: '', rateableValue: '' });

  /* All three swallowed. The rating categories one matters most: it feeds the
     category the new assessments are created under when the proposal is
     executed, and an empty list reads as a council with no rating categories
     rather than a list that could not be read. */
  const [pickErr, setPickErr] = useState<string | null>(null);
  useEffect(() => {
    api.lookup('PROPOSED_PLAN_TITLE_TYPE').then(setTitleTypes).catch((e: any) => setPickErr(`The plan title types could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
    api.lookup('SUBDIVISION_CONSENT_TYPE').then(setConsentTypes).catch((e: any) => setPickErr(`The consent types could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim()));
    api.rateCategories().then(setRatCats).catch((e: any) => setPickErr(`The rating categories could not be loaded, so no category can be chosen for the new assessments. ${e?.message || String(e)}`.trim()));
  }, []);
  useEffect(() => {
    if (!id) return;
    api.proposal(id).then((p) => {
      setF({
        id, kind: p.kind, planType: p.plan_type || 'torrens', aggregateEntitlement: p.aggregate_entitlement,
        proposedPlanTitleTypeCode: p.proposedPlanTitleTypeCode, consentTypeCode: p.consentTypeCode,
        consentYear: p.consent_year, consentNumber: p.consent_number, consentPart: p.consent_part,
        proposedPlanNumber: p.proposed_plan_number, subdivisionName: p.subdivision_name, numberOfLots: p.number_of_lots,
        startLotNumber: p.start_lot_number, endLotNumber: p.end_lot_number,
        parcelAttributeTitleParcelId: p.parcel_attribute_title_parcel_id, parcelAttributeTitleLabel: p.parentParcelNumber ? `${p.parentParcelNumber} — ${p.parentParcelTitle || ''}` : '',
        status: p.status,
      });
      setParents(p.parents || []);
      if (p.outputs) setOutputs(p.outputs);
    }).catch((e) => setErr(String(e.message || e)));
  }, [id]);
  // DELIBERATE: a typeahead over parcels. A failed search shows no suggestions
  // and the next keystroke asks again; nothing is chosen on the user's behalf.
  useEffect(() => { if (parcelQ.trim().length >= 1) api.searchParcels(parcelQ).then(setParcelHits).catch(() => setParcelHits([])); else setParcelHits([]); }, [parcelQ]);

  const registered = f.status === 'registered';
  const set = (k: string, v: any) => setF((s: any) => ({ ...s, [k]: v }));
  function pickParcel(p: any) {
    if (pickTarget === 'attribute') set('parcelAttributeTitleParcelId', p.id), set('parcelAttributeTitleLabel', `${p.parcelNumber} — ${p.formattedTitle || p.address || ''}`);
    else if (!parents.some((x) => x.parcelId === p.id)) setParents([...parents, { parcelId: p.id, parcelNumber: p.parcelNumber, formattedTitle: p.formattedTitle }]);
    setParcelQ(''); setParcelHits([]);
  }
  async function save(): Promise<string | null> {
    setBusy(true); setErr(null);
    try {
      const res = await api.saveProposal({ ...f, parents: parents.map((p) => ({ parcelId: p.parcelId })) });
      setF((s: any) => ({ ...s, id: res.id }));
      return res.id;
    } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); }
  }
  async function execute() {
    setBusy(true); setErr(null);
    try {
      const pid = f.id || await save();
      if (!pid) return;
      const res = await api.executeProposal(pid, { createAssessments: exec.createAssessments, ratingCategoryCode: exec.ratingCategoryCode || undefined, rateableValue: exec.rateableValue ? Number(exec.rateableValue) : undefined });
      setOutputs(res.outputs || []);
      set('status', 'registered');
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <div className="lg-flex lg-proposals-screen__overlay" onClick={onClose}>
      <div className="lg-proposals-screen__sheet" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fw-600 lg-fs-lg lg-flex lg-justify-between lg-proposals-screen__proposal-form-box">
          Subdivision / Consolidation Proposal{f.id ? ` — ${f.proposedPlanNumber || ''}` : ''}<span className="lg-pointer" onClick={onClose}>×</span>
        </div>
        <div className="lg-p-5 lg-proposals-screen__proposal-form-box-2">
          {err && <div className="lg-err" role="alert">{err}</div>}
          {pickErr && <div className="lg-err" role="alert">{pickErr}</div>}
          {registered && <div className="lg-banner lg-mb-3 lg-proposals-screen__proposal-form-box-3" role="status">This proposal has been registered.</div>}

          <div className="lg-proposals-screen__div-i3">
            <Field label="Proposal Type">
              <select className="lg-input" disabled={registered} value={f.kind} onChange={(e) => set('kind', e.target.value)}>
                <option value="subdivision">Subdivision</option><option value="consolidation">Consolidation</option>
              </select>
            </Field>
            {f.kind !== 'consolidation' && <Field label="Subdivision Method">
              <select className="lg-input" disabled={registered} value={f.planType || 'torrens'} onChange={(e) => set('planType', e.target.value)}>
                <option value="torrens">Torrens lots (Deposited Plan)</option>
                <option value="strata">Strata plan</option>
                <option value="company">Company title</option>
                <option value="part_strata">Part-strata (strata on strata)</option>
              </select>
            </Field>}
            {f.kind !== 'consolidation' && ['strata', 'company', 'part_strata'].includes(f.planType) && <Field label={f.planType === 'company' ? 'Aggregate shares' : 'Aggregate unit entitlement'}>
              <input className="lg-input" type="number" disabled={registered} value={f.aggregateEntitlement || ''} onChange={(e) => set('aggregateEntitlement', e.target.value)} placeholder="split evenly across lots" />
            </Field>}
            <Field label="Proposed Plan Title Type">
              <select className="lg-input" disabled={registered} value={f.proposedPlanTitleTypeCode || ''} onChange={(e) => set('proposedPlanTitleTypeCode', e.target.value)}>
                <option value="">Not set</option>{titleTypes.map((t) => <option key={t.code} value={t.code}>{t.code} — {t.label}</option>)}
              </select>
            </Field>
            <Field label="Consent Type">
              <select className="lg-input" disabled={registered} value={f.consentTypeCode || ''} onChange={(e) => set('consentTypeCode', e.target.value)}>
                <option value="">Not set</option>{consentTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
              </select>
            </Field>
            <Field label="Consent Year"><input className="lg-input" type="number" disabled={registered} value={f.consentYear || ''} onChange={(e) => set('consentYear', e.target.value)} /></Field>
            <Field label="Consent Number"><input className="lg-input" disabled={registered} value={f.consentNumber || ''} onChange={(e) => set('consentNumber', e.target.value)} /></Field>
            <Field label="Consent Part"><input className="lg-input" disabled={registered} value={f.consentPart || ''} onChange={(e) => set('consentPart', e.target.value)} /></Field>
            <Field label="Proposed Plan Number"><input className="lg-input" disabled={registered} value={f.proposedPlanNumber || ''} onChange={(e) => set('proposedPlanNumber', e.target.value)} placeholder="e.g. DP1298765" /></Field>
            <Field label="Subdivision Name"><input className="lg-input" disabled={registered} value={f.subdivisionName || ''} onChange={(e) => set('subdivisionName', e.target.value)} /></Field>
            <Field label="Number of Lots in Plan"><input className="lg-input" type="number" disabled={registered} value={f.numberOfLots || ''} onChange={(e) => set('numberOfLots', e.target.value)} /></Field>
            <Field label="Start Lot Number"><input className="lg-input" type="number" disabled={registered} value={f.startLotNumber || ''} onChange={(e) => set('startLotNumber', e.target.value)} /></Field>
            <Field label="End Lot Number"><input className="lg-input" type="number" disabled={registered} value={f.endLotNumber || ''} onChange={(e) => set('endLotNumber', e.target.value)} /></Field>
          </div>

          {/* Parcel Attribute Title (the parent parcel) */}
          <div className="lg-proposals-screen__section-head">Parcel Attribute Title</div>
          {f.parcelAttributeTitleParcelId
            ? <div className="lg-inline-flex lg-proposals-screen__chip">{f.parcelAttributeTitleLabel || 'Selected parcel'} {!registered && <button className="lg-proposals-screen__x" aria-label="Clear the parent parcel" title="Clear the parent parcel" onClick={() => { set('parcelAttributeTitleParcelId', null); set('parcelAttributeTitleLabel', ''); }}><span aria-hidden="true">×</span></button>}</div>
            : !registered && <button className="lg-btn--ghost" onClick={() => setPickTarget('attribute')}>{pickTarget === 'attribute' ? 'Search below to set the parent parcel ↓' : 'Set parent parcel'}</button>}

          {/* Other Parent Titles */}
          <div className="lg-proposals-screen__section-head">Other Parent Titles</div>
          <table className="lg-w-full lg-collapse lg-fs-md">
            <thead><tr><th className="lg-proposals-screen__th">Parcel Number</th><th className="lg-proposals-screen__th">Formatted Title</th><th className="lg-proposals-screen__th"></th></tr></thead>
            <tbody>
              {parents.map((p) => <tr key={p.parcelId}><td className="lg-proposals-screen__td">{p.parcelNumber}</td><td className="lg-proposals-screen__td">{p.formattedTitle}</td><td className="lg-proposals-screen__td">{!registered && <button className="lg-proposals-screen__x" aria-label={`Remove parent title ${p.parcelNumber}`} title="Remove this parent title" onClick={() => setParents(parents.filter((x) => x.parcelId !== p.parcelId))}><span aria-hidden="true">×</span></button>}</td></tr>)}
              {!parents.length && <tr><td className="lg-text-muted lg-proposals-screen__td" colSpan={3}>No other parent titles.</td></tr>}
            </tbody>
          </table>
          {!registered && <button className="lg-btn--ghost lg-mt-2" onClick={() => setPickTarget('parent')}>+ Add parent title</button>}

          {!registered && (
            <div className="lg-mt-3">
              <input className="lg-input" placeholder={`Search parcels to ${pickTarget === 'attribute' ? 'set the parcel attribute title' : 'add a parent title'}…`} value={parcelQ} onChange={(e) => setParcelQ(e.target.value)} />
              {parcelHits.length > 0 && <div className="lg-proposals-screen__hits">{parcelHits.map((p) => <div key={p.id} className="lg-proposals-screen__hit" onClick={() => pickParcel(p)}><b>{p.parcelNumber}</b> — {p.formattedTitle || p.address || ''} <span className="lg-text-muted">{p.titleType}</span></div>)}</div>}
            </div>
          )}

          {/* Execution result */}
          {outputs && (
            <div className="lg-mt-4">
              <div className="lg-proposals-screen__section-head">Registered Lots</div>
              <table className="lg-w-full lg-collapse lg-fs-md">
                <thead><tr><th className="lg-proposals-screen__th">Parcel</th><th className="lg-proposals-screen__th">Title</th><th className="lg-proposals-screen__th">Address</th><th className="lg-proposals-screen__th">Assessment</th></tr></thead>
                <tbody>{outputs.map((o) => <tr key={o.parcelId}><td className="lg-proposals-screen__td">{o.parcelNumber}</td><td className="lg-proposals-screen__td">{o.formattedTitle}</td><td className="lg-proposals-screen__td">{o.address}</td><td className={`lg-proposals-screen__td ${(o.assessmentNumber) ? 'lg-proposals-screen__td-i2--v1a' : 'lg-proposals-screen__td-i2--v1b'}`}>{o.assessmentNumber || '—'}</td></tr>)}</tbody>
              </table>
            </div>
          )}

          {/* Execute controls */}
          {canEdit && !registered && (
            <div className="lg-mt-5 lg-p-4 lg-proposals-screen__proposal-form-box-4">
              <div className="lg-fw-700 lg-text-brand lg-mb-2">Register this proposal</div>
              <div className="lg-fs-md lg-text-muted lg-mb-3">{f.kind === 'consolidation'
                ? 'Consolidates the parent titles into one new parcel and supersedes them.'
                : `Creates the ${f.planType && f.planType !== 'torrens' ? f.planType.replace('_', '-') + ' ' : ''}lots from Start to End Lot Number on the parent parcel and supersedes the parent titles.`}</div>
              <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-mb-2">
                <input type="checkbox" checked={exec.createAssessments} onChange={(e) => setExec((s) => ({ ...s, createAssessments: e.target.checked }))} />
                Create a rates assessment for each new parcel
              </label>
              {exec.createAssessments && (
                <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-ml-7">
                  <div><label className="lg-label">Rating category</label>
                    <select className="lg-input lg-mb-0" value={exec.ratingCategoryCode} onChange={(e) => setExec((s) => ({ ...s, ratingCategoryCode: e.target.value }))}>
                      <option value="">— Leave unset —</option>{ratCats.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
                    </select></div>
                  <div><label className="lg-label">Rateable value ($ per lot)</label>
                    <input className="lg-input lg-mb-0 lg-proposals-screen__proposal-form-input" type="number" value={exec.rateableValue} onChange={(e) => setExec((s) => ({ ...s, rateableValue: e.target.value }))} /></div>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="lg-flex lg-justify-end lg-gap-2 lg-proposals-screen__proposal-form-box-5">
          <button className="lg-btn--ghost" onClick={onClose}>Close</button>
          {canEdit && !registered && <button className="lg-btn--ghost" disabled={busy} onClick={async () => { const idr = await save(); if (idr) onSaved('Proposal saved.'); }}>Save draft</button>}
          {canEdit && !registered && <button className="lg-btn" disabled={busy} onClick={execute}>{busy ? 'Working…' : f.kind === 'consolidation' ? 'Register consolidation' : 'Register subdivision'}</button>}
          {registered && <button className="lg-btn" onClick={() => onSaved('Proposal registered.')}>Done</button>}
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: any }) {
  return <div><label className="lg-label lg-fs-md">{label}</label>{children}</div>;
}
