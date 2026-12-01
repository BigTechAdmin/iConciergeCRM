import { useEffect, useState } from 'react';
import { lowcode } from './api';
import { fmtDateTime, cssVars, useFlash } from './ui';
import { DataGrid } from './DataGrid';
import { Drawer } from './Drawer';
import { KpiTiles } from './DashKit';
import './styles/screens/signing45.css';

/** A tile opens the part of the screen that breaks its number down. */
const goTo = (id: string) => () => { try { document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch { /* no document */ } };

/* =============================================================================
 * FORM ANALYTICS AND PROCESSING (build 45, FRM-07), on a council form under Forms.
 *
 * Insights: views, starts, saves for later, submissions, completion, the time
 * taken, where people give up (page and field), each version against the
 * others, and once a form is sent, how long it sits at each stage against the
 * service level. Processing: the stages a submission moves through and the
 * service level in days. Nothing here shows an answer.
 * ===========================================================================*/

export function FormInsights({ formKey, canManage }: { formKey: string; canManage: boolean }) {
  const [d, setD] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [version, setVersion] = useState<string>('');
  const [stages, setStages] = useState<string>('');
  const [sla, setSla] = useState<string>('');
  const { setFlash: flash, flashRegion } = useFlash();
  const load = () => lowcode.analytics(formKey, { version: version ? Number(version) : undefined }).then((x) => { setD(x); setStages((x.form.stages || []).join('\n')); setSla(x.form.slaDays == null ? '' : String(x.form.slaDays)); setProblem(null); }).catch((e) => setProblem(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [formKey, version]);
  const saveProcessing = async () => {
    try { await lowcode.saveProcessing(formKey, { stages: stages.split('\n').map((s) => s.trim()).filter(Boolean), slaDays: sla === '' ? null : Number(sla) }); flash('Stages and service level saved.'); load(); }
    catch (e: any) { setProblem(e.message); }
  };
  if (!d) return problem ? <div className="lg-err" role="alert">{problem}</div> : <div className="lg-text-muted">Loading…</div>;
  const p = d.processing;
  const versions = (d.byVersion || []).map((v: any) => v.version);
  return (
    <div>
      {flashRegion}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-3">
        <label className="lg-label" htmlFor="frm45-ver">Version</label>
        <select id="frm45-ver" className="lg-input lg-frm45__auto" value={version} onChange={(e) => setVersion(e.target.value)}>
          <option value="">Every version</option>
          {versions.map((v: number) => <option key={v} value={v}>Version {v}</option>)}
        </select>
      </div>
      <KpiTiles items={[
        { label: 'Views', onClick: goTo('frm45-dropoff'), value: d.views },
        { label: 'Started', onClick: goTo('frm45-dropoff'), value: d.starts, context: `${d.saves} saved for later` },
        { label: 'Sent', onClick: goTo('frm45-dropoff'), value: d.submissions },
        { label: 'Completion rate', onClick: goTo('frm45-dropoff'), value: d.completionRate == null ? 'None started' : `${d.completionRate}%`, context: `${d.abandoned} left part way` },
        { label: 'Average time', onClick: goTo('frm45-dropoff'), value: d.averageSeconds ? `${Math.max(1, Math.round(d.averageSeconds / 60))} min` : 'None yet' },
      ]} />
      <h3 id="frm45-dropoff" className="lg-group-head lg-mt-4">Where people give up</h3>
      {d.mostAbandonedPage && <p className="lg-fs-md">Most often left on <b>{d.mostAbandonedPage.title}</b> ({d.mostAbandonedPage.share}% of those who gave up).</p>}
      <div className="lg-mkt45__grid2">
        <DataGrid gridId="forms45:dropoff-page" error={null} rows={d.dropOffByPage}
          columns={[{ key: 'title', label: 'Page' }, { key: 'abandoned', label: 'Left here', align: 'right' }, { key: 'share', label: 'Share', render: (r: any) => <div className="lg-frm45__barwrap" title={`${r.share}%`}><div className="lg-frm45__bar" style={cssVars({ '--lg-bar-w': `${r.share}%` })} /></div> }]}
          actions={[{ label: 'Filler', hide: () => true, onClick: () => null }]}
          empty="Nobody has left this form part way yet. A row appears once someone starts it and does not send it within an hour." />
        <DataGrid gridId="forms45:dropoff-field" error={null} rows={d.dropOffByField}
          columns={[{ key: 'label', label: 'Last field reached' }, { key: 'abandoned', label: 'People', align: 'right' }]}
          actions={[{ label: 'Filler', hide: () => true, onClick: () => null }]}
          empty="No field to show yet. A row appears once someone fills in part of the form and leaves it." />
      </div>
      {!version && versions.length > 1 && <>
        <h3 className="lg-group-head lg-mt-4">Each version</h3>
        <DataGrid gridId="forms45:versions" error={null} rows={d.byVersion} onRowClick={(r: any) => setVersion(String(r.version))}
          columns={[{ key: 'version', label: 'Version' }, { key: 'starts', label: 'Started', align: 'right' }, { key: 'submissions', label: 'Sent', align: 'right' }, { key: 'completionRate', label: 'Completion', render: (r: any) => (r.completionRate == null ? 'None started' : `${r.completionRate}%`) }, { key: 'averageSeconds', label: 'Average time', render: (r: any) => (r.averageSeconds ? `${Math.max(1, Math.round(r.averageSeconds / 60))} min` : '') }]}
          empty="A row appears for each version once it is published and used." />
      </>}
      <h3 id="frm45-stages" className="lg-group-head lg-mt-4">After it is sent</h3>
      <KpiTiles items={[
        { label: 'Open', onClick: goTo('frm45-stages'), value: p.open, context: `${p.closed} closed` },
        { label: 'Service level', onClick: goTo('frm45-stages'), value: p.slaDays ? `${p.slaDays} days` : 'Not set' },
        { label: 'Within the service level', onClick: goTo('frm45-stages'), value: p.slaCompliance == null ? 'Nothing closed yet' : `${p.slaCompliance}%`, context: p.slaDays ? `${p.slaMissed} missed, ${p.overdueOpen} open and overdue` : undefined, severity: p.overdueOpen ? 'warn' : undefined },
      ]} />
      <DataGrid gridId="forms45:stages" error={null} rows={p.byStage}
        columns={[{ key: 'stage', label: 'Stage' }, { key: 'now', label: 'There now', align: 'right' }, { key: 'averageHours', label: 'Average time there', render: (r: any) => (r.averageHours == null ? 'None yet' : r.averageHours >= 48 ? `${Math.round(r.averageHours / 24)} days` : `${r.averageHours} hours`) }]}
        actions={[{ label: 'Filler', hide: () => true, onClick: () => null }]}
        empty="Each stage is listed here. A form sent in starts at the first stage." />
      {canManage && <>
        <h3 className="lg-group-head lg-mt-4">Processing</h3>
        <div className="lg-mkt45__grid2">
          <div className="lg-field"><label className="lg-label" htmlFor="frm45-st">Stages, one to a line</label><textarea id="frm45-st" className="lg-input" rows={5} value={stages} onChange={(e) => setStages(e.target.value)} /><div className="lg-hint">Between two and ten. The last stage closes the submission.</div></div>
          <div className="lg-field"><label className="lg-label" htmlFor="frm45-sla">Service level in days</label><input id="frm45-sla" className="lg-input" type="number" min={1} max={365} value={sla} onChange={(e) => setSla(e.target.value)} /><div className="lg-hint">Leave empty for none. Measured from when the form is sent to when it reaches the last stage.</div></div>
        </div>
        <button type="button" className="lg-btn" onClick={saveProcessing}>Save stages and service level</button>
      </>}
    </div>
  );
}

/** One submission's stage: move it on, see where it has been, and see a signature on it. */
export function SubmissionStage({ formKey, row, stages, canManage, onChanged }: { formKey: string; row: any; stages: string[]; canManage: boolean; onChanged: () => void }) {
  const [hist, setHist] = useState<any[] | null>(null);
  const [to, setTo] = useState<string>('');
  const [note, setNote] = useState('');
  const [outcome, setOutcome] = useState('');
  const [sig, setSig] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const move = async () => {
    if (!to) { setProblem('Choose the stage to move it to.'); return; }
    try { await lowcode.moveStage(formKey, row.id, { stage: to, note: note || undefined, outcome: outcome || undefined }); setTo(''); setNote(''); setOutcome(''); setHist(null); onChanged(); }
    catch (e: any) { setProblem(e.message); }
  };
  const last = stages[stages.length - 1];
  return (
    <div className="lg-mt-2 lg-fs-md">
      <div>Stage: <b>{row.stage || stages[0]}</b>{row.closedAt ? `, closed ${fmtDateTime(row.closedAt)}` : ''}{row.outcome ? `, ${row.outcome}` : ''}
        {' '}<button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => lowcode.stageHistory(formKey, row.id).then(setHist).catch((e) => setProblem(e.message))}>History</button>
        {(row.signatureFields || []).map((f: string) => <button key={f} type="button" className="lg-btn--ghost lg-btn--sm lg-ml-2" onClick={() => lowcode.submissionSignature(formKey, row.id, f).then(setSig).catch((e) => setProblem(e.message))}>Signature</button>)}
      </div>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {hist && <ul className="lg-sign45__parties">{hist.map((h, i) => <li key={i}>{h.stage}, {fmtDateTime(h.enteredAt)}{h.by ? ` by ${h.by}` : ''}{h.note ? `: ${h.note}` : ''}</li>)}</ul>}
      {canManage && !row.closedAt && (
        <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mt-2">
          <select className="lg-input lg-frm45__auto" aria-label="Move to stage" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Move to…</option>{stages.filter((s) => s !== (row.stage || stages[0])).map((s) => <option key={s}>{s}</option>)}</select>
          <input className="lg-input lg-frm45__auto" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          {to === last && <input className="lg-input lg-frm45__auto" placeholder="Outcome, such as Approved" value={outcome} onChange={(e) => setOutcome(e.target.value)} />}
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={move}>Move</button>
        </div>
      )}
      {sig && <Drawer title="Signature" onClose={() => setSig(null)} width={560}>
        {sig.pngBase64 ? <img alt={`Signature of ${sig.signedBy}`} src={`data:image/png;base64,${sig.pngBase64}`} className="lg-sig45__pad" /> : <div className="lg-sig45__typed">{sig.signedBy}</div>}
        <dl className="lg-fs-md">
          <dt className="lg-fw-600">Signed by</dt><dd>{sig.signedBy} ({sig.method})</dd>
          <dt className="lg-fw-600">When</dt><dd>{fmtDateTime(sig.signedAt)}</dd>
          <dt className="lg-fw-600">From</dt><dd>{sig.ip || 'Not recorded'}, {sig.device || 'device not recorded'}</dd>
          <dt className="lg-fw-600">Record hash</dt><dd className="lg-mkt45__mono">{sig.hash}</dd>
        </dl>
      </Drawer>}
    </div>
  );
}
