import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, useFlash } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, emptyState } from './DataGrid';
import './styles/screens/batch4.css';

/* =============================================================================
 * WHAT FALLS DUE, AND WHAT THE COUNCIL SENDS ABOUT IT.
 *
 * Until this delivery nothing in this product fired before a date. Nineteen
 * screens compute "due" and "overdue" and all of them only display it, so the
 * answer to "tell me before this falls due" was: open the screen and look.
 *
 * Every reminder arrives SWITCHED OFF and this screen is where a council turns
 * one on, which is the whole point of it existing: installing a release must
 * never start sending mail to residents. The lead time is theirs too — twenty-one
 * days before a permit expires is a guess, and a council that posts letters
 * rather than emailing needs twenty-eight.
 *
 * "What is coming up" answers for a reminder that is OFF, deliberately: a council
 * deciding whether to switch one on can see exactly who would have been told and
 * about what, before anybody is told anything.
 * ===========================================================================*/
export function Reminders({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<any[]>([]);
  const [peek, setPeek] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');

  const load = () => {
    api.reminders().then((r) => { setD(r); setErr(null); })
      .catch((e: any) => setErr(`The reminder list could not be loaded, so none are shown. ${e?.message || String(e)}`.trim()));
    api.remindersSent().then(setSent).catch(() => setSent([]));
  };
  useEffect(() => { load(); }, []);

  async function save(w: any, patch: any) {
    setBusy(true); setErr(null);
    try {
      const r = await api.saveReminder({
        key: w.key,
        isEnabled: patch.isEnabled ?? w.isEnabled,
        leadDays: patch.leadDays ?? w.leadDays,
        secondLeadDays: patch.secondLeadDays === undefined ? w.secondLeadDays : patch.secondLeadDays,
        notifyEmail: patch.notifyEmail === undefined ? w.notifyEmail : patch.notifyEmail,
      });
      setD(r);
      setFlash(`${w.label} — saved.`);
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  }

  async function runNow() {
    setBusy(true); setErr(null);
    try {
      const r = await api.runReminders();
      setFlash(`${r.sent} reminder${r.sent === 1 ? '' : 's'} sent, ${r.corrected} record${r.corrected === 1 ? '' : 's'} brought up to date.`);
      load();
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  }

  const watches: any[] = d?.watches || [];
  const residents = watches.filter((w) => w.audience === 'resident');
  const staff = watches.filter((w) => w.audience === 'staff');

  return (
    <div>
      {/* moduleHeader returns the title bar's PROPS. Drawn as a child it handed
          React a plain object, which stopped the whole app the moment
          Administration, Reminders was opened (found by the 7 November sweep). */}
      <ScreenTitleBar {...moduleHeader('Administration', 'Reminders')} />
      <div className="lg-p-5">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      <div className="lg-hint lg-mb-4 lg-reminders__box">
        Each of these watches a date the council already holds and sends a reminder before it. They
        arrive switched off, so nothing is sent until somebody here decides it should be. The sweep
        runs once a day; <b>Run now</b> does the same thing immediately, which is how to see a
        reminder work rather than waiting until tomorrow.
      </div>
      {canEdit && <div className="lg-mb-4">
        <button className="lg-btn--ghost" disabled={busy} onClick={runNow}>Run now</button>
      </div>}

      <div className="lg-group-head">Reminders to a resident</div>
      <div className="lg-hint lg-mb-2" >
        Sent through the resident app and by email, which means a resident who has switched service
        updates off is not sent one. The wording is the council&rsquo;s: write it under
        Administration &rarr; Messages, or leave it and a plain sentence naming the reference, the
        date and the amount goes out instead.
      </div>
      {residents.map((w) => <WatchRow key={w.key} w={w} canEdit={canEdit} busy={busy} onSave={save} onPeek={setPeek} />)}

      <div className="lg-group-head lg-mt-5" >Reminders to the council</div>
      <div className="lg-hint lg-mb-2" >
        One email a day for each of these, listing everything inside the window rather than one
        message per item: fifty emails is a filter rule somebody writes, and then the reminder has
        been switched off without anybody deciding to. Each needs an address to go to.
      </div>
      {staff.map((w) => <WatchRow key={w.key} w={w} canEdit={canEdit} busy={busy} onSave={save} onPeek={setPeek} />)}

      {(d?.unknown || []).length > 0 && (
        <div className="lg-mt-5 lg-fs-md lg-reminders__card">
          <b>Settings for reminders this version does not have.</b> These were configured by a
          different build and are kept rather than deleted, because each one holds a decision:
          {' '}{(d.unknown || []).map((u: any) => u.key).join(', ')}.
        </div>
      )}

      <div className="lg-group-head lg-mt-6" >What has been sent</div>
      <div className="lg-hint lg-mb-2" >
        One row per reminder actually sent. It is also what stops a reminder being sent twice, so a
        row here is the reason somebody is not told the same thing again tomorrow.
      </div>
      <DataGrid gridId="reminders-sent" rows={sent} error={err}
        columns={[
          { key: 'label', label: 'Reminder' },
          { key: 'customerName', label: 'Sent to', render: (r: any) => r.customerName || (r.channel === 'email' ? 'the council' : '—') },
          { key: 'dueDate', label: 'Falls due', render: (r: any) => fmtDate(r.dueDate) },
          { key: 'leadDays', label: 'Days ahead', align: 'right' as const },
          { key: 'sentAt', label: 'Sent', render: (r: any) => fmtDate(r.sentAt) },
        ]}
        empty={emptyState('Nothing has been sent yet.',
          'Either no reminder is switched on, or nothing has come inside its window since it was. Use “What is coming up” on a reminder to see what it would send.')} />

      {peek && <UpcomingDialog peek={peek} onClose={() => setPeek(null)} />}
      </div>
    </div>
  );
}

function WatchRow({ w, canEdit, busy, onSave, onPeek }: {
  w: any; canEdit: boolean; busy: boolean; onSave: (w: any, patch: any) => void; onPeek: (p: any) => void;
}) {
  const [lead, setLead] = useState(String(w.leadDays));
  const [second, setSecond] = useState(w.secondLeadDays == null ? '' : String(w.secondLeadDays));
  const [email, setEmail] = useState(w.notifyEmail || '');
  const [looking, setLooking] = useState(false);
  useEffect(() => { setLead(String(w.leadDays)); setSecond(w.secondLeadDays == null ? '' : String(w.secondLeadDays)); setEmail(w.notifyEmail || ''); }, [w]);

  async function peek() {
    setLooking(true);
    try { onPeek(await api.remindersUpcoming(w.key, Number(lead) || w.leadDays)); }
    catch { onPeek({ key: w.key, label: w.label, rows: [], error: true }); }
    finally { setLooking(false); }
  }

  return (
    <div className="lg-mb-3 lg-reminders__watch-row-card">
      <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fw-700 lg-fs-base">
          <input type="checkbox" disabled={!canEdit || busy} checked={!!w.isEnabled}
            onChange={(e) => onSave(w, { isEnabled: e.target.checked, leadDays: Number(lead) || w.leadDays, notifyEmail: email })} />
          {w.label}
        </label>
        <span className="lg-fs-sm lg-text-muted">{w.screen}</span>
        {!w.isEnabled && <span className="lg-fs-sm lg-fw-700 lg-reminders__watch-row-pill">off</span>}
      </div>
      <div className="lg-fs-md lg-reminders__watch-row-box">{w.what}</div>
      <div className="lg-flex lg-gap-4 lg-items-end lg-wrap">
        <div>
          <label className="lg-block lg-fs-sm lg-fw-600 lg-mb-1 lg-reminders__watch-row-label">Days ahead</label>
          <input type="number" min={0} max={365} disabled={!canEdit || busy} className="lg-input lg-reminders__w90"
            value={lead} onChange={(e) => setLead(e.target.value)} />
        </div>
        <div>
          <label className="lg-block lg-fs-sm lg-fw-600 lg-mb-1 lg-reminders__watch-row-label">And again at (optional)</label>
          <input type="number" min={0} disabled={!canEdit || busy} className="lg-input lg-reminders__w120"
            placeholder="once only" value={second} onChange={(e) => setSecond(e.target.value)} />
        </div>
        {w.needsEmail && (
          <div className="lg-reminders__div-i1">
            <label className="lg-block lg-fs-sm lg-fw-600 lg-mb-1 lg-reminders__watch-row-label">Send the daily list to</label>
            <input type="email" disabled={!canEdit || busy} className="lg-input" placeholder="procurement@council.nsw.gov.au"
              value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
        )}
        {canEdit && <button className="lg-btn" disabled={busy}
          onClick={() => onSave(w, { leadDays: Number(lead) || 0, secondLeadDays: second === '' ? null : Number(second), notifyEmail: email })}>Save</button>}
        <button className="lg-btn--ghost" disabled={looking} onClick={peek}>{looking ? 'Looking…' : 'What is coming up'}</button>
      </div>
    </div>
  );
}

function UpcomingDialog({ peek, onClose }: { peek: any; onClose: () => void }) {
  return (
    <div className="lg-flex lg-items-start lg-justify-center lg-reminders__upcoming-dialog-layer" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={`Coming up — ${peek.label}`} className="lg-p-5 lg-reminders__upcoming-dialog-panel" onClick={(e) => e.stopPropagation()}>
        <div className="lg-flex lg-justify-between lg-items-baseline">
          <h2 className="lg-m-0 lg-fs-lg lg-text-brand">{peek.label}</h2>
          <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        </div>
        <div className="lg-hint lg-reminders__upcoming-dialog-box">
          Everything falling due within {peek.leadDays} day{peek.leadDays === 1 ? '' : 's'}. Nothing on
          this list has been sent anything by opening it.
        </div>
        {peek.error && <div className="lg-err" role="alert">This list could not be read.</div>}
        {!peek.error && !(peek.rows || []).length && <div className="lg-text-muted lg-fs-md">Nothing falls due in that window.</div>}
        {!!(peek.rows || []).length && (
          <table className="lg-w-full lg-collapse lg-fs-md">
            <thead><tr>{['Reference', 'What', 'Falls due', 'Value', ''].map((h, i) => (
              <th key={i} className={`lg-text-muted lg-fs-xs lg-uppercase lg-reminders__upcoming-dialog-head-cell lg-reminders__th-i2 ${(i === 3) ? 'lg-reminders__th-i2--v1a' : 'lg-reminders__th-i2--v1b'}`}>{h}</th>))}</tr></thead>
            <tbody>{peek.rows.map((r: any) => (
              <tr key={r.recordId}>
                <td className="lg-reminders__upcoming-dialog-cell">{r.reference}</td>
                <td className="lg-reminders__upcoming-dialog-cell">{r.detail}</td>
                <td className="lg-reminders__upcoming-dialog-cell">{fmtDate(r.dueDate)}</td>
                <td className="lg-text-right lg-reminders__upcoming-dialog-cell">{r.amount == null ? '—' : fmtMoney(r.amount)}</td>
                <td className="lg-text-muted lg-fs-sm lg-reminders__upcoming-dialog-cell">{r.alreadyTold ? 'already told' : ''}</td>
              </tr>))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

