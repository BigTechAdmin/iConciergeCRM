import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { StatusChip, useFlash, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useDialog } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* =============================================================================
 * THE ORGANISATIONAL AND OPERATIONAL RISK REGISTER (WP09.03)
 *
 * Identify, assess, treat and monitor, as AS ISO 31000 describes. The five by
 * five matrix and its bands are a proposal for the council to confirm; the
 * appetite by category is the council's own.
 * ========================================================================== */
const CATS: Record<string, string> = {
  strategic: 'Strategic', operational: 'Operational', financial: 'Financial', compliance: 'Compliance', reputational: 'Reputational',
  whs: 'Work health and safety', environmental: 'Environmental', technology: 'Technology', project: 'Project', service_delivery: 'Service delivery',
};
const BAND_TONE: Record<string, StatusTone> = { low: 'good', medium: 'progress', high: 'warning', extreme: 'bad' };
const BAND_FILL: Record<string, string> = { low: 'var(--lg-grey-100-5)', medium: 'var(--lg-amber-100-3)', high: 'var(--lg-orange-100)', extreme: 'var(--lg-red-100-2)' };
const L_LABEL = ['', 'Rare', 'Unlikely', 'Possible', 'Likely', 'Almost certain'];
const C_LABEL = ['', 'Insignificant', 'Minor', 'Moderate', 'Major', 'Catastrophic'];
const EFF: Record<string, string> = { effective: 'Effective', partly_effective: 'Partly effective', ineffective: 'Ineffective' };
const bandChip = (b: string | null) => (b ? <StatusChip label={b[0].toUpperCase() + b.slice(1)} tone={BAND_TONE[b]} /> : null);

export function RiskRegister({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [matrix, setMatrix] = useState<any | null>(null);
  const [filter, setFilter] = useState<{ status: string; category: string; attention: boolean }>({ status: 'open', category: '', attention: false });
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [appetite, setAppetite] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    const q = new URLSearchParams({ status: filter.status, ...(filter.category ? { category: filter.category } : {}), ...(filter.attention ? { attention: 'true' } : {}) }).toString();
    api.riskList(q).then((r) => { setRows(r); setErr(null); }).catch((e: any) => setErr(e.message));
    api.riskMatrix().then(setMatrix).catch(() => setMatrix(null));
  };
  useEffect(load, [filter]);
  const openRisk = (id: string) => api.riskGet(id).then(setOpen).catch((e: any) => setErr(e.message));
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Organisation', 'Risk Register')} />
      <div className="lg-p-5">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-fs-md lg-text-muted lg-mb-4 lg-risk-register__box">
          Organisational and operational risks: what could happen, why, and what would follow; how likely and how serious it is before the controls, with them, and where the council means to get it to;
          the actions treating it; and a review on a cycle. The five by five matrix and its bands are a proposal for the council to confirm against its own risk management framework.
        </div>
        {matrix && <HeatMap m={matrix} onOpen={openRisk} />}
        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-risk-register__box-2">
          <select className="lg-input lg-risk-register__select" aria-label="Status" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            <option value="open">Open risks</option><option value="closed">Closed risks</option><option value="all">Every risk</option>
          </select>
          <select className="lg-input lg-risk-register__select" aria-label="Category" value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })}>
            <option value="">Every category</option>{Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
            <input type="checkbox" checked={filter.attention} onChange={(e) => setFilter({ ...filter, attention: e.target.checked })} /> Needs attention only
          </label>
          <span className="lg-flex-1" />
          <button className="lg-btn--ghost" onClick={() => setAppetite(true)}>The council's appetite</button>
          {canEdit && <button className="lg-btn" onClick={() => setEdit({ category: 'operational', riskLevel: 'operational', inherentLikelihood: 3, inherentConsequence: 3, reviewMonths: 6 })}>Record a risk</button>}
        </div>
        <div className="lg-gridwrap"><table className="lg-table lg-risk-register__table-i1">
          <thead><tr>{['Reference', 'Risk', 'Category', 'Owner', 'Before controls', 'With controls', 'Target', 'Next review', 'Attention'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="lg-pointer" onClick={() => openRisk(r.id)}>
                <td className="lg-td"><b className="lg-text-brand">{r.riskNumber}</b></td>
                <td className="lg-td">{r.title}<div className="lg-fs-sm lg-text-muted">{r.riskLevel === 'organisational' ? 'Organisational' : 'Operational'}{r.orgUnitName ? `, ${r.orgUnitName}` : ''}</div></td>
                <td className="lg-td">{CATS[r.category]}</td>
                <td className="lg-td">{r.ownerName || ''}</td>
                <td className="lg-td">{r.inherentRating} {bandChip(r.inherentBand)}</td>
                <td className="lg-td">{r.residualRating} {bandChip(r.residualBand)}</td>
                <td className="lg-td">{bandChip(r.targetBand)}</td>
                <td className={`lg-td ${(r.reviewOverdue) ? 'lg-risk-register__td-i2--v1a' : ''}`}>{r.nextReviewOn ? r.nextReviewOn.split('-').reverse().join('/') : ''}</td>
                <td className="lg-td">{[r.aboveAppetite ? 'Above appetite' : null, r.reviewOverdue ? 'Review overdue' : null, r.overdueTreatments ? `${r.overdueTreatments} treatment(s) overdue` : null].filter(Boolean).join('; ')}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={9} className="lg-empty">No risks match. Record a risk to start the register: what could happen, its causes and consequences, and how likely and serious it is.</td></tr>}
          </tbody>
        </table></div>
      </div>
      {open && <RiskDetail risk={open} canEdit={canEdit} onClose={() => setOpen(null)} onEdit={() => { setEdit(open); setOpen(null); }}
        onChanged={(msg) => { setFlash(msg); openRisk(open.id); load(); }} />}
      {edit && <RiskEditor risk={edit} onClose={() => setEdit(null)} onSaved={(r) => { setEdit(null); setFlash(`${r.riskNumber} saved.`); load(); openRisk(r.id); }} />}
      {appetite && <AppetiteEditor canEdit={canEdit} onClose={() => { setAppetite(false); load(); }} />}
    </div>
  );
}

function HeatMap({ m, onOpen }: { m: any; onOpen: (id: string) => void }) {
  const [sel, setSel] = useState<any | null>(null);
  return (
    <div className="lg-flex lg-gap-6 lg-wrap lg-items-start">
      <div>
        <div className="lg-fw-700 lg-text-brand lg-fs-md lg-mb-2">Open risks, with their controls</div>
        <table className="lg-collapse lg-fs-sm">
          <tbody>
            {[5, 4, 3, 2, 1].map((l) => (
              <tr key={l}>
                <th scope="row" className="lg-text-right lg-fw-400 lg-text-muted lg-risk-register__heat-map-head-cell">{L_LABEL[l]}</th>
                {[1, 2, 3, 4, 5].map((c) => {
                  const cell = m.cells.find((x: any) => x.likelihood === l && x.consequence === c);
                  return (
                    <td key={c} className={`lg-text-center lg-fw-700 lg-risk-register__heat-map-cell lg-risk-register__td-i3 ${(cell.count) ? 'lg-risk-register__td-i3--v1a' : 'lg-risk-register__td-i3--v1b'}`} style={cssVars({ '--lg-risk-register-i3-background': cssPx(BAND_FILL[cell.band]) })}
                      onClick={() => cell.count && setSel(cell)} aria-label={`${L_LABEL[l]}, ${C_LABEL[c]}: ${cell.count} risk(s), ${cell.band}`}>
                      {cell.count || ''}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr><td />{[1, 2, 3, 4, 5].map((c) => <td key={c} className="lg-text-center lg-text-muted lg-fs-xs lg-risk-register__heat-map-cell-2">{C_LABEL[c]}</td>)}</tr>
          </tbody>
        </table>
        <div className="lg-fs-sm lg-text-muted lg-mt-1">Likelihood up the side, consequence along the bottom.</div>
      </div>
      <div className="lg-fs-md lg-grid lg-risk-register__heat-map-box lg-risk-register__div-i4">
        <span>Open risks</span><b>{m.open}</b>
        <span>Extreme</span><b>{m.byBand.extreme}</b>
        <span>High</span><b>{m.byBand.high}</b>
        <span>Medium</span><b>{m.byBand.medium}</b>
        <span>Low</span><b>{m.byBand.low}</b>
        <span>Above the council's appetite</span><b className={`${(m.aboveAppetite) ? 'lg-risk-register__b-i5--v1a' : ''}`}>{m.aboveAppetite}</b>
        <span>Reviews overdue</span><b className={`${(m.reviewOverdue) ? 'lg-risk-register__b-i6--v1a' : ''}`}>{m.reviewOverdue}</b>
        <span>Treatments overdue</span><b className={`${(m.overdueTreatments) ? 'lg-risk-register__b-i7--v1a' : ''}`}>{m.overdueTreatments}</b>
      </div>
      {sel && (
        <div className="lg-fs-md">
          <div className="lg-fw-700 lg-mb-1">{L_LABEL[sel.likelihood]}, {C_LABEL[sel.consequence]}</div>
          {sel.risks.map((r: any) => <div key={r.id}><button className="lg-btn--ghost lg-risk-register__heat-map-button" onClick={() => onOpen(r.id)}>{r.riskNumber} {r.title}</button></div>)}
        </div>
      )}
    </div>
  );
}

function Shell({ title, onClose, children, foot, wide }: { title: string; onClose: () => void; children: any; foot?: any; wide?: boolean }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  return (
    <div className="lg-overlay">
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className={`lg-risk-register__shell-scroll ${(wide) ? 'lg-risk-register__div-i8--v1a' : 'lg-risk-register__div-i8--v1b'}`}>
        <div className="lg-text-white lg-fw-600 lg-flex lg-justify-between lg-risk-register__shell-panel">
          <span id={titleId}>{title}</span>
          <button type="button" onClick={onClose} aria-label="Close" className="lg-text-white lg-pointer lg-risk-register__shell-button">×</button>
        </div>
        <div className="lg-p-5">{children}</div>
        {foot && <div className="lg-flex lg-justify-end lg-gap-2 lg-risk-register__shell-box">{foot}</div>}
      </div>
    </div>
  );
}

function Scale({ label, value, onChange, labels }: { label: string; value: any; onChange: (v: any) => void; labels: string[] }) {
  return (
    <div className="lg-flex-1">
      <label className="lg-label">{label}</label>
      <select className="lg-input" value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
        <option value="">Not given</option>
        {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {labels[n]}</option>)}
      </select>
    </div>
  );
}

function RiskEditor({ risk, onClose, onSaved }: { risk: any; onClose: () => void; onSaved: (r: any) => void }) {
  const [f, setF] = useState<any>({ ...risk });
  const [units, setUnits] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.orgUnits().then(setUnits).catch(() => setUnits([]));
    api.riskOwners().then(setUsers).catch(() => setUsers([]));
  }, []);
  const set = (k: string) => (v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() {
    if (!String(f.title || '').trim()) { setErr('Say what the risk is, in a line.'); return; }
    try { const r = await api.riskSave(f); onSaved({ ...r, id: r.id || f.id }); } catch (e: any) { setErr(e.message); }
  }
  return (
    <Shell title={f.id ? `Change ${f.riskNumber}` : 'Record a risk'} onClose={onClose} wide
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" onClick={save}>Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label">The risk</label>
      <input className="lg-input" value={f.title || ''} onChange={(e) => set('title')(e.target.value)} placeholder="What could happen" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Category</label>
          <select className="lg-input" value={f.category} onChange={(e) => set('category')(e.target.value)}>{Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label">Level</label>
          <select className="lg-input" value={f.riskLevel} onChange={(e) => set('riskLevel')(e.target.value)}><option value="organisational">Organisational</option><option value="operational">Operational</option></select></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Team</label>
          <select className="lg-input" value={f.orgUnitId || ''} onChange={(e) => set('orgUnitId')(e.target.value || null)}><option value="">Not given</option>{units.map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label">Owner</label>
          <select className="lg-input" value={f.ownerUserId || ''} onChange={(e) => set('ownerUserId')(e.target.value || null)}><option value="">Not given</option>{users.map((u: any) => <option key={u.id} value={u.id}>{u.displayName || u.username}</option>)}</select></div>
      </div>
      <label className="lg-label">Causes</label>
      <textarea className="lg-input lg-risk-register__risk-editor-textarea" value={f.causes || ''} onChange={(e) => set('causes')(e.target.value)} />
      <label className="lg-label">Consequences</label>
      <textarea className="lg-input lg-risk-register__risk-editor-textarea" value={f.consequences || ''} onChange={(e) => set('consequences')(e.target.value)} />
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-mt-3">Before the controls</div>
      <div className="lg-flex lg-gap-3">
        <Scale label="Likelihood" value={f.inherentLikelihood} onChange={set('inherentLikelihood')} labels={L_LABEL} />
        <Scale label="Consequence" value={f.inherentConsequence} onChange={set('inherentConsequence')} labels={C_LABEL} />
      </div>
      <label className="lg-label">The controls in place</label>
      <textarea className="lg-input lg-risk-register__risk-editor-textarea" value={f.existingControls || ''} onChange={(e) => set('existingControls')(e.target.value)} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">How well they work</label>
          <select className="lg-input" value={f.controlEffectiveness || ''} onChange={(e) => set('controlEffectiveness')(e.target.value || null)}><option value="">Not assessed</option>{Object.entries(EFF).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <Scale label="Likelihood with them" value={f.residualLikelihood} onChange={set('residualLikelihood')} labels={L_LABEL} />
        <Scale label="Consequence with them" value={f.residualConsequence} onChange={set('residualConsequence')} labels={C_LABEL} />
      </div>
      <div className="lg-flex lg-gap-3">
        <Scale label="Target likelihood" value={f.targetLikelihood} onChange={set('targetLikelihood')} labels={L_LABEL} />
        <Scale label="Target consequence" value={f.targetConsequence} onChange={set('targetConsequence')} labels={C_LABEL} />
        <div className="lg-flex-1"><label className="lg-label">Review every (months)</label>
          <input type="number" min={1} max={36} className="lg-input" value={f.reviewMonths ?? 6} onChange={(e) => set('reviewMonths')(Number(e.target.value))} /></div>
      </div>
      <div className="lg-hint">Left blank, the ratings with the controls are taken to be the same as before them.</div>
    </Shell>
  );
}

function RiskDetail({ risk, canEdit, onClose, onEdit, onChanged }: { risk: any; canEdit: boolean; onClose: () => void; onEdit: () => void; onChanged: (msg: string) => void }) {
  const [t, setT] = useState<any>({ action: '', dueOn: '' });
  const [rv, setRv] = useState<any>({ residualLikelihood: risk.residualLikelihood, residualConsequence: risk.residualConsequence, controlEffectiveness: risk.controlEffectiveness || '', comment: '' });
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, msg: string) => { try { await fn(); setErr(null); onChanged(msg); } catch (e: any) { setErr(e.message); } };
  const isOpen = risk.status === 'open';
  return (
    <Shell title={`${risk.riskNumber} ${risk.title}`} onClose={onClose} wide foot={canEdit && isOpen ? <button className="lg-btn--ghost" onClick={onEdit}>Change the risk</button> : undefined}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-grid lg-fs-md lg-risk-register__risk-detail-box lg-risk-register__div-i9">
        <span className="lg-text-muted">Category</span><span>{CATS[risk.category]}, {risk.riskLevel}</span>
        <span className="lg-text-muted">Team and owner</span><span>{[risk.orgUnitName, risk.ownerName].filter(Boolean).join(', ') || 'Not given'}</span>
        <span className="lg-text-muted">Causes</span><span>{risk.causes || ''}</span>
        <span className="lg-text-muted">Consequences</span><span>{risk.consequences || ''}</span>
        <span className="lg-text-muted">Before the controls</span><span>{risk.inherentRating} {bandChip(risk.inherentBand)}</span>
        <span className="lg-text-muted">Controls</span><span>{risk.existingControls || ''}{risk.controlEffectiveness ? ` (${EFF[risk.controlEffectiveness]})` : ''}</span>
        <span className="lg-text-muted">With the controls</span><span>{risk.residualRating} {bandChip(risk.residualBand)}{risk.aboveAppetite ? <b className="lg-risk-register__risk-detail-strong"> above the council's appetite ({risk.appetite})</b> : ''}</span>
        <span className="lg-text-muted">Target</span><span>{risk.targetBand ? bandChip(risk.targetBand) : 'Not set'}</span>
        <span className="lg-text-muted">Next review</span><span className={`${(risk.reviewOverdue) ? 'lg-risk-register__span-i10--v1a' : ''}`}>{risk.nextReviewOn || ''}, every {risk.reviewMonths} months</span>
        {risk.status === 'closed' && <><span className="lg-text-muted">Closed</span><span>{risk.closedReason}</span></>}
      </div>

      <h3 className="lg-fs-base lg-text-brand lg-risk-register__risk-detail-heading">Treatments</h3>
      <table className="lg-table"><thead><tr>{['Action', 'Owner', 'Due', 'Status', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>
          {risk.treatments.map((x: any) => (
            <tr key={x.id}><td className="lg-td">{x.action}</td><td className="lg-td">{x.ownerName || ''}</td>
              <td className={`lg-td ${(x.overdue) ? 'lg-risk-register__td-i11--v1a' : ''}`}>{x.dueOn || ''}</td>
              <td className="lg-td">{x.status.replace('_', ' ')}{x.completedOn ? `, ${x.completedOn}` : ''}</td>
              <td className="lg-td">{canEdit && ['planned', 'in_progress'].includes(x.status) && <span className="lg-flex lg-gap-1">
                {x.status === 'planned' && <button className="lg-btn--ghost" onClick={() => act(() => api.riskUpdateTreatment(x.id, { status: 'in_progress' }), 'Treatment under way.')}>Started</button>}
                <button className="lg-btn--ghost" onClick={() => act(() => api.riskUpdateTreatment(x.id, { status: 'done' }), 'Treatment done.')}>Done</button>
              </span>}</td></tr>
          ))}
          {!risk.treatments.length && <tr><td colSpan={5} className="lg-empty">No treatments yet. Add the actions that will bring the risk towards its target.</td></tr>}
        </tbody>
      </table>
      {canEdit && isOpen && (
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <input className="lg-input lg-flex-2" placeholder="What will be done" aria-label="Treatment action" value={t.action} onChange={(e) => setT({ ...t, action: e.target.value })} />
          <DateInput type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-risk-register__dateinput-wrap-i12" aria-label="Due" value={t.dueOn} onChange={(e) => setT({ ...t, dueOn: e.target.value })} />
          <button className="lg-btn--ghost" onClick={() => act(async () => { await api.riskAddTreatment(risk.id, t); setT({ action: '', dueOn: '' }); }, 'Treatment added.')}>Add</button>
        </div>
      )}

      <h3 className="lg-fs-base lg-text-brand lg-risk-register__risk-detail-heading">Reviews</h3>
      {risk.reviews.map((v: any) => (
        <div key={v.id} className="lg-fs-md lg-pl-2 lg-mb-2 lg-risk-register__risk-detail-box-2">
          <b>{v.reviewedOn}</b> {v.reviewedBy || ''}: {v.rating} {bandChip(v.band)}<div>{v.comment}</div>
        </div>
      ))}
      {!risk.reviews.length && <div className="lg-fs-md lg-text-muted">Not yet reviewed.</div>}
      {canEdit && isOpen && (
        <div className="lg-mt-2">
          <div className="lg-flex lg-gap-3">
            <Scale label="Likelihood now" value={rv.residualLikelihood} onChange={(v) => setRv({ ...rv, residualLikelihood: v })} labels={L_LABEL} />
            <Scale label="Consequence now" value={rv.residualConsequence} onChange={(v) => setRv({ ...rv, residualConsequence: v })} labels={C_LABEL} />
            <div className="lg-flex-1"><label className="lg-label">Controls</label>
              <select className="lg-input" value={rv.controlEffectiveness} onChange={(e) => setRv({ ...rv, controlEffectiveness: e.target.value })}><option value="">As before</option>{Object.entries(EFF).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
          </div>
          <label className="lg-label">What the review found</label>
          <textarea className="lg-input lg-risk-register__risk-editor-textarea" value={rv.comment} onChange={(e) => setRv({ ...rv, comment: e.target.value })} />
          <button className="lg-btn lg-mt-2" onClick={() => act(() => api.riskReview(risk.id, { ...rv, controlEffectiveness: rv.controlEffectiveness || null }), 'Review recorded.')}>Record the review</button>
        </div>
      )}

      {canEdit && (
        <div className="lg-mt-4 lg-flex lg-gap-2">
          <input className="lg-input lg-flex-1" aria-label={isOpen ? 'Why it is being closed' : 'Why it is being reopened'} placeholder={isOpen ? 'Why it is being closed' : 'Why it is being reopened'} value={why} onChange={(e) => setWhy(e.target.value)} />
          <button className="lg-btn--ghost" onClick={() => act(() => (isOpen ? api.riskClose(risk.id, why) : api.riskReopen(risk.id, why)), isOpen ? 'Risk closed.' : 'Risk reopened.')}>{isOpen ? 'Close the risk' : 'Reopen the risk'}</button>
        </div>
      )}
    </Shell>
  );
}

function AppetiteEditor({ canEdit, onClose }: { canEdit: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.riskAppetite().then(setRows).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const save = async (category: string, maxBand: string, statement: string) => {
    try { await api.riskSaveAppetite({ category, maxBand: maxBand || null, statement }); setErr(null); load(); } catch (e: any) { setErr(e.message); }
  };
  return (
    <Shell title="The council's risk appetite" onClose={onClose} wide>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-hint lg-mb-2" >For each category, the highest band the council will accept with the controls in place. A risk above it is drawn out on the register. Until a category has an appetite, nothing in it is called above appetite.</div>
      <table className="lg-table"><thead><tr>{['Category', 'Highest band accepted', 'Statement'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((a) => (
          <tr key={a.category}><td className="lg-td">{CATS[a.category]}</td>
            <td className="lg-td">{canEdit
              ? <select className="lg-input" aria-label={`Appetite for ${CATS[a.category]}`} value={a.maxBand || ''} onChange={(e) => save(a.category, e.target.value, a.statement || '')}>
                  <option value="">Not set</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="extreme">Extreme</option>
                </select>
              : (a.maxBand || 'Not set')}</td>
            <td className="lg-td">{canEdit
              ? <input className="lg-input" aria-label={`Statement for ${CATS[a.category]}`} defaultValue={a.statement || ''} onBlur={(e) => a.maxBand && e.target.value !== (a.statement || '') && save(a.category, a.maxBand, e.target.value)} />
              : (a.statement || '')}</td></tr>
        ))}</tbody>
      </table>
    </Shell>
  );
}
