import React, { useEffect, useState } from 'react';
import { holdsPermission } from './permissions';
import { lcQuery, RunResult, drillMeasures, api } from './api';
import { DrillPanel, DrillSpec } from './Drill';
import { ReportBody } from './QueryBuilder';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import './styles/screens/batch1.css';

/* =============================================================================
 * Reports — the staff runtime for published metadata LISTS. Lists every
 * published query and renders its rows as a table (allow-listed, parameterised
 * on the server), with any user-entered search fields the query defines.
 * ===========================================================================*/

/** A published list, rendered as a card you can open.
 *
 *  It used to be a `<div onClick>`: no tab stop, no role, no Enter or Space, so
 *  the only way into a report was a mouse (WCAG 2.1.1 Keyboard, Level A). A real
 *  <button> flushed of its own chrome keeps the card looking exactly the same
 *  and gets the keyboard behaviour for nothing. The card's own look is the
 *  lg-reports__btn-bg-white-bordered class in styles/screens/batch1.css. */

export function Reports() {
  const [lists, setLists] = useState<any[] | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [figures, setFigures] = useState<any[]>([]);
  const [drill, setDrill] = useState<DrillSpec | null>(null);

  useEffect(() => { drillMeasures().then(setFigures).catch(() => setFigures([])); }, []);
  useEffect(() => {
    lcQuery.runtimeList().then((r) => { setError(null); setLists(r); })
      .catch((e: any) => { setError(e.message || String(e)); setLists([]); });
  }, []);

  if (openKey) return <RunList queryKey={openKey} onBack={() => setOpenKey(null)} />;

  /* ---- Why this screen carries a ScreenTitleBar ----------------------------
     Its top heading was an <h2> and there was no <h1> anywhere. a11y.ts mirrors
     `main h1` into the document title and returns early when it finds none, so
     opening Reports left the browser tab, the window list and the first thing a
     screen reader announces after the navigation all saying the PREVIOUS
     screen's name. WCAG 2.4.2 (Page Titled) is Level A. The shared title bar is
     how every other menu-launched screen does it, so Reports now looks and
     announces like the rest of the product. */
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Reports')} />
      <div className="lg-p-6">
        {error && <div className="lg-err" role="alert">{error}</div>}
        {lists === null ? <div className="lg-text-muted">Loading…</div> : lists.length === 0 ? (
          !error && <div className="lg-text-muted">No lists published yet. Build one in Query Builder and publish it.</div>
        ) : (
          <div className="lg-grid lg-gap-3 lg-reports__box-max-w640">
            {lists.map((q) => (
              <button type="button" key={q.key} onClick={() => setOpenKey(q.key)} className="lg-p-4 lg-pointer lg-flex lg-justify-between lg-items-center lg-gap-3 lg-text-left lg-w-full lg-reports__btn-bg-white-bordered">
                <span>
                  <span className="lg-block lg-fw-700">{q.name}</span>
                  <span className="lg-block lg-text-muted lg-fs-sm">{q.key} · {q.sourceCode}</span>
                </span>
                <span className="lg-text-brand lg-fw-600">Open →</span>
              </button>
            ))}
          </div>
        )}
        {/* FIGURES AND THE TRANSACTIONS BEHIND THEM (WP18.01, WP18.06). The same
            drill-downs the dashboards open, listed in one place, so a figure in
            a report pack can be traced to its rows over any dates without
            knowing which dashboard tile it came from. Only the figures this
            officer may open, in modules the council runs, are listed. */}
        {figures.length > 0 && (
          <section aria-labelledby="drill-figures" className="lg-mt-7 lg-reports__box-max-w640">
            <h2 id="drill-figures" className="lg-fs-lg lg-reports__heading-spaced">Figures and the transactions behind them</h2>
            <div className="lg-text-muted lg-fs-md lg-mb-3">Open any figure to see every row that makes it up, for the dates you choose, and download them.</div>
            <div className="lg-grid lg-gap-2">
              {figures.map((f) => (
                <button type="button" key={`${f.key}:${JSON.stringify(f.params)}`} onClick={() => setDrill({ measure: f.key, params: f.params, title: f.label })} className="lg-p-4 lg-pointer lg-flex lg-justify-between lg-items-center lg-gap-3 lg-text-left lg-w-full lg-reports__btn-bg-white-bordered">
                  <span>
                    <span className="lg-block lg-fw-700">{f.label}</span>
                    <span className="lg-block lg-text-muted lg-fs-sm">{f.module}</span>
                  </span>
                  <span className="lg-text-brand lg-fw-600">Open →</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {drill && <DrillPanel spec={drill} onClose={() => setDrill(null)} />}
        {lists && lists.length > 0 && <ScheduledReports lists={lists} />}
      </div>
    </div>
  );
}

/* BR-22: send a published list on a schedule. Each recipient is sent it only if
   their own permissions let them run it. */
function ScheduledReports({ lists }: { lists: any[] }) {
  const [rows, setRows] = useState<any[]>([]); const [people, setPeople] = useState<any[]>([]); const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const [sftp, setSftp] = useState<any[]>([]);
  const load = () => api.rsGet('').then(setRows).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); api.rsGet('recipients').then((u: any) => setPeople(u || [])).catch(() => undefined); api.sftpDestinations().then((d) => setSftp((d || []).filter((x: any) => x.isActive))).catch(() => setSftp([])); }, []);
  const approver = holdsPermission('exports.approve');
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); load(); } catch (e: any) { setErr(e.message); } };
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return (
    <section aria-labelledby="sched-reports" className="lg-mt-7 lg-reports__section-max-w900">
      <h2 id="sched-reports" className="lg-fs-lg lg-reports__heading-spaced">Scheduled reports</h2>
      <div className="lg-text-muted lg-fs-md lg-mb-3">Send a list by email, daily, weekly or monthly, as Excel, Word, CSV or PDF, and push it to an SFTP server if you choose. Each person is sent it only if they could open the list themselves. When the council has set a row limit for exports, a schedule over the limit waits until someone who can approve exports approves it; changing a schedule withdraws its approval.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-text-success lg-mb-2">{msg}</div>}
      <table className="lg-table"><thead><tr>{['Schedule', 'List', 'When', 'Format', 'Recipients', 'Next', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-td">{r.name}</td><td className="lg-td">{r.queryName || r.queryKey}</td>
          <td className="lg-td">{r.frequency === 'weekly' ? `${DAYS[r.dayOfWeek ?? 1]}s` : r.frequency === 'monthly' ? `Day ${r.dayOfMonth} of each month` : 'Daily'} at {String(r.hour).padStart(2, '0')}:00</td>
          <td className="lg-td">{r.format === 'csv' ? 'CSV' : r.format === 'pdf' ? 'PDF' : r.format === 'docx' ? 'Word' : 'Excel'}</td><td className="lg-td">{r.emailToo === false ? 'No email' : (r.recipients || []).map((x: any) => x.name).join(', ')}
            {r.sftpDestination && <div className="lg-fs-sm lg-text-muted">Pushed to SFTP: {r.sftpDestination}</div>}
            <div className="lg-fs-sm lg-text-muted">{r.approvedAt ? `Approved for exports over the limit by ${r.approvedBy || 'an approver'}` : 'Not approved for exports over the limit'}</div></td>
          <td className="lg-td">{r.isPaused ? 'Paused' : r.nextRunAt ? new Date(r.nextRunAt).toLocaleString('en-AU') : ''}</td>
          <td className="lg-td">{approver && !r.approvedAt && !r.mine && <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.scheduleApprove(r.id), () => 'Schedule approved. It runs even when it is over the row limit, until it is changed.')}>Approve</button>}
            {r.mine && <span className="lg-flex lg-gap-1">
            <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.rsPost(`${r.id}/run`), (x) => `Sent to ${x.recipients.filter((y: any) => y.status === 'sent').length} of ${x.recipients.length}; ${x.recipients.filter((y: any) => y.status !== 'sent').map((y: any) => `${y.name}: ${y.status.replace('_', ' ')}`).join('; ')}`)}>Send now</button>
            <button type="button" className="lg-btn--ghost" onClick={() => act(async () => {
              const file = await api.rsGet(`${r.id}/file`);
              const bin = atob(file.contentBase64); const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const url = URL.createObjectURL(new Blob([bytes], { type: file.contentType }));
              const a = document.createElement('a'); a.href = url; a.download = file.filename; a.click();
              setTimeout(() => URL.revokeObjectURL(url), 5000);
              return file;
            }, (x) => `${x.filename} downloaded, run with your own permissions.`)}>Download a copy</button>
            <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.rsPost(`${r.id}/${r.isPaused ? 'resume' : 'pause'}`), () => r.isPaused ? 'Resumed.' : 'Paused.')}>{r.isPaused ? 'Resume' : 'Pause'}</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setF({ id: r.id, name: r.name, queryKey: r.queryKey, frequency: r.frequency, dayOfWeek: r.dayOfWeek ?? 1, dayOfMonth: r.dayOfMonth ?? 1, hour: r.hour, format: r.format, recipients: (r.recipients || []).map((x: any) => x.userId), sftpDestination: r.sftpDestination || '', emailToo: r.emailToo !== false })}>Edit</button>
          </span>}</td></tr>)}
          {!rows.length && <tr><td className="lg-td lg-text-muted" colSpan={7}>No scheduled reports yet.</td></tr>}</tbody></table>
      <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setF({ name: '', queryKey: lists[0]?.key, frequency: 'weekly', dayOfWeek: 1, dayOfMonth: 1, hour: 7, format: 'xlsx', recipients: [], sftpDestination: '', emailToo: true })}>Schedule a report</button>
      {f && <div className="lg-p-4 lg-mt-3 lg-reports__box-bordered-rounded">
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Name<input className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="lg-label">List<select className="lg-input" value={f.queryKey} onChange={(e) => setF({ ...f, queryKey: e.target.value })}>{lists.map((q) => <option key={q.key} value={q.key}>{q.name}</option>)}</select></label>
          <label className="lg-label">How often<select className="lg-input" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
          {f.frequency === 'weekly' && <label className="lg-label">Day<select className="lg-input" value={f.dayOfWeek} onChange={(e) => setF({ ...f, dayOfWeek: Number(e.target.value) })}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label>}
          {f.frequency === 'monthly' && <label className="lg-label">Day of the month<input type="number" min={1} max={28} className="lg-input lg-reports__input-w80" value={f.dayOfMonth} onChange={(e) => setF({ ...f, dayOfMonth: Number(e.target.value) })} /></label>}
          <label className="lg-label">Hour<input type="number" min={0} max={23} className="lg-input lg-reports__input-w70" value={f.hour} onChange={(e) => setF({ ...f, hour: Number(e.target.value) })} /></label>
          <label className="lg-label">Format<select className="lg-input" value={f.format} onChange={(e) => setF({ ...f, format: e.target.value })}><option value="xlsx">Excel</option><option value="docx">Word</option><option value="csv">CSV</option><option value="pdf">PDF</option></select></label>
        </div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Also push to SFTP<select className="lg-input" value={f.sftpDestination || ''} onChange={(e) => setF({ ...f, sftpDestination: e.target.value })}>
            <option value="">No</option>{sftp.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}</select></label>
          {f.sftpDestination && <label className="lg-label lg-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={f.emailToo !== false} onChange={(e) => setF({ ...f, emailToo: e.target.checked })} /> Email it to the people below as well</label>}
        </div>
        {!sftp.length && <div className="lg-fs-sm lg-text-muted lg-mt-1">No SFTP destination is switched on. An administrator sets them up under Administration, Integrations, SFTP destinations.</div>}
        <div className="lg-mt-2 lg-fs-md">Send to: {people.map((p) => <label key={p.id} className="lg-mr-3"><input type="checkbox" checked={f.recipients.includes(p.id)} onChange={(e) => setF({ ...f, recipients: e.target.checked ? [...f.recipients, p.id] : f.recipients.filter((x: string) => x !== p.id) })} /> {p.displayName || p.username}</label>)}</div>
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn" onClick={() => act(() => api.rsPost('', f), () => { setF(null); return 'Schedule saved.'; })}>Save</button>
          {f.id && <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.rsDelete(f.id), () => { setF(null); return 'Schedule deleted.'; })}>Delete</button>}
          <button type="button" className="lg-btn--ghost" onClick={() => setF(null)}>Cancel</button>
        </div>
      </div>}
    </section>
  );
}

/** Runs a published list, with its user-entered search fields. Reusable (used by
 *  Reports and the custom-menu host).
 *
 *  When it IS the screen it draws the shared title bar, so the running list has
 *  the <h1> the document title is taken from. When it is `embedded` the host
 *  screen owns that heading, so the bar is left off and there is exactly one
 *  <h1> either way. The list's own name stays an <h2> in both cases. */
export function RunList({ queryKey, onBack, embedded }: { queryKey: string; onBack?: () => void; embedded?: boolean }) {
  const [result, setResult] = useState<RunResult | null>(null);
  const [search, setSearch] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (values: Record<string, string>) => {
    setError(null); setBusy(true);
    try { setResult(await lcQuery.run(queryKey, values)); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  useEffect(() => { run({}); /* eslint-disable-next-line */ }, [queryKey]);

  const params = result?.params || [];
  const body = (
    <div className={`${(embedded) ? 'lg-reports__div-i1--v1a' : 'lg-reports__div-i1--v1b'}`}>
      {onBack && <button onClick={onBack} className="lg-text-brand lg-pointer lg-fw-600 lg-mb-4 lg-reports__btn-bg-white-bordered-2">← Reports</button>}
      <h2 className="lg-text-brand lg-reports__heading-spaced-2">{result?.name || 'List'}</h2>
      {params.length > 0 && (
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mb-4 lg-p-3 lg-reports__box-bg-page-rounded">
          {params.map((p) => (
            <label key={p.field} className="lg-fs-sm">
              <div className="lg-fw-600 lg-mb-1">{p.label}</div>
              <input className="lg-fs-md lg-reports__input-bordered-rounded" value={search[p.field] || ''} onChange={(e) => setSearch((s) => ({ ...s, [p.field]: e.target.value }))} onKeyDown={(e) => { if (e.key === 'Enter') run(search); }} />
            </label>
          ))}
          <button onClick={() => run(search)} className="lg-text-white lg-pointer lg-fw-600 lg-reports__btn-bg-brand-borderless">Search</button>
          <button onClick={() => { setSearch({}); run({}); }} className="lg-text-brand lg-pointer lg-fw-600 lg-reports__btn-bg-white-bordered-3">Clear</button>
        </div>
      )}
      {error && <div className="lg-text-danger lg-mb-3 lg-reports__box-bg-danger-wash-rounded" role="alert">{error}</div>}
      {busy && !result ? <div className="lg-text-muted">Loading…</div> : result ? <ReportBody result={result} /> : null}
    </div>
  );
  if (embedded) return body;
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Reports', result?.name || 'List')} />
      {body}
    </div>
  );
}
