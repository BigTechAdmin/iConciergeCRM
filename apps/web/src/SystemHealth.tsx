import { ReactNode, useEffect, useState } from 'react';
import { api } from './api';
import { fmtDateTime, StatusChip as KitChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { NavIcon } from './NavIcon';
import { AvailabilityPanel, MaintenancePanel, IncidentsPanel, ResponseTimesPanel } from './ServiceLevels';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * A WIDE TABLE SCROLLS INSIDE ITS OWN BOX — the page does not scroll sideways.
 *
 * Measured in Chromium on this screen: the Checks table had no scrolling
 * ancestor at all (overflow-x visible the whole way to <body>), so at 320 CSS px
 * the DOCUMENT scrolled 368px sideways, and at 200% zoom it still scrolled 48px.
 * That is WCAG 1.4.10 Reflow and 1.4.4 Resize Text, and it is the whole page that
 * moves: the left menu, the title bar and every other panel slide off with it.
 * Every register in the product already keeps its table inside `.lg-gridwrap`;
 * this screen was the one drawing bare <table>s straight into the page.
 *
 * A data table is allowed to scroll sideways: 1.4.10 exempts content that needs
 * a two-dimensional layout, and six columns of check results is exactly that.
 * What is not allowed is the page doing it.
 *
 * `tabIndex={0}` and a name are not decoration. A scroll box that only a mouse
 * can scroll is a new failure in place of the old one (WCAG 2.1.1), and axe's
 * `scrollable-region-focusable` is the rule that says so; these tables contain no
 * focusable content of their own, so the box has to be focusable itself. The
 * `role="region"` + `aria-label` give the stop something to announce.
 * ===========================================================================*/
function TableScroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="lg-system-health__table-scroll-box">
      {children}
    </div>
  );
}

/**
 * Administration → System Health.
 *
 * ## Why this screen exists
 *
 * "Is it working?" is a question a council asks out loud, usually because a
 * resident has just asked them. Until now the honest answer was "I don't know" —
 * `/metrics` exists but nothing on a single council machine scrapes it, and
 * every interesting failure (the queue dead-lettering, email misconfigured, the
 * disk filling, last night's backup not running) was silent.
 *
 * It is also the answer to the awkward question in the middle of this feature:
 * what happens when the broken thing IS email? An alert about email failing,
 * sent by email, is a joke. So every alert is recorded whether or not it could
 * be delivered, and this page shows the record — including a banner when alerts
 * are not reaching anybody. It needs no mail server, no scraper and no internet.
 *
 * ## Accessibility
 *
 * The staff app's grids and dialogs were recently made keyboard-accessible and
 * this screen matches that standard rather than regressing it: everything
 * clickable is a real <button>, the auto-refresh toggle is a real checkbox with
 * a <label> around it, the status of each check is conveyed by TEXT as well as
 * colour (a red dot alone is invisible to a screen reader and to about one man
 * in twelve), and the live region announces the overall state when it changes.
 */

const OK_FG = 'var(--lg-green-750)', OK_BG = 'var(--lg-success-wash)';
const BAD_FG = 'var(--lg-red-650)', BAD_BG = 'var(--lg-danger-wash)';
/* This screen has its OWN `MUT`, a slightly different grey from the kit's, and
   the fifteen places that use it are left exactly as they are: changing them
   would change the colour of half this screen, which is not what a token sweep
   is for. It does mean the kit's muted grey has to come in under another name,
   which is what `MUT_TOKEN` is — see the one use of it below. */
const MUT = 'var(--lg-grey-550)';

/* One of the three screens that had named its OWN component `StatusChip`, which
 * is the finding in miniature. It keeps the name its call sites use and is now
 * the kit's chip: a boolean, so the tone is given rather than read off a word. */
function StatusChip({ ok, okLabel = 'OK', badLabel = 'Needs attention' }: { ok: boolean; okLabel?: string; badLabel?: string }) {
  return <KitChip label={ok ? okLabel : badLabel} tone={ok ? 'good' : 'bad'} />;
}

/** Every timestamp on this screen is an ABSOLUTE clock time (fmtDateTime, the
 *  app's one date-and-time format) — never "3 minutes ago" alone. When you are
 *  working out whether last night's backup ran, the actual clock time is the
 *  answer, and this screen is read on whatever workstation is to hand, so it
 *  cannot be left to that machine's regional setting to decide the order of the
 *  day and the month. `ago` only ever accompanies one; it never replaces it. */
function ago(ts: string | null | undefined): string {
  if (!ts) return '';
  const ms = Date.now() - new Date(ts).getTime();
  if (!isFinite(ms) || ms < 0) return '';
  const m = Math.round(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.round(h / 24)} days ago`;
}

function Tile({ label, value, sub, ok }: { label: string; value: string; sub?: string; ok?: boolean }) {
  return (
    <div className="lg-system-health__tile-card lg-system-health__div-i1" style={cssVars({ '--lg-system-health-i1-background': cssPx(ok === undefined ? 'var(--lg-white)' : ok ? OK_BG : BAD_BG) })}>
      <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-system-health__letter-spacing-05px">{label}</div>
      <div className={`lg-fs-xl lg-fw-700 lg-mt-1 ${(ok === false) ? 'lg-system-health__div-i2--v1a' : 'lg-system-health__div-i2--v1b'}`}>{value}</div>
      {sub && <div className="lg-fs-sm lg-text-muted lg-mt-1">{sub}</div>}
    </div>
  );
}

/* =============================================================================
 * OUTBOUND SENDING, AND THE LEDGER OF WHAT WAS WITHHELD.
 *
 * The API has answered GET /api/environment/withheld since the environment work
 * shipped, and no screen in the staff app has ever rendered a byte of it. The
 * feature was built and unreachable, which is a defect class this project has
 * been bitten by more than once: a control nobody can reach is a control nobody
 * can rely on, and "we could not tell whether the block was working" is exactly
 * the state the block exists to end.
 *
 * WHY IT BELONGS ON THIS SCREEN. "Is it working?" is what System Health answers,
 * and the most consequential version of that question before a go-live is "will
 * this system actually contact residents, or is it the copy?". It sits directly
 * under the alerting banners because they say the same kind of thing (an alert
 * that reached nobody, a notice that reached nobody) and an administrator
 * reading one wants the other.
 *
 * THE SENTENCE COMES FIRST. environment.service.ts withheld() composes it, in
 * plain English, in both directions: "This is the production environment.
 * Notifications, emails, text messages and payments are sent normally", or how
 * many messages this environment withheld and that no resident received
 * anything. One sentence, written once in the API so the screens cannot drift.
 *
 * PERMISSION. The route is @RequirePermission('admin.health'). So is
 * /api/ops/health. So is the System Health menu entry, and so is the screen
 * itself (App.tsx renders NoAccess without it). Four places, one string.
 * ===========================================================================*/
function OutboundWithheldPanel({ data, error }: { data: any | null; error: string | null }) {
  const byChannel: any[] = data?.byChannel || [];
  const recent: any[] = data?.recent || [];
  const production = !!data?.isProduction;

  return (
    <>
      <div className="lg-group-head lg-mt-6" >Outbound sending</div>

      {/* A failed read says so. This screen has just been through a sweep making
          every failed load honest, and a panel that quietly showed nothing here
          would read as "nothing has been withheld", which is the one wrong
          answer it must never give. House pattern: style first, role after. */}
      {error && <div className="lg-err" role="alert">Could not read what this environment has withheld: {error}</div>}

      {!data && !error && <div className="lg-text-muted">Loading…</div>}

      {data && <>
        {/* The statement, first and prominent. It is the API's own sentence,
            not one composed here, so the staff app, the ledger and the test
            suite are all quoting the same words. */}
        <div role="status" aria-live="polite" className={`lg-mb-3 lg-fs-base lg-fw-600 lg-system-health__outbound-withheld-panel-box lg-system-health__div-i3 ${(production) ? 'lg-system-health__div-i3--v1a' : 'lg-system-health__div-i3--v1b'}`} style={cssVars({ '--lg-system-health-i3-background': cssPx(production ? OK_BG : 'var(--lg-amber-50)') })}>
          {data.statement || (production
            ? 'This is the production environment.'
            : 'This environment blocks all outbound sending.')}
        </div>

        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
          <Tile label="Environment" value={String(data.environment || 'unknown')}
            sub={production ? 'Messages are sent normally' : 'Nothing sent from here reaches a resident'} />
          <Tile label="Messages withheld" value={Number(data.totalWithheld || 0).toLocaleString()}
            sub={production ? 'Production withholds nothing' : 'None of them left this machine'} />
          <Tile label="Connections blocked" value={Number(data.blockedConnections || 0).toLocaleString()}
            sub="Stopped at the socket, with no sender involved" />
        </div>

        {/* By channel. Empty is stated in words rather than left blank: "no rows"
            and "we could not read the rows" look identical otherwise. */}
        {byChannel.length === 0
          ? <div className="lg-text-muted lg-italic lg-mb-4">
              {production
                ? 'Nothing has been withheld, because this is the production environment and nothing is blocked.'
                : 'Nothing has been withheld yet. Nothing has tried to send since this environment was set up.'}
            </div>
          : (
            <TableScroll label="Messages withheld by channel">
            <table className="lg-table lg-mb-4" >
              <caption className="lg-text-left lg-fs-sm lg-text-muted lg-system-health__outbound-withheld-panel-caption">
                Every message this environment refused to send, counted by channel. None of them left this machine.
              </caption>
              <thead>
                <tr>
                  <th className="lg-th--last" scope="col">Channel</th>
                  <th className="lg-th--last" scope="col">Withheld</th>
                </tr>
              </thead>
              <tbody>
                {byChannel.map((c: any) => (
                  <tr key={String(c.channel)}>
                    <td className="lg-td">{c.channel}</td>
                    <td className="lg-td">{Number(c.withheld || 0).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </TableScroll>
          )}

        <div className="lg-group-head lg-mt-0" >Most recent</div>
        {recent.length === 0
          ? <div className="lg-text-muted lg-italic">
              {production
                ? 'There is nothing to list. Production sends its messages rather than holding them.'
                : 'There is nothing to list yet. The moment something tries to send, it appears here.'}
            </div>
          : (
            <TableScroll label="Most recent withheld messages">
            <table className="lg-table">
              <caption className="lg-text-left lg-fs-sm lg-text-muted lg-system-health__outbound-withheld-panel-caption">
                Who WOULD have been contacted, so the size of a run is visible before it is repeated for real.
                The addresses and numbers are masked: a ledger proving nothing was sent must not become a second
                copy of the contact register.
              </caption>
              <thead>
                <tr>
                  <th className="lg-th--last" scope="col">When</th>
                  <th className="lg-th--last" scope="col">Channel</th>
                  <th className="lg-th--last" scope="col">Would have gone to</th>
                  <th className="lg-th--last" scope="col">What it was</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r: any, i: number) => (
                  <tr key={i}>
                    <td className="lg-td lg-nowrap" >{fmtDateTime(r.at)}</td>
                    <td className="lg-td">{r.channel}</td>
                    {/* `recipient` when the row came out of the database, `target`
                        when it came from the in-process tally, which is what
                        answers on a database from before migration 0237. */}
                    <td className="lg-td">{r.recipient || r.target || <span className="lg-empty">Not recorded</span>}</td>
                    <td className="lg-td lg-system-health__max-width-460px">
                      {r.summary || <span className="lg-empty">Not recorded</span>}
                      {r.reason && <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.reason}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </TableScroll>
          )}
      </>}
    </>
  );
}

const OUTCOME: Record<string, string> = { pass: 'Passed', fail: 'Failed', partial: 'Partly worked' };

/** WF-H3, WP18.04, WP18.11: every restore test, scripted or by hand, against the 24 hour RPO and 8 hour RTO. */
function RestoreTestsPanel() {
  const [d, setD] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const load = () => api.restoreTests().then((x) => { setD(x); setErr(null); }).catch((e: any) => setErr(e.message || String(e)));
  useEffect(() => { load(); }, []);
  async function save() {
    setSaving(true);
    try { await api.recordRestoreTest(form); setForm(null); await load(); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setSaving(false); }
  }
  const set = (k: string) => (e: any) => setForm({ ...form, [k]: e.target.value });
  return (<>
    <div className="lg-group-head lg-mt-6" >Restore tests</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {d && <>
      <div className={`lg-banner lg-mb-3 lg-system-health__div-i4 ${(d.due) ? 'lg-system-health__div-i4--v1a' : 'lg-system-health__div-i4--v1b'}`} style={cssVars({ '--lg-system-health-i4-background': cssPx(d.due ? BAD_BG : OK_BG) })} role="status">
        {d.lastPassAt
          ? <>The last restore test that passed was {fmtDateTime(d.lastPassAt)} ({d.daysSinceLastPass} day{d.daysSinceLastPass === 1 ? '' : 's'} ago).</>
          : <>No restore test has passed yet.</>}
        {' '}{d.due ? `A restore test is due: one is expected at least every ${d.everyDays} days.` : `The next is due within ${d.everyDays - (d.daysSinceLastPass || 0)} days.`}
        {' '}The council's objectives: data lost no older than {d.rpoHours} hours (RPO), and the system back within {d.rtoHours} hours (RTO).
      </div>
      {d.continuous && <div className="lg-fs-md lg-mb-3" role="status">
        <b>Continuous archiving (recovery point one hour):</b> {d.continuous.text}
      </div>}
      <div className="lg-fs-md lg-text-muted lg-mb-3 lg-system-health__max-width-900px">
        Run <code>Restore-Test.bat</code> on the database server to restore the newest backup into a scratch database, compare it with the live one and record the result here.
        A restore rehearsed by hand, such as the yearly disaster recovery exercise on another machine, is recorded with the button below.
      </div>
      {!form && <button type="button" className="lg-btn--ghost lg-mb-3" onClick={() => setForm({ outcome: 'pass', testedAt: new Date().toISOString().slice(0, 10) })}>Record a restore test done by hand</button>}
      {form && (
        <div className="lg-p-3 lg-mb-3 lg-system-health__restore-tests-panel-card">
          <div className="lg-flex lg-gap-3 lg-wrap">
            <label className="lg-label">Date of the test<DateInput type="date" className="lg-input" value={form.testedAt || ''} onChange={set('testedAt')} /></label>
            <label className="lg-label">Outcome<select className="lg-input" value={form.outcome} onChange={set('outcome')}><option value="pass">Passed</option><option value="partial">Partly worked</option><option value="fail">Failed</option></select></label>
            <label className="lg-label">Backup file<input className="lg-input" value={form.backupFile || ''} onChange={set('backupFile')} /></label>
            <label className="lg-label">Age of the backup (hours)<input type="number" min={0} className="lg-input" value={form.backupAgeHours ?? ''} onChange={set('backupAgeHours')} /></label>
            <label className="lg-label">Time to restore (minutes)<input type="number" min={0} className="lg-input" value={form.restoreMinutes ?? ''} onChange={set('restoreMinutes')} /></label>
            <label className="lg-label">Restored to (machine)<input className="lg-input" value={form.host || ''} onChange={set('host')} /></label>
          </div>
          <label className="lg-label lg-block" >What was done and checked<textarea className="lg-input lg-w-full lg-system-health__min-height-70px" value={form.notes || ''} onChange={set('notes')} /></label>
          <div className="lg-flex lg-gap-2">
            <button type="button" className="lg-btn" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
      <TableScroll label="Restore tests">
        <table className="lg-table">
          <thead><tr>
            <th className="lg-th--last" scope="col">When</th><th className="lg-th--last" scope="col">How</th><th className="lg-th--last" scope="col">Outcome</th>
            <th className="lg-th--last" scope="col">Backup age</th><th className="lg-th--last" scope="col">Restore time</th><th className="lg-th--last" scope="col">Tables</th><th className="lg-th--last" scope="col">Notes</th>
          </tr></thead>
          <tbody>
            {d.tests.length === 0 && <tr><td className="lg-td" colSpan={7}><span className="lg-text-muted lg-italic">No restore test has been recorded.</span></td></tr>}
            {d.tests.map((t: any) => (
              <tr key={t.id}>
                <td className="lg-td lg-nowrap" >{fmtDateTime(t.testedAt)}</td>
                <td className="lg-td">{t.method === 'scripted' ? 'Restore-Test.bat' : `By hand${t.recordedBy ? `, recorded by ${t.recordedBy}` : ''}`}{t.host ? ` on ${t.host}` : ''}</td>
                <td className="lg-td"><StatusChip ok={t.outcome === 'pass'} okLabel="Passed" badLabel={OUTCOME[t.outcome] || t.outcome} /></td>
                <td className="lg-td">{t.backupAgeHours == null ? '' : `${t.backupAgeHours} h${t.rpoMet === false ? ' (over the RPO)' : ''}`}</td>
                <td className="lg-td">{t.restoreMinutes == null ? '' : `${t.restoreMinutes} min${t.rtoMet === false ? ' (over the RTO)' : ''}`}</td>
                <td className="lg-td">{t.tablesExpected ? `${t.tablesRestored} of ${t.tablesExpected}` : ''}</td>
                <td className="lg-td lg-system-health__max-width-380px">{t.notes || (t.backupFile ? t.backupFile : '')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </>}
  </>);
}

/** WP18.05, WP18.12, BR-E07: everything the council holds, in open formats, in one folder. Shown to admin.config only. */
function ExitExportPanel() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => api.exitExports().then((r) => { setRows(r); setErr(null); })
    .catch((e: any) => { if (/403|permission|not allowed/i.test(String(e?.message))) setHidden(true); else setErr(e.message || String(e)); });
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!rows?.some((r) => r.status === 'running')) return;
    const t = setInterval(load, 3000); return () => clearInterval(t);
  }, [rows]);
  async function start() {
    setBusy(true);
    try { await api.startExitExport(); await load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  if (hidden) return null;
  const ST: Record<string, string> = { running: 'Running', finished: 'Finished', finished_with_problems: 'Finished with problems', failed: 'Failed' };
  return (<>
    <div className="lg-group-head lg-mt-6" >Exit export</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <div className="lg-fs-md lg-text-muted lg-mb-3 lg-system-health__max-width-900px">
      Writes every record the council holds in iConciergeCRM to a folder on the server, in open formats: a CSV file for every table, every attachment as the file it was,
      the column definitions, and a checksum for each file. It is the council's data, to take to another system or keep. Passwords, second factor seeds and other credentials are left out.
      Bank details are included, so keep the folder as securely as the database.
    </div>
    {busy || rows?.some((r) => r.status === 'running')
      ? <div className="lg-fs-md lg-text-muted lg-mb-3" role="status">An exit export is being written. This list updates when it finishes.</div>
      : <button type="button" className="lg-btn--ghost lg-mb-3" onClick={start}>Make an exit export now</button>}
    {rows && rows.length > 0 && (
      <TableScroll label="Exit exports">
        <table className="lg-table">
          <thead><tr><th className="lg-th--last" scope="col">Started</th><th className="lg-th--last" scope="col">By</th><th className="lg-th--last" scope="col">State</th><th className="lg-th--last" scope="col">Written</th><th className="lg-th--last" scope="col">Folder</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td className="lg-td lg-nowrap" >{fmtDateTime(r.startedAt)}</td>
              <td className="lg-td">{r.startedBy || ''}</td>
              <td className="lg-td">{r.status === 'running' ? 'Running' : <StatusChip ok={r.status === 'finished'} okLabel="Finished" badLabel={ST[r.status] || r.status} />}
                {Array.isArray(r.problems) && r.problems.length > 0 && <div className="lg-fs-sm lg-mt-1 lg-system-health__color-red-650">{r.problems.length} item(s) could not be written; see manifest.json</div>}</td>
              <td className="lg-td">{r.tables != null ? `${r.tables} tables, ${Number(r.rowsWritten || 0).toLocaleString()} rows, ${r.filesWritten} files` : ''}</td>
              <td className="lg-td lg-fs-sm lg-system-health__font-family-monospace">{r.folder}</td>
            </tr>
          ))}</tbody>
        </table>
      </TableScroll>
    )}
  </>);
}

export function SystemHealth() {
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(true);
  /* The withheld ledger is loaded SEPARATELY and reports its own failure. It is
     a different endpoint, and folding it into the health call would mean one
     slow or broken read blanked the other, or worse, reported it as healthy. */
  const [env, setEnv] = useState<any | null>(null);
  const [envError, setEnvError] = useState<string | null>(null);

  const load = () => {
    void api.envWithheld().then((d) => { setEnv(d); setEnvError(null); }).catch((e: any) => setEnvError(e.message || String(e)));
    return api.opsHealth().then((d) => { setData(d); setError(null); }).catch((e: any) => setError(e.message || String(e)));
  };
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!auto) return;
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [auto]);

  async function runNow() {
    setBusy(true);
    try { setData(await api.opsRunChecks()); setError(null); }
    catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  }

  const checks: any[] = data?.checks || [];
  /* Build 51 (Changes v14): a check an administrator has acknowledged, with the
     reason, does not count against the page; it shows red again when it fails afresh. */
  const failing = checks.filter((c) => !c.ok && !c.acknowledged);
  const [ack, setAck] = useState<{ key: string; label: string; note: string; days: string } | null>(null);
  const [dl, setDl] = useState<{ queue: string | null; note: string } | null>(null);
  const [actErr, setActErr] = useState<string | null>(null);
  const [actMsg, setActMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, done: string) => { setActErr(null); setActMsg(null); try { const r = await fn(); setData(r?.health || r); setActMsg(done); setAck(null); setDl(null); } catch (e: any) { setActErr(e?.message || String(e)); } };
  const backup = data?.backup;

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'System Health')}>
        <button type="button" className="lg-btn--ghost lg-text-white lg-system-health__button-i5"
          disabled={busy} onClick={runNow}>{busy ? 'Checking…' : 'Run checks now'}</button>
      </ScreenTitleBar>

      <div className="lg-p-5">
        {/* A failed read is an alert, not a status: it was already red, but it
            was announced politely, so a screen-reader user was told the health
            of the system could not be read only if they happened to be reading
            that part of the page. House pattern: style first, role after. */}
        {error && <div className="lg-err lg-mb-3" role="alert">Could not read the system health: {error}</div>}

        {!data && !error && <div className="lg-system-health__color-mut">Loading…</div>}

        {data && <>
          {/* Announced by a screen reader when it changes, not just coloured. */}
          <div role="status" aria-live="polite" className={`lg-flex lg-items-center lg-gap-3 lg-mb-4 lg-system-health__outbound-withheld-panel-box lg-system-health__div-i6 ${(failing.length) ? 'lg-system-health__div-i6--v1a' : 'lg-system-health__div-i6--v1b'}`} style={cssVars({ '--lg-system-health-i6-background': cssPx(failing.length ? BAD_BG : OK_BG) })}>
            <NavIcon label="System Health" size={22} />
            <div>
              <div className="lg-fw-700 lg-fs-lg">
                {checks.length === 0
                  ? 'No checks have run yet.'
                  : failing.length === 0
                    ? 'Everything is working.'
                    : `${failing.length} of ${checks.length} checks need attention.`}
              </div>
              <div className="lg-fs-md lg-mt-1">
                {checks.length === 0
                  ? 'The first check runs within a minute of the API starting. Use “Run checks now” if you don’t want to wait.'
                  : failing.map((c) => c.label).join(' · ') || `Last checked ${ago(checks[0]?.lastRunAt) || 'recently'}.`}
              </div>
            </div>
          </div>

          {/* Alerts that cannot be delivered. THE case this whole screen exists
              for: if email is what broke, nothing was emailed and this is the
              only place anyone will find out. */}
          {data.alerting?.configured && data.alerting?.lastError && (
            <div className="lg-banner lg-mb-4 lg-system-health__band" role="status">
              <b>Alerts are not reaching anybody.</b> The last attempt to email {data.alerting.recipients} failed:
              {' '}{data.alerting.lastError}. Until that is fixed, this screen is the only place alerts appear.
            </div>
          )}
          {!data.alerting?.configured && (
            <div className="lg-banner lg-mb-4 lg-system-health__band-2" role="status">
              No alert address is set, so nothing here is emailed to anyone. Set <code>OPS_ALERT_EMAIL</code> in the
              environment file to have failures sent to your IT contact as well as shown here.
            </div>
          )}
        </>}

        {/* OUTSIDE the `data &&` block on purpose. This is a different endpoint,
            and whether the council's system is sending to residents at all is
            not a fact that should disappear because the health checks could not
            be read. Each half reports its own failure. */}
        <OutboundWithheldPanel data={env} error={envError} />

        {data && <>
          <div className="lg-flex lg-gap-3 lg-wrap lg-mb-5 lg-mt-6">
            <Tile label="Last backup" ok={data.backupOk !== false}
              value={backup?.lastSuccessAt ? fmtDateTime(backup.lastSuccessAt) : 'Never recorded'}
              sub={backup?.lastSuccessAt ? `${ago(backup.lastSuccessAt)}${backup.fileName ? ` · ${backup.fileName}` : ''}` : `Expected at least every ${backup?.maxAgeHours ?? 36} hours`} />
            <Tile label="Jobs waiting" value={String(data.queueDepth ?? 0)} sub="Background work not yet run" />
            <Tile label="Dead letters" ok={(data.deadLetters ?? 0) === 0} value={String(data.deadLetters ?? 0)}
              sub="Jobs that failed for good — often an unsent email" />
            <Tile label="Build" value={String(data.build || '—')} sub={`${data.host || ''} · up ${Math.round((data.uptimeSeconds || 0) / 60)} min`} />
          </div>

          {actErr && <div className="lg-err lg-mb-2" role="alert">{actErr}</div>}
          {actMsg && <div className="lg-banner lg-mb-2" role="status">{actMsg}</div>}
          <div className="lg-group-head lg-mt-0" >Checks</div>
          <TableScroll label="System health checks">
          <table className="lg-table">
            <caption className="lg-text-left lg-fs-sm lg-text-muted lg-system-health__outbound-withheld-panel-caption">
              Each check runs on the API's maintenance tick. A check must fail {data.watchdog?.failThreshold ?? 2} times in a row
              before anyone is emailed, and the same failure is not repeated for {data.watchdog?.cooldownMinutes ?? 360} minutes.
            </caption>
            <thead>
              <tr>
                <th className="lg-th--last" scope="col">Status</th>
                <th className="lg-th--last" scope="col">Check</th>
                <th className="lg-th--last" scope="col">What it says</th>
                <th className="lg-th--last" scope="col">Last run</th>
                <th className="lg-th--last" scope="col">Last failed</th>
                <th className="lg-th--last" scope="col">Alerts</th>
                <th className="lg-th--last" scope="col"><span className="lg-sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {checks.length === 0 && <tr><td className="lg-td" colSpan={7}><span className="lg-text-muted lg-italic">Nothing recorded yet.</span></td></tr>}
              {checks.map((c) => (
                <tr key={c.key}>
                  <td className="lg-td">{!c.ok && c.acknowledged ? <KitChip label="Acknowledged" tone="good" /> : <StatusChip ok={c.ok} />}</td>
                  <td className="lg-td"><b className="lg-text-brand">{c.label}</b></td>
                  <td className="lg-td lg-system-health__max-width-460px">
                    {c.detail || '—'}
                    {!c.ok && c.since && !c.acknowledged && <div className="lg-fs-sm lg-mt-1 lg-system-health__color-red-650">Failing since {fmtDateTime(c.since)} ({ago(c.since)})</div>}
                    {c.acknowledged && <div className="lg-fs-sm lg-mt-1">Acknowledged{c.acknowledged.by ? ` by ${c.acknowledged.by}` : ''} on {fmtDateTime(c.acknowledged.at)}: {c.acknowledged.note}{c.acknowledged.expiresAt ? ` Until ${fmtDateTime(c.acknowledged.expiresAt)}, or until it fails afresh.` : ''}</div>}
                    {ack?.key === c.key && <div className="lg-mt-2">
                      <label className="lg-label">Why it can be set aside<input className="lg-input" value={ack?.note || ""} placeholder="For example: email is not used until go-live" onChange={(e) => setAck((a) => a && { ...a, note: e.target.value })} /></label>
                      <label className="lg-label">For how many days (1 to 30)<input type="number" min={1} max={30} className="lg-input" value={ack?.days || ""} onChange={(e) => setAck((a) => a && { ...a, days: e.target.value })} /></label>
                      <div className="lg-flex lg-gap-2 lg-mt-1"><button type="button" className="lg-btn" onClick={() => ack && act(() => api.opsAcknowledge(c.key, ack.note, Number(ack.days) || 7), `${c.label} is acknowledged.`)}>Acknowledge</button><button type="button" className="lg-btn--ghost" onClick={() => setAck(null)}>Cancel</button></div>
                    </div>}
                  </td>
                  <td className="lg-td lg-nowrap" >{fmtDateTime(c.lastRunAt)}</td>
                  <td className="lg-td lg-nowrap" >{c.lastFailAt ? fmtDateTime(c.lastFailAt) : 'Never'}</td>
                  <td className="lg-td lg-nowrap" >
                    {c.alertCount > 0 ? `${c.alertCount} sent · last ${ago(c.lastAlertAt)}` : '—'}
                  </td>
                  <td className="lg-td lg-nowrap">
                    {!c.ok && !c.acknowledged && ack?.key !== c.key && <button type="button" className="lg-btn--ghost" onClick={() => setAck({ key: c.key, label: c.label, note: '', days: '7' })}>Acknowledge</button>}
                    {c.acknowledged && <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.opsUnacknowledge(c.key), `${c.label} is no longer acknowledged.`)}>Undo</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </TableScroll>

          <div className="lg-group-head lg-mt-6" >Background job queue</div>
          {(!data.queues || data.queues.length === 0)
            ? <div className="lg-text-muted lg-italic">Nothing in the queue.</div>
            : (
              <TableScroll label="Background job queue">
              <table className="lg-table">
                <thead><tr><th className="lg-th--last" scope="col">Queue</th><th className="lg-th--last" scope="col">State</th><th className="lg-th--last" scope="col">Jobs</th><th className="lg-th--last" scope="col"><span className="lg-sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {data.queues.map((q: any) => (
                    <tr key={`${q.queue}:${q.status}`}>
                      <td className="lg-td">{q.queue}</td>
                      <td className="lg-td">{q.status === 'failed' ? <StatusChip ok={false} badLabel="Dead letter" /> : q.status}</td>
                      <td className="lg-td">{q.n}</td>
                      <td className="lg-td">{q.status === 'failed' && <div className="lg-flex lg-gap-2 lg-wrap">
                        {dl?.queue === q.queue ? <>
                          <input className="lg-input" aria-label={`Why the ${q.queue} dead letters can be set aside`} placeholder="Why they can be set aside" value={dl?.note || ""} onChange={(e) => setDl((d) => d && { ...d, note: e.target.value })} />
                          <button type="button" className="lg-btn" onClick={() => dl && act(() => api.opsDismissDeadLetters(dl.note, q.queue), `The ${q.n} ${q.queue} dead letters are set aside. They are kept, with your reason, and no longer count.`)}>Set aside</button>
                          <button type="button" className="lg-btn--ghost" onClick={() => setDl(null)}>Cancel</button></>
                        : <><button type="button" className="lg-btn--ghost" onClick={() => setDl({ queue: q.queue, note: '' })}>Clear</button>
                          <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.opsRetryDeadLetters(q.queue), `The ${q.queue} dead letters are back in the queue and will be tried again.`)}>Retry</button></>}
                      </div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </TableScroll>
            )}

          <div className="lg-group-head lg-mt-6" >Recent alerts</div>
          {(!data.events || data.events.length === 0)
            ? <div className="lg-text-muted lg-italic">No alerts have been raised.</div>
            : (
              <TableScroll label="Recent alerts">
              <table className="lg-table">
                <thead>
                  <tr>
                    <th className="lg-th--last" scope="col">When</th>
                    <th className="lg-th--last" scope="col">Check</th>
                    <th className="lg-th--last" scope="col">What happened</th>
                    <th className="lg-th--last" scope="col">Emailed</th>
                  </tr>
                </thead>
                <tbody>
                  {data.events.map((e: any, i: number) => (
                    <tr key={i}>
                      <td className="lg-td lg-nowrap" >{fmtDateTime(e.at)}</td>
                      <td className="lg-td">{e.check_key}{e.kind === 'recovered' ? ' (resolved)' : ''}</td>
                      <td className="lg-td lg-system-health__max-width-460px">{e.detail}</td>
                      <td className="lg-td">
                        {e.delivered ? <StatusChip ok okLabel="Sent" /> : <><StatusChip ok={false} badLabel="Not sent" />
                          {e.delivery_error && <div className="lg-fs-sm lg-text-muted lg-mt-1">{e.delivery_error}</div>}</>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </TableScroll>
            )}

          <div className="lg-group-head lg-mt-6" >Log file</div>
          <div className="lg-fs-md lg-system-health__color-blue-750">
            {data.logging?.enabled
              ? <>Writing to <code>{data.logging.file}</code> — {data.logging.written} entries, {data.logging.rotations} rotations
                  {data.logging.failures > 0 && <span className="lg-system-health__color-red-650">, {data.logging.failures} write failures ({data.logging.lastError})</span>}.</>
              : <>No log file is being written. The API is logging to its console window only, so nothing survives a restart.
                  Set <code>LOG_DIR</code> in the environment file to keep a rotated log on disk.</>}
          </div>

          <AvailabilityPanel />
          <ResponseTimesPanel />
          <MaintenancePanel />
          <IncidentsPanel />
          <RestoreTestsPanel />
          <ExitExportPanel />

          <div className="lg-flex lg-items-center lg-gap-4 lg-mt-6 lg-pt-3 lg-system-health__border-top-1px-solid-grey-50">
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-system-health__color-blue-750">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Refresh every 30 seconds
            </label>
            <button type="button" className="lg-btn--ghost" onClick={load}>Refresh now</button>
            <span className="lg-fs-sm lg-text-muted">Read at {fmtDateTime(data.generatedAt)}</span>
          </div>
        </>}
      </div>
    </div>
  );
}
