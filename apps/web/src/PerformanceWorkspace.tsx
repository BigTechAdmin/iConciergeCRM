import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import './styles/screens/batch4.css';

export const PERFORMANCE_TABS = [{ key: 'reviews', label: 'Performance' }];

function initials(name?: string) { return (name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·'; }

/* A review's own four words. `self` and `manager` say WHOSE turn it is rather
 * than whether anything is wrong, so they are the waiting and the progress tone;
 * `draft` and `signed` are statusTone's own, and are named here only because the
 * LABELS are longer than the words ("Signed off", not "Signed"). The three
 * colour literals that were here — this file's amber, its brand tint and its
 * green — are gone. */
const STATUS: Record<string, [string, StatusTone]> = {
  draft: ['Draft', 'neutral'],
  self: ['Self-assessment', 'waiting'],
  manager: ['Manager review', 'progress'],
  signed: ['Signed off', 'good'],
};
function statusChip(s: string) { const [l, tone] = STATUS[s] || [s, 'neutral' as StatusTone]; return <StatusChip label={l} tone={tone} />; }

function Dots({ rating, size = 11 }: { rating: number; size?: number }) {
  return (
    <span className="lg-inline-flex lg-gap-1 lg-items-center">
      {[1, 2, 3, 4, 5].map((n) => <span key={n} className={`lg-performance-workspace__dots-text lg-performance-workspace__span-i1 ${(n <= Math.round(rating || 0)) ? 'lg-performance-workspace__span-i1--v1a' : 'lg-performance-workspace__span-i1--v1b'}`} style={cssVars({ '--lg-performance-workspace-i1-width': cssPx(size), '--lg-performance-workspace-i1-height': cssPx(size) })} />)}
    </span>
  );
}

function Bar({ pct }: { pct: number }) {
  const v = Math.max(0, Math.min(100, Number(pct) || 0));
  return (
    <div className="lg-performance-workspace__bar-scroll">
      <div className="lg-performance-workspace__bar-panel lg-performance-workspace__div-i2" style={cssVars({ '--lg-performance-workspace-i2-width': cssPx(`${v}%`) })} />
    </div>
  );
}

export function PerformanceWorkspace({ tab = 'reviews', canEdit = true }: { tab?: string; canEdit?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [selId, setSelId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  /* The refresh after a write swallowed its failure, so the list quietly kept
     showing the state before the change. It says so now. */
  const reload = (keep?: string) => api.perfReviews().then((d) => { setErr(null); setRows(d); setSelId((s) => keep || s || d?.[0]?.id || null); }).catch((e: any) => setErr(`The review list could not be refreshed, so what is listed may be out of date. ${e?.message || ''}`.trim()));
  useEffect(() => { api.perfReviews().then((d) => { setRows(d); setSelId((s) => s || d?.[0]?.id || null); }).catch((e) => setErr(String(e.message || e))); }, []);
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Organisation', 'Performance')} />
      {err && <div className="lg-err lg-m-4" role="alert">{err}</div>}
      {canEdit && <div className="lg-flex lg-justify-end lg-performance-workspace__box"><button className="lg-btn" onClick={() => setCreating(true)}>+ New review</button></div>}
      <div className="lg-grid lg-gap-5 lg-p-5 lg-items-start lg-performance-workspace__div-i3">
        <ReviewList rows={rows} selId={selId} onSelect={setSelId} />
        <ReviewDetail id={selId} canEdit={canEdit} onSaved={reload} />
      </div>
      {creating && <NewReviewModal onClose={() => setCreating(false)} onSaved={(id: string) => { setCreating(false); reload(id); }} />}
    </div>
  );
}

function NewReviewModal({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const [people, setPeople] = useState<any[]>([]);
  const [cycles, setCycles] = useState<any[]>([]);
  const [employeeId, setEmployeeId] = useState('');
  const [cycleId, setCycleId] = useState('');
  const [newCycle, setNewCycle] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /* Both were swallowed. An empty cycle list then looked like "this council has
     no review cycles yet", and creating a review against that empty answer
     would have filed it with no cycle at all. The failure is stated instead. */
  const [pickErr, setPickErr] = useState<string | null>(null);
  useEffect(() => {
    api.orgPeople().then(setPeople).catch((e: any) => setPickErr(`The staff list could not be loaded, so no employee can be chosen. ${e?.message || ''}`.trim()));
    api.perfCycles().then((cs) => { setCycles(cs); if (cs[0]) setCycleId(cs[0].id); }).catch((e: any) => setPickErr(`The review cycles could not be loaded, so the cycle shown is not this council's. ${e?.message || ''}`.trim()));
  }, []);
  async function save() {
    if (!employeeId) { setErr('Choose an employee.'); return; }
    setBusy(true); setErr(null);
    try {
      let cyc = cycleId;
      if (newCycle.trim()) { const r = await api.perfCreateCycle({ name: newCycle.trim(), kind: 'annual' }); cyc = r.id; }
      const rev = await api.perfCreateReview({ employeeId, cycleId: cyc || undefined });
      onSaved(rev.id);
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-performance-workspace__new-review-modal-layer" onClick={onClose}>
      <div className="lg-performance-workspace__new-review-modal-scroll" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-performance-workspace__new-review-modal-panel">New performance review</div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          {pickErr && <div className="lg-err lg-mb-3" role="alert">{pickErr}</div>}
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-performance-workspace__new-review-modal-label">Employee
            <select className="lg-input" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">— Select —</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeNumber})</option>)}
            </select>
          </label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-performance-workspace__new-review-modal-label">Review cycle
            <select className="lg-input" value={cycleId} onChange={(e) => setCycleId(e.target.value)}>
              {cycles.length === 0 && <option value="">— none yet —</option>}
              {cycles.map((cy) => <option key={cy.id} value={cy.id}>{cy.name}</option>)}
            </select>
          </label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-performance-workspace__new-review-modal-label">…or create a new cycle<input className="lg-input" value={newCycle} onChange={(e) => setNewCycle(e.target.value)} placeholder="e.g. FY27 annual review" /></label>
          <div className="lg-fs-sm lg-text-muted lg-mb-4">Seeds a standard capability set — councils tailor goals and capabilities per review.</div>
          <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Creating…' : 'Create review'}</button>
        </div>
      </div>
    </div>
  );
}

// ============================================================ LEFT LIST
function ReviewList({ rows, selId, onSelect }: { rows: any[]; selId: string | null; onSelect: (id: string) => void }) {
  return (
    <div className="lg-performance-workspace__review-list-card">
      <div className="lg-fw-700 lg-fs-base lg-performance-workspace__review-list-box">Reviews</div>
      {rows.length === 0 && <div className="lg-p-5 lg-text-muted lg-fs-md">No reviews yet.</div>}
      {rows.map((r) => {
        const sel = r.id === selId;
        return (
          <div key={r.id} onClick={() => onSelect(r.id)} className={`lg-pointer lg-flex lg-items-center lg-gap-3 lg-performance-workspace__review-list-box-2 ${(sel) ? 'lg-performance-workspace__div-i4--v1a' : 'lg-performance-workspace__div-i4--v1b'}`}>
            <div className={`lg-text-brand lg-flex lg-items-center lg-justify-center lg-fw-700 lg-fs-xs lg-shrink-0 lg-performance-workspace__review-list-box-3 ${(sel) ? 'lg-performance-workspace__div-i5--v1a' : 'lg-performance-workspace__div-i5--v1b'}`}>{initials(r.employeeName)}</div>
            <div className="lg-flex-1 lg-performance-workspace__div-i6">
              <div className="lg-fw-600 lg-fs-md lg-nowrap lg-performance-workspace__review-list-scroll" title={r.employeeName || '—'}>{r.employeeName || '—'}</div>
              <div title={`${r.positionTitle || ''}${r.cycleName ? ` · ${r.cycleName}` : ''}`}
                   className={`lg-fs-sm lg-nowrap lg-performance-workspace__review-list-scroll ${(sel) ? 'lg-performance-workspace__div-i7--v1a' : 'lg-performance-workspace__div-i7--v1b'}`}>{r.positionTitle || ''}{r.cycleName ? ` · ${r.cycleName}` : ''}</div>
            </div>
            {r.overallRating != null && <span className={`lg-fs-base lg-fw-800 ${(sel) ? 'lg-performance-workspace__span-i8--v1a' : 'lg-performance-workspace__span-i8--v1b'}`}>{Number(r.overallRating).toFixed(1)}</span>}
          </div>
        );
      })}
    </div>
  );
}

// ============================================================ MAIN DETAIL
function ReviewDetail({ id, canEdit, onSaved }: { id: string | null; canEdit: boolean; onSaved: () => void }) {
  const [rev, setRev] = useState<any>(null);
  const [mgr, setMgr] = useState('');
  const [self, setSelf] = useState('');
  const [rating, setRating] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  /* A refused save or sign-off used to be written into `msg`, which is the
     GREEN banner, so a review the server would not sign read as signed off. */
  const [err, setErr] = useState<string | null>(null);
  /* The review itself is the form. A failed read used to fall back to null and
     the panel said "Loading..." for ever, which is at least not a wrong answer,
     but it never said why. It now states the failure and offers no form to
     save, so nothing typed over a review that did not load can be written. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [gTitle, setGTitle] = useState('');
  const [gDetail, setGDetail] = useState('');

  const load = () => {
    if (!id) return;
    api.perfReview(id).then((d) => {
      setLoadErr(null);
      setRev(d); setMgr(d.managerComment || ''); setSelf(d.selfComment || '');
      setRating(d.overallRating != null ? String(d.overallRating) : '');
    }).catch((e: any) => { setRev(null); setLoadErr(`This review could not be loaded, so nothing can be recorded against it. ${e?.message || ''}`.trim()); });
  };
  useEffect(() => { setRev(null); setMsg(null); setErr(null); setLoadErr(null); setAdding(false); setGTitle(''); setGDetail(''); load(); }, [id]);

  if (!id) return <div className="lg-p-6 lg-text-muted lg-fs-md lg-performance-workspace__review-detail-card">Select a review to open it.</div>;
  if (loadErr) return <div className="lg-err lg-mb-0" role="alert">{loadErr}</div>;
  if (!rev) return <div className="lg-p-6 lg-text-muted lg-performance-workspace__review-detail-card">Loading…</div>;

  async function saveComments() {
    try {
      await api.perfSaveReview(id!, { managerComment: mgr, selfComment: self, overallRating: rating === '' ? undefined : Number(rating) });
      setErr(null); setMsg('Saved.'); load(); onSaved();
    } catch (e: any) { setMsg(null); setErr(e.message || String(e)); }
  }
  async function addGoal() {
    if (!gTitle.trim()) return;
    try { await api.perfSaveGoal(id!, { title: gTitle.trim(), detail: gDetail.trim() || undefined, progress: 0 }); setErr(null); setGTitle(''); setGDetail(''); setAdding(false); load(); }
    catch (e: any) { setMsg(null); setErr(e.message || String(e)); }
  }
  async function sign(who: 'manager' | 'employee') {
    try { await api.perfSign(id!, who); setErr(null); setMsg(who === 'employee' ? 'Signed off — thank you.' : 'Manager sign-off recorded.'); load(); onSaved(); }
    catch (e: any) { setMsg(null); setErr(e.message || String(e)); }
  }

  const goals = rev.goals || [];
  const caps = rev.capabilities || [];

  return (
    <div className="lg-flex lg-col lg-gap-4">
      {msg && <div className="lg-banner lg-mb-0" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-0" role="alert">{err}</div>}

      {/* employee header */}
      <div className="lg-performance-workspace__review-list-card">
        <div className="lg-text-white lg-flex lg-items-center lg-gap-4 lg-performance-workspace__new-review-modal-panel">
          <div className="lg-text-brand lg-flex lg-items-center lg-justify-center lg-fw-800 lg-fs-lg lg-shrink-0 lg-performance-workspace__review-detail-panel">{initials(rev.employeeName)}</div>
          <div className="lg-flex-1 lg-performance-workspace__div-i6">
            <div className="lg-fs-xl lg-fw-800">{rev.employeeName || '—'}</div>
            <div className="lg-fs-md lg-performance-workspace__review-detail-box">{rev.positionTitle || ''}{rev.employeeNumber ? ` · ${rev.employeeNumber}` : ''}{rev.cycleName ? ` · ${rev.cycleName}` : ''}</div>
          </div>
          <div className="lg-text-right">
            <div className="lg-fw-800 lg-performance-workspace__review-detail-text">{rev.overallRating != null ? Number(rev.overallRating).toFixed(1) : '—'}</div>
            <div className="lg-fs-xs lg-performance-workspace__review-detail-box">overall</div>
          </div>
        </div>
        <div className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-text-muted lg-performance-workspace__review-detail-box-2">
          {statusChip(rev.status)}
          {rev.reviewerTitle && <span>Reviewer · <b className="lg-performance-workspace__new-review-modal-label">{rev.reviewerTitle}</b></span>}
        </div>
      </div>

      {/* goals */}
      <div className="lg-performance-workspace__review-detail-card-2">
        <div className="lg-flex lg-items-center lg-justify-between lg-mb-3">
          <span className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-performance-workspace__review-detail-text-2">Goals &amp; objectives</span>
          {canEdit && <span className="lg-fs-sm lg-fw-600 lg-text-brand lg-pointer" onClick={() => setAdding((a) => !a)}>＋ Add goal</span>}
        </div>
        <div className="lg-flex lg-col lg-gap-4">
          {goals.map((g: any) => (
            <div key={g.id} className="lg-pb-3 lg-performance-workspace__review-detail-box-3">
              <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-mb-2">
                <div className="lg-performance-workspace__div-i6">
                  <div className="lg-fs-base lg-fw-700">{g.title}</div>
                  {g.detail && <div className="lg-fs-sm lg-text-muted lg-mt-1">{g.detail}</div>}
                </div>
                <Dots rating={g.rating || 0} />
              </div>
              <div className="lg-flex lg-items-center lg-gap-3">
                <div className="lg-flex-1"><Bar pct={g.progress} /></div>
                <span className="lg-fs-sm lg-fw-700 lg-text-right lg-performance-workspace__new-review-modal-label lg-performance-workspace__span-i11">{Number(g.progress) || 0}%</span>
              </div>
            </div>
          ))}
          {goals.length === 0 && <div className="lg-fs-md lg-text-muted">No goals recorded.</div>}
          {adding && (
            <div className="lg-p-3 lg-performance-workspace__review-detail-card-3">
              <input className="lg-input lg-mb-2" placeholder="Goal title" value={gTitle} onChange={(e) => setGTitle(e.target.value)} />
              <input className="lg-input lg-mb-2" placeholder="Detail (optional)" value={gDetail} onChange={(e) => setGDetail(e.target.value)} />
              <div className="lg-flex lg-gap-2 lg-justify-end">
                <button className="lg-btn--ghost" onClick={() => { setAdding(false); setGTitle(''); setGDetail(''); }}>Cancel</button>
                <button className="lg-btn" onClick={addGoal}>Add goal</button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* capabilities */}
      <div className="lg-performance-workspace__review-detail-card-2">
        <div className="lg-mb-3 lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-performance-workspace__review-detail-text-2">Capabilities</div>
        <div className="lg-flex lg-col lg-gap-1">
          {caps.map((cp: any) => (
            <div key={cp.id} className="lg-flex lg-items-center lg-justify-between lg-performance-workspace__review-detail-box-4">
              <span className="lg-fs-md">{cp.name}</span>
              <Dots rating={cp.rating || 0} />
            </div>
          ))}
          {caps.length === 0 && <div className="lg-fs-md lg-text-muted">No capabilities recorded.</div>}
        </div>
      </div>

      {/* comments */}
      <div className="lg-performance-workspace__review-detail-card-2">
        <div className="lg-mb-3 lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-performance-workspace__review-detail-text-2">Manager comment</div>
        {canEdit
          ? <textarea aria-label="Manager comment" className="lg-input lg-performance-workspace__review-detail-textarea" value={mgr} onChange={(e) => setMgr(e.target.value)} placeholder="How did they go this cycle?" />
          : <div className="lg-fs-md lg-pre-wrap lg-performance-workspace__review-detail-text-3">{mgr || '—'}</div>}
        <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-performance-workspace__review-detail-text-4">Self comment</div>
        {canEdit
          ? <textarea aria-label="Self comment" className="lg-input lg-performance-workspace__review-detail-textarea" value={self} onChange={(e) => setSelf(e.target.value)} placeholder="The employee's own reflection…" />
          : <div className="lg-fs-md lg-pre-wrap lg-performance-workspace__review-detail-text-3">{self || '—'}</div>}
        {canEdit && (
          <div className="lg-flex lg-items-center lg-gap-3 lg-mt-4 lg-wrap">
            <label className="lg-fs-md lg-fw-600 lg-performance-workspace__new-review-modal-label">Overall rating</label>
            <input className="lg-input lg-mb-0 lg-performance-workspace__w90" type="number" step="0.1" min="1" max="5" value={rating} onChange={(e) => setRating(e.target.value)} />
            <div className="lg-flex-1" />
            <button className="lg-btn" onClick={saveComments}>Save review</button>
          </div>
        )}
      </div>

      {/* sign-off */}
      <div className="lg-performance-workspace__review-detail-card-2">
        <div className="lg-mb-3 lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-performance-workspace__review-detail-text-2">Sign-off</div>
        <div className="lg-flex lg-items-center lg-gap-4 lg-wrap">
          <div className="lg-flex-1 lg-performance-workspace__div-i12">
            <div className="lg-fs-md lg-fw-600 lg-performance-workspace__new-review-modal-label">Manager</div>
            {rev.managerSignedAt
              ? <div className="lg-fs-sm lg-fw-600 lg-mt-1 lg-performance-workspace__review-detail-box-5">Signed {fmtDate(rev.managerSignedAt)}</div>
              : <div className="lg-fs-sm lg-text-muted lg-mt-1">Awaiting manager sign-off</div>}
          </div>
          {canEdit && !rev.managerSignedAt && <button className="lg-btn--ghost" onClick={() => sign('manager')}>Manager sign-off</button>}
          <div className="lg-flex-1 lg-performance-workspace__div-i12">
            <div className="lg-fs-md lg-fw-600 lg-performance-workspace__new-review-modal-label">Employee</div>
            {rev.employeeSignedAt
              ? <div className="lg-fs-sm lg-fw-600 lg-mt-1 lg-performance-workspace__review-detail-box-5">Signed {fmtDate(rev.employeeSignedAt)}</div>
              : <div className="lg-fs-sm lg-text-muted lg-mt-1">Not yet signed</div>}
          </div>
          {!rev.employeeSignedAt && <button className="lg-btn" onClick={() => sign('employee')}>Employee sign-off</button>}
        </div>
      </div>
    </div>
  );
}
