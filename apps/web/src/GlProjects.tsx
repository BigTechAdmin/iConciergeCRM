import { useEffect, useState } from 'react';
import { api } from './api';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { Panel } from './RatesFunctions';
import { DataGrid, emptyState } from './DataGrid';
import { fmtMoney } from './ui';
import { forgetCodingSegments } from './AccountCode4';
import './styles/screens/account-code4.css';

/* =============================================================================
 * PROJECTS AND SUB PROJECTS (build 50, Changes v13)
 *
 * The third and fourth parts of the account number, Cost Centre-Natural
 * Account-Project-Sub Project. A project collects cost and income across cost
 * centres and accounts: a capital work, a grant-funded program, an event. A
 * large one is split into sub projects (stages, packages, assets). Each shows
 * its approved budget, what has been spent and what is committed, from the
 * ledger itself, so a project's cost is the general ledger's own answer.
 * ========================================================================== */
const KINDS = [['operating', 'Operating'], ['capital', 'Capital works'], ['grant', 'Grant funded'], ['program', 'Program']];
const SUB_KINDS = [['stage', 'Stage'], ['package', 'Package'], ['asset', 'Asset'], ['activity', 'Activity'], ['funding', 'Funding source']];
const STATUSES = [['proposed', 'Proposed'], ['active', 'Active'], ['complete', 'Complete'], ['closed', 'Closed to costs']];

export function GlProjectsPanel({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const [ccs, setCcs] = useState<any[]>([]);
  const load = () => api.finProjects().then((r) => { setRows(r); setLoadErr(null); }).catch((e: any) => { setRows([]); setLoadErr(e.message); });
  useEffect(() => { load(); api.finCostCentres().then(setCcs).catch(() => setCcs([])); }, []);
  return (
    <Panel title="Projects and sub projects" blurb="The third and fourth parts of the account number (Cost Centre-Natural Account-Project-Sub Project). A line with no project is 0000. Spent and committed come from the ledger and the open orders coded to each project.">
      <DataGrid gridId="fin-projects" rows={rows} error={loadErr}
        columns={[
          { key: 'code', label: 'Project', render: (r: any) => <span className="lg-bud50__mono">{r.code}</span> },
          { key: 'name', label: 'Name' },
          { key: 'kind', label: 'Kind', value: (r: any) => (KINDS.find((k) => k[0] === r.kind) || [r.kind, r.kind])[1], render: (r: any) => (KINDS.find((k) => k[0] === r.kind) || [r.kind, r.kind])[1] },
          { key: 'costCentre', label: 'Cost centre' },
          { key: 'subProjects', label: 'Sub projects', value: (r: any) => String(r.subProjects.length), render: (r: any) => String(r.subProjects.length) },
          { key: 'approvedBudget', label: 'Approved budget', value: (r: any) => r.approvedBudget == null ? '' : fmtMoney(r.approvedBudget), render: (r: any) => r.approvedBudget == null ? '' : fmtMoney(r.approvedBudget) },
          { key: 'spentToDate', label: 'Spent', value: (r: any) => fmtMoney(r.spentToDate), render: (r: any) => fmtMoney(r.spentToDate) },
          { key: 'committed', label: 'Committed', value: (r: any) => fmtMoney(r.committed), render: (r: any) => fmtMoney(r.committed) },
          { key: 'status', label: 'Status', value: (r: any) => (STATUSES.find((k) => k[0] === r.status) || [r.status, r.status])[1], render: (r: any) => (STATUSES.find((k) => k[0] === r.status) || [r.status, r.status])[1] },
        ]}
        onCreate={canEdit ? () => setEdit({ kind: 'capital', status: 'active', subProjects: [] }) : undefined} createLabel="New project"
        onRowClick={(r: any) => setEdit(r)}
        empty={emptyState('No projects yet.', 'Add a project for each capital work, grant or program whose cost is followed across cost centres and accounts.')} />
      {edit && <ProjectDrawer value={edit} ccs={ccs} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={async (id?: string) => { forgetCodingSegments(); const r = await api.finProjects(); setRows(r); setEdit(id ? r.find((x: any) => x.id === id) || null : null); }} />}
    </Panel>
  );
}

function ProjectDrawer({ value, ccs, canEdit, onClose, onSaved }: { value: any; ccs: any[]; canEdit: boolean; onClose: () => void; onSaved: (id?: string) => void }) {
  const [f, setF] = useState<any>({ ...value });
  const [sub, setSub] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => { setErr(null); try { const r = await api.finSaveProject(f); onSaved(r.id); } catch (e: any) { setErr(e.message); } };
  const saveSub = async () => { setErr(null); try { await api.finSaveSubProject(f.id, sub); setSub(null); onSaved(f.id); } catch (e: any) { setErr(e.message); } };
  const ro = !canEdit;
  return (
    <Drawer title={f.id ? `Project ${f.code} ${f.name}` : 'New project'} onClose={onClose}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <fieldset disabled={ro} className="lg-p-0 lg-m-0 lg-procurement-workspace__fieldset-borderless">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <label className="lg-label">Project code<input className="lg-input" value={f.code || ''} inputMode="numeric" placeholder="0001 to 9999" onChange={(e) => setF({ ...f, code: e.target.value.replace(/[^0-9]/g, '').slice(0, 4) })} /></label>
          <label className="lg-label lg-flex-1">Name<input className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        </div>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <label className="lg-label">Kind<select className="lg-input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="lg-label">Cost centre<select className="lg-input" value={f.costCentreId || ''} onChange={(e) => setF({ ...f, costCentreId: e.target.value || null })}><option value="">Across cost centres</option>{ccs.map((c: any) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></label>
          <label className="lg-label">Status<select className="lg-input" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        </div>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <label className="lg-label">Approved budget<input type="number" className="lg-input" value={f.approvedBudget ?? ''} onChange={(e) => setF({ ...f, approvedBudget: e.target.value })} /></label>
          <label className="lg-label">Starts<DateInput type="date" className="lg-input" value={(f.startDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></label>
          <label className="lg-label">Finishes<DateInput type="date" className="lg-input" value={(f.endDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></label>
        </div>
        {/* Build 51: what the Quarterly Budget Review Statement reports about a capital project. */}
        <div className="lg-flex lg-gap-3 lg-wrap">
          <label className="lg-label">Capital category<select className="lg-input" value={f.capitalCategory || ''} onChange={(e) => setF({ ...f, capitalCategory: e.target.value })}><option value="">Not set (counts as new assets)</option><option value="new">New assets</option><option value="renewal">Asset renewal</option><option value="wip">Work in progress</option><option value="other">Other</option></select></label>
          <label className="lg-label">Funded from<select className="lg-input" value={f.fundingSource || ''} onChange={(e) => setF({ ...f, fundingSource: e.target.value })}><option value="">Not set (rates and untied funding)</option><option value="rates_untied">Rates and other untied funding</option><option value="grants_contributions">Capital grants and contributions</option><option value="reserves_external">Reserves: external restrictions</option><option value="reserves_internal">Reserves: internal allocations</option><option value="new_loans">New loans</option><option value="asset_sales">Proceeds from the sale of assets</option><option value="other">Other</option></select></label>
          <label className="lg-label">Where it is up to (for the quarterly review)<input className="lg-input" value={f.statusComment || ''} onChange={(e) => setF({ ...f, statusComment: e.target.value })} /></label>
        </div>
        <label className="lg-label">Notes<textarea className="lg-input" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
        {canEdit && <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={save}>Save project</button><button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button></div>}
      </fieldset>
      {f.id && <>
        <h3 className="lg-mt-4 lg-budget-prep__panel-h3">Sub projects</h3>
        <table className="lg-table"><thead><tr><th className="lg-th">Code</th><th className="lg-th">Name</th><th className="lg-th">Kind</th><th className="lg-th">Approved budget</th><th className="lg-th">Spent</th><th className="lg-th"></th></tr></thead>
          <tbody>{(value.subProjects || []).map((s: any) => <tr key={s.id}><td className="lg-td lg-bud50__mono">{f.code}-{s.code}</td><td className="lg-td">{s.name}</td><td className="lg-td">{(SUB_KINDS.find((k) => k[0] === s.kind) || [s.kind, s.kind])[1]}</td>
            <td className="lg-td">{s.approvedBudget == null ? '' : fmtMoney(s.approvedBudget)}</td><td className="lg-td">{fmtMoney(s.spentToDate)}</td>
            <td className="lg-td">{canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setSub({ ...s })}>Edit</button>}</td></tr>)}
            {!(value.subProjects || []).length && <tr><td className="lg-td lg-text-muted" colSpan={6}>Not split into sub projects.</td></tr>}</tbody></table>
        {canEdit && !sub && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setSub({ kind: 'stage', isActive: true })}>Add a sub project</button>}
        {sub && <div className="lg-budget-prep__panel-box-box lg-mt-2">
          <div className="lg-flex lg-gap-3 lg-wrap">
            <label className="lg-label">Sub project code<input className="lg-input" value={sub.code || ''} inputMode="numeric" placeholder="0001 to 9999" onChange={(e) => setSub({ ...sub, code: e.target.value.replace(/[^0-9]/g, '').slice(0, 4) })} /></label>
            <label className="lg-label lg-flex-1">Name<input className="lg-input" value={sub.name || ''} onChange={(e) => setSub({ ...sub, name: e.target.value })} /></label>
            <label className="lg-label">Kind<select className="lg-input" value={sub.kind} onChange={(e) => setSub({ ...sub, kind: e.target.value })}>{SUB_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="lg-label">Approved budget<input type="number" className="lg-input" value={sub.approvedBudget ?? ''} onChange={(e) => setSub({ ...sub, approvedBudget: e.target.value })} /></label>
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={saveSub}>Save sub project</button><button type="button" className="lg-btn--ghost" onClick={() => setSub(null)}>Cancel</button></div>
        </div>}
      </>}
    </Drawer>
  );
}
