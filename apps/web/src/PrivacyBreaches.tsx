import { useEffect, useState } from 'react';
import { fmtDate, fmtDateTime, StatusChip } from './ui';
import { DataGrid, GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { breaches, downloadBreachStatement } from './api';
import './styles/screens/batch6.css';

/* =============================================================================
 * INFORMATION BREACHES (WP18.08)
 *
 * The register both schemes ask a council to keep: the PRIS Act (WA) and the
 * NSW mandatory notification scheme, and the voluntary Victorian practice. A breach is recorded the moment it is
 * suspected, because the 30 days to assess it run from then; it is contained,
 * assessed, notified (or the exception recorded) and closed with what was done
 * to stop it happening again. The register counts people; it never names them.
 * ========================================================================== */

const STATUS_WORDS: Record<string, string> = {
  suspected: 'Suspected, not yet assessed', notifiable: 'Notifiable', not_notifiable: 'Not notifiable', closed: 'Closed',
};
const toneOf = (r: any): 'neutral' | 'progress' | 'warning' | 'bad' | 'good' => (r.status === 'closed' ? 'good' : r.assessmentOverdue || r.notificationsOutstanding ? 'bad' : r.status === 'notifiable' ? 'warning' : r.status === 'not_notifiable' ? 'neutral' : 'progress');
const localInput = (v: any) => { if (!v) return ''; const d = new Date(v); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

export function BreachesPanel({ canRecord }: { canRecord: boolean }) {
  const [data, setData] = useState<any>(null);
  const [opts, setOpts] = useState<any>(null);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => breaches.list().then((d) => { setData(d); setErr(null); }).catch((e) => { setData({ rows: [] }); setErr(e?.message || String(e)); });
  useEffect(() => { load(); breaches.options().then(setOpts).catch(() => setOpts(null)); }, []);

  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference', render: (r) => <b>{r.reference}</b> },
    { key: 'title', label: 'What happened' },
    { key: 'schemeLabel', label: 'Scheme' },
    { key: 'suspectedAt', label: 'First suspected', render: (r) => fmtDate(r.suspectedAt), value: (r) => r.suspectedAt },
    { key: 'assessmentDue', label: 'Assess by', render: (r) => (r.assessedAt ? `Assessed ${fmtDate(r.assessedAt)}` : <span className={`${(r.assessmentOverdue) ? 'lg-privacy-breaches__span-i1--v1a' : 'lg-privacy-breaches__span-i1--v1b'}`}>{fmtDate(r.assessmentDue)}{r.assessmentOverdue ? ', overdue' : ''}</span>), value: (r) => r.assessmentDue },
    { key: 'individualsAffected', label: 'People affected', render: (r) => (r.individualsAffected == null ? 'Not yet known' : r.individualsAffected) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={STATUS_WORDS[r.status] || r.status} tone={toneOf(r)} />, value: (r) => r.status },
  ];
  return (
    <>
      <div className="lg-flex lg-gap-6 lg-wrap lg-items-center lg-mb-3 lg-fs-md lg-privacy-breaches__breaches-panel-block">
        <span>Open: <b>{data?.open ?? 0}</b></span>
        <span className={`${(data?.overdue) ? 'lg-privacy-breaches__span-i2--v1a' : ''}`}>Assessment overdue: <b>{data?.overdue ?? 0}</b></span>
        <span className={`${(data?.outstanding) ? 'lg-privacy-breaches__span-i3--v1a' : ''}`}>Notifications outstanding: <b>{data?.outstanding ?? 0}</b></span>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">
        {opts?.defaultScheme === 'vic_ovic'
          ? 'Record a breach as soon as it is suspected. Victoria has no mandatory scheme for councils, so this register holds the council to its own practice: assess within 30 days of that moment and, if serious harm is likely, tell OVIC and the people affected as soon as reasonably possible. A breach of tax file numbers is mandatory to notify under the Commonwealth scheme.'
          : 'Record a breach as soon as it is suspected: it must be assessed within 30 days of that moment. If serious harm is likely, the Commissioner and the people affected are notified as soon as practicable.'}
      </div>
      <DataGrid gridId="privacy_breaches" rows={data?.rows || []} columns={cols} error={err}
        createLabel={canRecord ? 'Record a suspected breach' : undefined} onCreate={canRecord ? () => setOpen('new') : undefined}
        actions={[{ label: 'Open', onClick: (r: any) => setOpen(r.id) }]}
        empty="No breaches have been recorded. When one is suspected, use Record a suspected breach above: the 30 days to assess it start from that moment." />
      {open && <BreachDrawer id={open} opts={opts} canRecord={canRecord} onClose={() => setOpen(null)} onChanged={(id) => { load(); if (id) setOpen(id); }} />}
    </>
  );
}

function BreachDrawer({ id, opts, canRecord, onClose, onChanged }: { id: string; opts: any; canRecord: boolean; onClose: () => void; onChanged: (id?: string) => void }) {
  const isNew = id === 'new';
  const [r, setR] = useState<any>(isNew ? { scheme: opts?.defaultScheme || 'nsw_mndb', kinds: [], suspectedAt: new Date().toISOString() } : null);
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!isNew) breaches.get(id).then((x) => { setR(x); setF({}); }).catch((e) => setErr(e?.message || String(e))); }, [id]);
  if (!r) return <Drawer title="Information breach" onClose={onClose}>{err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading</div>}</Drawer>;

  const v = (k: string) => (k in f ? f[k] : r[k]);
  const set = (k: string, val: any) => setF((x: any) => ({ ...x, [k]: val }));
  const closed = r.status === 'closed';
  const ro = closed || !canRecord;
  const save = async (extra: any = {}) => {
    setBusy(true);
    try {
      const body = { ...f, ...extra };
      const out = isNew ? await breaches.create({ ...r, ...body }) : await breaches.update(id, body);
      setErr(null); setR(out); setF({}); onChanged(out.id);
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  };
  const field = (label: string, k: string, kind: 'text' | 'area' | 'when' | 'number' = 'text') => {
    const inputId = `breach-${k}`;
    return (
      <div className="lg-mb-3">
        <label htmlFor={inputId} className="lg-label">{label}</label>
        {kind === 'area'
          ? <textarea id={inputId} disabled={ro} className="lg-input lg-privacy-breaches__breach-drawer-textarea" value={v(k) || ''} onChange={(e) => set(k, e.target.value)} />
          : <input id={inputId} disabled={ro} type={kind === 'when' ? 'datetime-local' : kind === 'number' ? 'number' : 'text'} className="lg-input"
              value={kind === 'when' ? localInput(v(k)) : v(k) ?? ''} onChange={(e) => set(k, kind === 'when' ? (e.target.value ? new Date(e.target.value).toISOString() : null) : e.target.value)} />}
      </div>
    );
  };
  const kinds: string[] = v('kinds') || [];
  const commissioner = opts?.schemes?.find((s: any) => s.key === v('scheme'))?.commissioner || 'the Commissioner';

  return (
    <Drawer title={isNew ? 'Record a suspected breach' : `${r.reference}: ${r.title}`} subtitle={isNew ? undefined : r.schemeLabel} width={760} onClose={onClose}
      footer={
        <div className="lg-flex lg-gap-2 lg-wrap lg-justify-end">
          {!isNew && <button type="button" className="lg-btn--ghost" onClick={() => downloadBreachStatement(r.id, r.reference).catch((e) => setErr(e?.message || String(e)))}>Statement for {commissioner}</button>}
          {!ro && !isNew && r.seriousHarmLikely != null && <button type="button" className="lg-btn--ghost" onClick={() => { if (!busy) save({ close: true }); }}>Close the breach</button>}
          {!ro && <button type="button" className="lg-btn" onClick={() => { if (!busy) save(); }}>{isNew ? 'Record it' : 'Save'}</button>}
          <button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button>
        </div>
      }>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!isNew && (
        <div className="lg-flex lg-gap-5 lg-wrap lg-fs-md lg-mb-3">
          <span>Status: <StatusChip label={STATUS_WORDS[r.status] || r.status} tone={toneOf(r)} /></span>
          <span>First suspected {fmtDateTime(r.suspectedAt)}</span>
          <span className={`${(r.assessmentOverdue) ? 'lg-privacy-breaches__span-i4--v1a' : ''}`}>{r.assessedAt ? `Assessed ${fmtDateTime(r.assessedAt)}` : `Assess by ${fmtDate(r.assessmentDue)}${r.assessmentOverdue ? ' (overdue)' : ''}`}</span>
        </div>
      )}
      <h2 className="lg-fs-lg lg-privacy-breaches__breach-drawer-heading">What happened</h2>
      {field('In a few words', 'title')}
      {isNew && opts && (
        <div className="lg-mb-3">
          <label htmlFor="breach-scheme" className="lg-label">Scheme</label>
          <select id="breach-scheme" className="lg-input" value={v('scheme')} onChange={(e) => set('scheme', e.target.value)}>
            {opts.schemes.map((s: any) => <option key={s.key} value={s.key}>{s.label} ({s.act})</option>)}
          </select>
          {opts.schemes.find((s: any) => s.key === v('scheme'))?.note && (
            <p className="lg-fs-md lg-text-muted lg-privacy-breaches__breach-drawer-para">{opts.schemes.find((s: any) => s.key === v('scheme')).note}</p>
          )}
        </div>
      )}
      {!isNew && r.schemeNote && (
        <p className="lg-fs-md lg-text-muted lg-privacy-breaches__breach-drawer-para-2">{r.schemeNote}</p>
      )}
      {(v('kinds') || []).includes('Tax file number') && (opts?.tfnNote || r.alsoCommonwealth) && (
        <div role="status" className="lg-mb-3 lg-fs-md lg-privacy-breaches__breach-drawer-card">
          {opts?.tfnNote || r.alsoCommonwealth}
        </div>
      )}
      {field('Description', 'description', 'area')}
      {field('How it happened', 'howItHappened', 'area')}
      {field('When it happened (if known)', 'occurredAt', 'when')}
      {isNew && field('When it was first suspected', 'suspectedAt', 'when')}
      {field('Reported by', 'reportedBy')}
      {field('Number of people affected (if known)', 'individualsAffected', 'number')}
      <fieldset className="lg-mb-3 lg-privacy-breaches__breach-drawer-fieldset" disabled={ro}>
        <legend className="lg-fs-md lg-fw-700">Kinds of personal information involved</legend>
        <div className="lg-grid lg-gap-1 lg-privacy-breaches__div-i5">
          {(opts?.kinds || []).map((k: string) => (
            <label key={k} className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
              <input type="checkbox" checked={kinds.includes(k)} onChange={(e) => set('kinds', e.target.checked ? [...kinds, k] : kinds.filter((x) => x !== k))} />{k}
            </label>
          ))}
        </div>
      </fieldset>
      {!isNew && (
        <>
          <h2 className="lg-fs-lg lg-privacy-breaches__breach-drawer-heading-2">Containment</h2>
          {field('When it was contained', 'containedAt', 'when')}
          {field('What was done to contain it', 'containmentSteps', 'area')}
          <h2 className="lg-fs-lg lg-privacy-breaches__breach-drawer-heading-2">Assessment</h2>
          <div className="lg-mb-3">
            <span className="lg-label">Is serious harm to the people affected likely?</span>
            <div role="radiogroup" aria-label="Is serious harm likely" className="lg-flex lg-gap-4 lg-fs-md">
              {[['Yes', true], ['No', false]].map(([l, b]) => (
                <label key={String(l)} className="lg-flex lg-gap-2 lg-items-center">
                  <input type="radio" name="serious" disabled={ro} checked={v('seriousHarmLikely') === b} onChange={() => set('seriousHarmLikely', b)} />{l}
                </label>
              ))}
            </div>
          </div>
          {field('The written assessment: what was considered, and why', 'assessmentReport', 'area')}
          {v('seriousHarmLikely') === true && (
            <>
              <h2 className="lg-fs-lg lg-privacy-breaches__breach-drawer-heading-2">Notification</h2>
              {field(`When ${commissioner} was notified`, 'commissionerNotifiedAt', 'when')}
              {field('Their reference', 'commissionerReference')}
              {field('When the people affected were notified', 'individualsNotifiedAt', 'when')}
              {field('How they were notified', 'notificationMethod')}
              {field('Or, the exception relied on for not notifying (and why)', 'exceptionReliedOn', 'area')}
            </>
          )}
          <h2 className="lg-fs-lg lg-privacy-breaches__breach-drawer-heading-2">Afterwards</h2>
          {field('What was done to reduce the harm', 'mitigationSteps', 'area')}
          {field('What has been done to stop it happening again', 'preventionSteps', 'area')}
          {field('Estimated cost to the council ($)', 'estimatedCost', 'number')}
        </>
      )}
    </Drawer>
  );
}
