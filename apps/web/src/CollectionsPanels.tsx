import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { PURPLE, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useDialogForm, RequiredMark } from './Dialog';
import { Drawer } from './Drawer';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * SUNDRY-DEBTOR COLLECTIONS — the staff screens.
 *
 * Four things on these screens are not cosmetic, and each one is here because a
 * demand for money goes to a person who then rings the council:
 *
 *   THE REGISTER SAYS WHO WILL NOT BE WRITTEN TO, AND WHY, BEFORE THE BUTTON IS
 *   PRESSED. Every row carries either "will be written to" or the sentence
 *   explaining why not, and the sentences come from the same code the run uses.
 *   The old register could only list overdue debtors, so an officer asked "did
 *   the run go to Mrs Nguyen" had to guess.
 *
 *   THERE IS NO FIELD ANYWHERE HERE THAT SETS A STAGE. The step a debtor is at
 *   falls out of the council's own ladder and the age of the oldest invoice the
 *   council is entitled to chase. A dropdown would let an officer put somebody
 *   on the final notice by hand, and the council would then be unable to say
 *   why the demand went out.
 *
 *   THE WORDING OF EVERY STEP IS BLANK UNTIL THE COUNCIL WRITES IT, and sending
 *   cannot be switched on until it has been. The screen says so at the top of
 *   the register rather than letting an officer discover it mid-run. Clearing a
 *   step's words switches sending back off, and the save says so.
 *
 *   AN ARRANGEMENT IS DECIDED BY SOMEBODY, ON ITS OWN PERMISSION, AND THE
 *   SCREEN SHOWS WHAT IT IS BEING DECIDED AGAINST: what was offered, what the
 *   debtor said, how long it will take to clear, and what the council's own
 *   limit is. A screen with an Approve button and no arithmetic is a screen
 *   where nobody can see that the offer clears the debt in nine years.
 * ===========================================================================*/

const FREQ: Array<[string, string]> = [
  ['weekly', 'Weekly'],
  ['fortnightly', 'Fortnightly'],
  ['monthly', 'Monthly'],
  ['quarterly', 'Quarterly'],
];
const freqLabel = (f?: string | null) => (FREQ.find((x) => x[0] === f) || [, f || '—'])[1];

const HOW: Array<[string, string]> = [
  ['counter', 'At the counter'],
  ['phone', 'By telephone'],
  ['email', 'By email'],
  ['portal', 'In the app'],
  ['letter', 'By letter'],
  ['other', 'Some other way'],
];
const howLabel = (h?: string | null) => (HOW.find((x) => x[0] === h) || [, h || '—'])[1];

const OUTCOMES: Array<[string, string]> = [
  ['invoice_stands', 'The invoice stands as it is'],
  ['credit_raised', 'A credit note is being raised'],
  ['invoice_cancelled', 'The invoice is being cancelled'],
  ['other', 'Something else'],
];

const today = () => new Date().toISOString().slice(0, 10);

// ===========================================================================
// THE CHASE REGISTER
// ===========================================================================
export function ChaseRegister({ canEdit, canRun, onOpenDebtor }: {
  canEdit: boolean; canRun: boolean; onOpenDebtor?: (id: string) => void;
}) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [onlyChaseable, setOnlyChaseable] = useState(false);
  const [act, setAct] = useState<{ kind: string; row: any } | null>(null);
  const [running, setRunning] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.colRegister(onlyChaseable ? { chaseable: 'true' } : {})
      .then((r) => { setD(r); setErr(null); })
      .catch((e: any) => { setD(null); setErr(e?.message || String(e)); });
  }, [key, onlyChaseable]);
  const done = (m: string) => { setAct(null); setFlash(m); setKey((k) => k + 1); };

  if (err) return <div className="lg-err" role="alert">The chase register could not be loaded. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;

  const cols: GridCol[] = [
    { key: 'debtorNumber', label: 'Account', width: 110, render: (r) => <b className="lg-text-brand">{r.debtorNumber}</b> },
    { key: 'name', label: 'Debtor' },
    { key: 'overdue', label: 'Overdue', align: 'right', width: 110, render: (r) => fmtMoney(r.overdue), value: (r) => Number(r.overdue) },
    {
      key: 'oldestDays', label: 'Oldest', align: 'right', width: 90,
      render: (r) => `${r.oldestDays} d`, value: (r) => Number(r.oldestDays),
    },
    {
      key: 'stageName', label: 'Step', width: 170,
      render: (r) => (r.stageId
        ? <span>{r.stageName}{r.stageAppliesFee ? <span className="lg-text-muted"> · fee</span> : null}</span>
        : <span className="lg-text-muted">below the floor</span>),
      value: (r) => r.stageName || '',
    },
    {
      key: 'queried', label: 'Queried', align: 'right', width: 90,
      render: (r) => (Number(r.queried) > 0
        ? <StatusChip label={String(r.queried)} tone="waiting" />
        : <span className="lg-text-muted">—</span>),
      value: (r) => Number(r.queried || 0),
    },
    {
      key: 'willChase', label: 'This run', width: 300,
      render: (r) => (r.willChase
        ? <StatusChip label="will be written to" tone="progress" />
        : <span className="lg-fs-md lg-text-muted" title={r.skipReason || ''}>{r.skipReason}</span>),
      value: (r) => (r.willChase ? 'a' : `z${r.skipReason || ''}`),
    },
  ];

  const actions: GridAction[] = [];
  if (onOpenDebtor) actions.push({ label: 'Open', onClick: (r) => onOpenDebtor(r.id) });
  if (canEdit) {
    actions.push({ label: 'Arrangement', onClick: (r) => setAct({ kind: 'arrangement', row: r }) });
    actions.push({
      label: 'Hold',
      onClick: (r) => setAct({ kind: r.held ? 'release' : 'hold', row: r }),
    });
  }
  if (canRun) actions.push({ label: 'Refer', onClick: (r) => setAct({ kind: 'refer', row: r }) });

  return (
    <div>
      {flashRegion}
      <Lead>
        Every debtor the recovery ladder has an opinion about, with the step they are at and, where the ladder is
        going to pass them over, <b>the reason</b>. The step comes off your council’s own ladder and the age of the
        oldest invoice the council is entitled to chase: an invoice the debtor has <b>asked a question about</b> is
        left out of that, and so is anything below the amount this council chases.
      </Lead>
      {d.note && <div className="lg-collections-panels__warn-box">{d.note}</div>}

      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
        <Stat label="Overdue in total" v={fmtMoney(d.totalOverdue)} />
        <Stat label="Will be written to" v={d.chaseable} color={Number(d.chaseable) > 0 ? 'var(--lg-success)' : undefined} />
        <Stat label="Passed over" v={d.skipped} />
        <Stat label="Sending" v={d.settings?.maySend ? 'on' : 'off'}
          color={d.settings?.maySend ? 'var(--lg-success)' : 'var(--lg-warning)'} />
      </div>

      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={onlyChaseable} onChange={(e) => setOnlyChaseable(e.target.checked)} />
          Only the ones that will be written to
        </label>
        {canRun && (
          <button className="lg-btn" onClick={async () => {
            try {
              const r: any = await api.arDunningRun({ preview: true });
              setRunning(r);
            } catch (e: any) { setErr(e?.message || String(e)); }
          }}>Run the ladder…</button>
        )}
      </div>

      <DataGrid gridId="ar:chase" columns={cols} rows={d.debtors} error={err} actions={actions}
        empty={emptyState('Nothing is overdue.',
          'A council with no overdue sundry debt is either very small or very new. If that is a surprise, check the grace period and the floor in Collections Settings: both of them deliberately keep debts off this list.')} />

      {running && <RunLadder preview={running} onClose={() => setRunning(null)}
        onDone={(m) => { setRunning(null); done(m); }} />}
      {act?.kind === 'arrangement' && <AskArrangement row={act.row} onClose={() => setAct(null)} onSaved={done} />}
      {act?.kind === 'hold' && <HoldDebtor row={act.row} onClose={() => setAct(null)} onSaved={done} />}
      {act?.kind === 'release' && <ReleaseDebtor row={act.row} onClose={() => setAct(null)} onSaved={done} />}
      {act?.kind === 'refer' && <ReferDebtor row={act.row} onClose={() => setAct(null)} onSaved={done} />}
    </div>
  );
}

function RunLadder({ preview, onClose, onDone }: {
  preview: any; onClose: () => void; onDone: (m: string) => void;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState(true);
  async function go() {
    setBusy(true); setErr(null);
    try { const r: any = await api.arDunningRun({ email }); onDone(r.note || 'The run is recorded.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  }
  return (
    <Drawer title="Run the recovery ladder" width={640} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={go}>{busy ? 'Running…' : 'Run it'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
        <Stat label="Will be written to" v={preview.count} />
        <Stat label="Total overdue" v={fmtMoney(preview.totalAmount)} />
        <Stat label="Passed over" v={preview.skippedCount} />
      </div>
      {preview.note && <div className="lg-collections-panels__warn-box">{preview.note}</div>}
      <div className="lg-collections-panels__info-box">
        <b>This is the list, not an estimate of it.</b> The preview and the run read the same answer from the same
        place, so the figure here is the figure the register will show afterwards. Every debtor passed over gets a row
        of its own saying why, which is what lets somebody answer "did the run go to Mrs Nguyen" at the counter.
      </div>
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} />
        Email the notices where the debtor is set up for email
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        A debtor set up for post, or with no email address, is recorded as one to print. The run says how many.
      </div>
      {(preview.skipped || []).length > 0 && (
        <Block title={`Passed over (${(preview.skipped || []).length})`}>
          {(preview.skipped || []).slice(0, 40).map((r: any) => (
            <div key={r.id} className="lg-fs-md lg-collections-panels__panel">
              <b>{r.debtorNumber} · {r.name}</b> · {fmtMoney(r.overdue)}
              <div className="lg-mt-1">{r.skipReason}</div>
            </div>
          ))}
        </Block>
      )}
    </Drawer>
  );
}

function AskArrangement({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ frequency: 'fortnightly', firstDueOn: today(), source: 'counter' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.colRequestArrangement(row.id, f); onSaved(`${r.arrangementNumber}: ${r.note}`); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Record an arrangement the debtor has asked for" subtitle={`${row.debtorNumber} · ${row.name}`}
      width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record the request</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-collections-panels__info-box">
        Recording what the debtor has <b>asked for</b> is ordinary counter work. <b>Agreeing it is not</b>: taking
        instalments on a debt is a decision not to collect it now, and somebody holding the arrangement permission
        decides it. From the moment it is recorded the debtor is out of the recovery run, because chasing somebody
        while their own proposal sits on a desk is the council answering it badly.
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-collections-panels__width-180px"><label className="lg-block lg-collections-panels__lbl" htmlFor={form.id('instalmentAmount')}>Instalment<RequiredMark /></label>
          <input {...form.require('instalmentAmount', 'Instalment', f.instalmentAmount)} type="number" min={1} step="0.01"
            className="lg-input" value={f.instalmentAmount || ''}
            onChange={(e) => setF((s: any) => ({ ...s, instalmentAmount: e.target.value }))} /></div>
        <div className="lg-collections-panels__width-190px"><label className="lg-block lg-collections-panels__lbl">How often</label>
          <select className="lg-input" value={f.frequency}
            onChange={(e) => setF((s: any) => ({ ...s, frequency: e.target.value }))}>
            {FREQ.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-collections-panels__width-190px"><label className="lg-block lg-collections-panels__lbl" htmlFor={form.id('firstDueOn')}>First one due<RequiredMark /></label>
          <DateInput {...form.require('firstDueOn', 'First one due', f.firstDueOn)} type="date" className="lg-input"
            value={f.firstDueOn || ''}
            onChange={(e) => setF((s: any) => ({ ...s, firstDueOn: e.target.value }))} /></div>
        <div className="lg-collections-panels__width-200px"><label className="lg-block lg-collections-panels__lbl">How they asked</label>
          <select className="lg-input" value={f.source}
            onChange={(e) => setF((s: any) => ({ ...s, source: e.target.value }))}>
            {HOW.filter(([k]) => k !== 'email').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        The overdue balance now ({fmtMoney(row.overdue)}) is what the arrangement is made over, and it is kept as its
        own figure. A debtor invoiced again next month owes more and has broken nothing.
      </div>
      <label className="lg-block lg-collections-panels__lbl">What they said</label>
      <textarea className="lg-input lg-collections-panels__min-height-80px" value={f.requestedNote || ''}
        placeholder="In their words. It is what the person deciding this is deciding on."
        onChange={(e) => setF((s: any) => ({ ...s, requestedNote: e.target.value }))} />
    </Drawer>
  );
}

function HoldDebtor({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.colHold(row.id, f); onSaved(r.note || 'On hold.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Put this debtor on hold" subtitle={`${row.debtorNumber} · ${row.name}`} width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Put the hold on</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-collections-panels__warn-box">
        A hold stops the <b>letters</b> and nothing else. The debt stays on the ledger, on the statement and in the
        aged report, because a council that could make a debt disappear from a screen by holding it would have a
        figure nobody could reconcile. The review date is required: a hold put on in March and forgotten is a debt
        the council has stopped collecting without deciding to.
      </div>
      <label className="lg-block lg-collections-panels__lbl" htmlFor={form.id('reason')}>Why<RequiredMark /></label>
      <textarea {...form.require('reason', 'Why', f.reason)} className="lg-input lg-collections-panels__min-height-90px" value={f.reason || ''}
        placeholder="A deceased estate, an insolvency, a hardship case the council is working through, a dispute with the solicitors"
        onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
      <label className="lg-block lg-collections-panels__lbl" htmlFor={form.id('reviewOn')}>Review it on<RequiredMark /></label>
      <DateInput {...form.require('reviewOn', 'Review it on', f.reviewOn)} type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-collections-panels__dateinput-wrap-i5"
        value={f.reviewOn || ''}
        onChange={(e) => setF((s: any) => ({ ...s, reviewOn: e.target.value }))} />
    </Drawer>
  );
}

function ReleaseDebtor({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.colRelease(row.id, f); onSaved(r.note || 'Hold lifted.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Take the hold off" subtitle={`${row.debtorNumber} · ${row.name}`} width={580} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Lift it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-collections-panels__info-box">
        On hold since {fmtDate(row.heldAt || row.holdReviewOn)}: {row.holdReason}
      </div>
      <div className="lg-fs-md">
        The debtor goes back on the ladder at the step the debt has reached, which will be <b>further along</b> than
        when the hold went on. That is deliberate: the hold stopped the letters, not the clock.
      </div>
      <label className="lg-block lg-collections-panels__lbl">File note</label>
      <textarea className="lg-input lg-collections-panels__min-height-70px" value={f.note || ''}
        placeholder="What changed. Probate granted, the solicitors have come back, the hardship case is finished."
        onChange={(e) => setF((s: any) => ({ ...s, note: e.target.value }))} />
    </Drawer>
  );
}

function ReferDebtor({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.colRefer(row.id, f); onSaved(r.note || 'Recorded as referred.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Refer the debt for recovery" subtitle={`${row.debtorNumber} · ${row.name}`} width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record the referral</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-collections-panels__warn-box">
        <b>This records a referral; it does not make one.</b> Handing a debt to a mercantile agent, to the council’s
        solicitors or to the Local Court is an act somebody carries out, and this product cannot do any of those and
        does not pretend to. What it does is stop writing: a further notice from the council would cut across whoever
        is now acting. The save refuses unless the debtor has actually reached the end of your council’s ladder.
      </div>
      <div className="lg-fs-md lg-mb-2">
        {fmtMoney(row.overdue)} overdue, oldest {row.oldestDays} days, currently at <b>{row.stageName}</b>.
      </div>
      <label className="lg-block lg-collections-panels__lbl" htmlFor={form.id('referredTo')}>Referred to<RequiredMark /></label>
      <input {...form.require('referredTo', 'Referred to', f.referredTo)} className="lg-input" value={f.referredTo || ''}
        placeholder="The agent, the firm, or the court"
        onChange={(e) => setF((s: any) => ({ ...s, referredTo: e.target.value }))} />
      <label className="lg-block lg-collections-panels__lbl">Their reference</label>
      <input className="lg-input lg-collections-panels__width-260px" value={f.referredRef || ''}
        onChange={(e) => setF((s: any) => ({ ...s, referredRef: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-collections-panels__margin-top-neg-4px">
        So the next officer rings the right person about the right matter. Receipts, credit notes and the statement
        all carry on as they were.
      </div>
    </Drawer>
  );
}

// ===========================================================================
// ARRANGEMENTS
// ===========================================================================
export function Arrangements({ canDecide }: { canDecide: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.colArrangements(status ? { status } : {})
      .then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [status, key]);
  const done = (m: string) => { setOpen(null); setFlash(m); setKey((k) => k + 1); };

  const cols: GridCol[] = [
    { key: 'arrangementNumber', label: 'Reference', width: 110, render: (r) => <b className="lg-text-brand">{r.arrangementNumber}</b> },
    { key: 'debtorNumber', label: 'Account', width: 110 },
    { key: 'name', label: 'Debtor' },
    {
      key: 'instalmentAmount', label: 'Instalment', width: 170,
      render: (r) => `${fmtMoney(r.instalmentAmount)} ${freqLabel(r.frequency).toLowerCase()}`,
      value: (r) => Number(r.instalmentAmount),
    },
    {
      key: 'progress', label: 'Paid off', width: 150,
      render: (r) => `${fmtMoney(r.paidSinceStart)} of ${fmtMoney(r.totalAtStart)}`,
      value: (r) => Number(r.paidSinceStart) / Math.max(1, Number(r.totalAtStart)),
    },
    {
      key: 'nextDueOn', label: 'Next due', width: 120,
      render: (r) => (r.nextDueOn
        ? <span className={`lg-fw-600 ${(String(r.nextDueOn).slice(0, 10) < today()) ? 'lg-collections-panels__span-i1--v1a' : ''}`}>{fmtDate(r.nextDueOn)}</span>
        : <span className="lg-text-muted">—</span>),
      value: (r) => r.nextDueOn || '',
    },
    {
      key: 'status', label: 'Status', width: 140,
      render: (r) => <StatusChip label={r.status}
        tone={r.status === 'active' ? 'good' : r.status === 'proposed' ? 'waiting'
          : r.status === 'completed' ? 'progress' : r.status === 'broken' ? 'bad' : 'neutral'} />,
      value: (r) => r.status,
    },
  ];
  const actions: GridAction[] = [{ label: 'Open', onClick: (r) => setOpen(r.id) }];

  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        Somebody has agreed to pay by instalments. While they keep to it the recovery ladder leaves them alone, and
        the moment an instalment is more than the council’s grace period late it puts them back. <b>Nothing moves an
        arrangement forward except money arriving</b>: a receipt taken at the counter or a card payment in the app
        advances it by whole instalments, so an officer never has to remember to tick anything.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by status" className="lg-input lg-mb-0 lg-collections-panels__width-220px"
          value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Every arrangement</option>
          <option value="proposed">Waiting for a decision</option>
          <option value="active">Being paid</option>
          <option value="broken">Broken</option>
          <option value="completed">Paid off</option>
          <option value="declined">Declined</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>
      <DataGrid gridId="ar:arrangements" columns={cols} rows={rows} error={err} actions={actions}
        empty={emptyState('No arrangements.',
          'An arrangement is recorded from the chase register or from the debtor’s own screen in the app, where the council has turned that on.')} />
      {open && <ArrangementDrawer id={open} canDecide={canDecide} onClose={() => setOpen(null)} onSaved={done} />}
    </div>
  );
}

function ArrangementDrawer({ id, canDecide, onClose, onSaved }: {
  id: string; canDecide: boolean; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [a, setA] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const [f, setF] = useState<any>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.colArrangement(id).then((r) => { setA(r); setErr(null); })
      .catch((e: any) => setErr(e?.message || String(e)));
  }, [id]);
  if (!a) {
    return <Drawer title="Arrangement" width={760} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const months = Number(a.instalmentAmount) > 0
    ? Math.round((Number(a.remaining) / Number(a.instalmentAmount))
      * ({ weekly: 7, fortnightly: 14, monthly: 30, quarterly: 91 } as any)[a.frequency] / 30.44)
    : 0;

  async function run(fn: () => Promise<any>) {
    setBusy(true); setErr(null);
    try { const r: any = await fn(); onSaved(r.note || 'Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  }

  return (
    <Drawer title={`${a.arrangementNumber} · ${a.debtorName}`} width={760} onClose={onClose}
      subtitle={<span className="lg-ml-3 lg-fs-md">{a.debtorNumber} · {a.status}</span>}
      headerActions={<>
        {canDecide && a.status === 'proposed' && <button className="lg-collections-panels__hdr-btn" onClick={() => setAct('approve')}>Approve</button>}
        {canDecide && a.status === 'proposed' && <button className="lg-collections-panels__hdr-btn" onClick={() => setAct('decline')}>Decline</button>}
        {canDecide && a.status === 'active' && <button className="lg-collections-panels__hdr-btn" onClick={() => setAct('break')}>Treat as broken</button>}
        {canDecide && ['proposed', 'active'].includes(a.status) && <button className="lg-collections-panels__hdr-btn" onClick={() => setAct('cancel')}>Cancel it</button>}
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}

      {a.status === 'proposed' && (
        <div className="lg-collections-panels__warn-box">
          <b>Waiting for a decision.</b> The debtor is out of the recovery run while it waits. At {fmtMoney(a.instalmentAmount)}
          {' '}{freqLabel(a.frequency).toLowerCase()} this would take about <b>{months} months</b> to clear
          {' '}{fmtMoney(a.remaining)}.
        </div>
      )}
      {a.behind && (
        <div className="lg-collections-panels__warn-box">
          An instalment was due {fmtDate(a.nextDueOn)} and is <b>{a.daysLate} days late</b>, which is beyond this
          council’s grace period of {a.graceDays} days, so the ladder has already put this debtor back on. Treating
          the arrangement as broken is the record of that decision, and it needs a reason.
        </div>
      )}
      {a.status === 'completed' && (
        <div className="lg-collections-panels__info-box">
          Paid off. Anything invoiced since is ordinary debt on ordinary terms, and the ladder treats it as such.
        </div>
      )}
      {a.status === 'broken' && <div className="lg-collections-panels__warn-box"><b>Broken:</b> {a.brokenReason}</div>}
      {a.status === 'declined' && <div className="lg-collections-panels__warn-box"><b>Declined:</b> {a.declinedReason}</div>}

      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3 lg-mt-3">
        <Stat label="Instalment" v={fmtMoney(a.instalmentAmount)} />
        <Stat label="How often" v={freqLabel(a.frequency)} />
        <Stat label="Arranged over" v={fmtMoney(a.totalAtStart)} />
        <Stat label="Paid since" v={fmtMoney(a.paidSinceStart)} />
        <Stat label="Still to pay" v={fmtMoney(a.remaining)} />
        <Stat label="Next due" v={a.nextDueOn ? fmtDate(a.nextDueOn) : '—'}
          color={a.behind ? 'var(--lg-danger)' : undefined} />
      </div>

      <Field label="Asked for">{fmtDateTime(a.requestedAt)} · {howLabel(a.source).toLowerCase()}</Field>
      {a.requestedNote && <Field label="What they said">{a.requestedNote}</Field>}
      {a.approvedAt && <Field label="Approved">{fmtDate(a.approvedAt)} by {a.approvedByName}</Field>}
      <Field label="Overdue on the ledger now">
        {fmtMoney(a.chaseableNow)}
        <span className="lg-text-muted"> · not the same figure as the arrangement, and it is not meant to be: a debtor
        invoiced again halfway through owes more and has broken nothing</span>
      </Field>
      {a.note && <Field label="Note">{a.note}</Field>}
      {!a.councilWording && a.status === 'active' && (
        <div className="lg-mt-3 lg-collections-panels__info-box">
          Your council has not written the wording it sends when it agrees an arrangement. That letter is the one
          record the debtor keeps of what was agreed, which is why the product does not write it for you. Collections
          Settings is where it goes.
        </div>
      )}

      <Block title="History">
        {(a.events || []).length === 0 && <div className="lg-text-muted lg-fs-md">Nothing yet.</div>}
        {(a.events || []).map((e: any, n: number) => (
          <div key={n} className="lg-flex lg-gap-3 lg-fs-md lg-collections-panels__arrangement-drawer-box">
            <span className="lg-text-muted lg-shrink-0 lg-collections-panels__width-130px">{fmtDateTime(e.at)}</span>
            <span className="lg-flex-1">{e.detail || e.kind}{e.officerName ? <span className="lg-text-muted"> · {e.officerName}</span> : null}</span>
          </div>
        ))}
      </Block>

      {act && (
        <div className="lg-mt-4 lg-collections-panels__panel">
          {act === 'approve' && (
            <>
              <div className="lg-fs-md lg-mb-2">
                Agreeing to {fmtMoney(a.instalmentAmount)} {freqLabel(a.frequency).toLowerCase()} over
                {' '}{fmtMoney(a.remaining)}, which is about <b>{months} months</b>. Your name goes on it.
              </div>
              <label className="lg-block lg-collections-panels__lbl">Note</label>
              <textarea className="lg-input lg-collections-panels__min-height-60px" value={f.note || ''}
                onChange={(e) => setF((s: any) => ({ ...s, note: e.target.value }))} />
              <button className="lg-btn" disabled={busy}
                onClick={() => run(() => api.colDecideArrangement(a.id, { decision: 'approve', note: f.note }))}>
                {busy ? 'Saving…' : 'Approve it'}
              </button>
            </>
          )}
          {act === 'decline' && (
            <>
              <label className="lg-block lg-collections-panels__lbl">Why the council is saying no</label>
              <textarea className="lg-input lg-collections-panels__min-height-70px" value={f.reason || ''}
                placeholder="The debtor is being told no and has to be able to do something about it"
                onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
              <button className="lg-btn" disabled={busy}
                onClick={() => (f.reason
                  ? run(() => api.colDecideArrangement(a.id, { decision: 'decline', reason: f.reason }))
                  : setErr('Write the reason the council is saying no. The debtor is being told no and has to be able to do something about it.'))}>
                {busy ? 'Saving…' : 'Decline it'}
              </button>
            </>
          )}
          {act === 'break' && (
            <>
              <label className="lg-block lg-collections-panels__lbl">Why it is treated as broken</label>
              <textarea className="lg-input lg-collections-panels__min-height-70px" value={f.reason || ''}
                placeholder="Three instalments missed and no contact after two telephone messages"
                onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
              <button className="lg-btn" disabled={busy}
                onClick={() => (f.reason
                  ? run(() => api.colBreakArrangement(a.id, { reason: f.reason }))
                  : setErr('Write why it is treated as broken. It is the record the council relies on when the debtor says they were never told.'))}>
                {busy ? 'Saving…' : 'Treat it as broken'}
              </button>
            </>
          )}
          {act === 'cancel' && (
            <>
              <div className="lg-fs-md lg-text-muted lg-mb-1">
                Cancelled is not the same record as broken: broken means the debtor did not keep to it, cancelled
                means it was withdrawn or replaced. A cancelled arrangement can be followed by another.
              </div>
              <label className="lg-block lg-collections-panels__lbl">Why</label>
              <textarea className="lg-input lg-collections-panels__min-height-60px" value={f.reason || ''}
                onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
              <button className="lg-btn" disabled={busy}
                onClick={() => (f.reason
                  ? run(() => api.colCancelArrangement(a.id, { reason: f.reason }))
                  : setErr('Write why it is being cancelled, so the file says whether the debtor withdrew it or the council replaced it.'))}>
                {busy ? 'Saving…' : 'Cancel it'}
              </button>
            </>
          )}
        </div>
      )}
    </Drawer>
  );
}

// ===========================================================================
// QUERIES ON AN INVOICE
// ===========================================================================
export function InvoiceQueries({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState('open');
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [open, setOpen] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.colQueries({ status })
      .then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [status, key]);
  const done = (m: string) => { setOpen(null); setFlash(m); setKey((k) => k + 1); };

  const cols: GridCol[] = [
    { key: 'queryNumber', label: 'Reference', width: 100, render: (r) => <b className="lg-text-brand">{r.queryNumber}</b> },
    { key: 'invoiceNumber', label: 'Invoice', width: 120 },
    { key: 'name', label: 'Debtor' },
    { key: 'balance', label: 'Still owing', align: 'right', width: 110, render: (r) => fmtMoney(r.balance), value: (r) => Number(r.balance) },
    { key: 'question', label: 'What they asked', render: (r) => <span title={r.question}>{String(r.question).slice(0, 90)}{String(r.question).length > 90 ? '…' : ''}</span>, value: (r) => r.question },
    {
      key: 'daysOpen', label: 'Open for', align: 'right', width: 100,
      render: (r) => (r.status === 'open'
        ? <span className={`lg-fw-600 ${(Number(r.daysOpen) > 14) ? 'lg-collections-panels__span-i2--v1a' : ''}`}>{r.daysOpen} d</span>
        : <span className="lg-text-muted">—</span>),
      value: (r) => Number(r.daysOpen || 0),
    },
    {
      key: 'status', label: 'Status', width: 120,
      render: (r) => <StatusChip label={r.status}
        tone={r.status === 'open' ? 'waiting' : r.status === 'answered' ? 'good' : 'neutral'} />,
      value: (r) => r.status,
    },
  ];
  const actions: GridAction[] = canEdit ? [{ label: 'Open', onClick: (r) => setOpen(r) }] : [];

  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        A debtor who has asked a question has not refused to pay. While a query is open <b>that invoice stops
        ageing</b> and the recovery ladder leaves it out of what it chases, and the debtor’s other invoices carry on
        exactly as they were. Answering a query <b>moves no money</b>: if the council agrees the invoice was wrong,
        the money goes back through a credit note on the ledger.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by status" className="lg-input lg-mb-0 lg-collections-panels__width-200px"
          value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="open">Still open</option>
          <option value="answered">Answered</option>
          <option value="withdrawn">Withdrawn</option>
        </select>
      </div>
      <DataGrid gridId="ar:queries" columns={cols} rows={rows} error={err} actions={actions}
        empty={emptyState('No queries.',
          'A query is recorded from the invoice, or raised by the debtor in the app where the council has that switched on.')} />
      {open && <AnswerQuery q={open} onClose={() => setOpen(null)} onSaved={done} />}
    </div>
  );
}

function AnswerQuery({ q, onClose, onSaved }: { q: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.colAnswerQuery(q.id, f); onSaved(r.note || 'Answered.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={`${q.queryNumber} · ${q.invoiceNumber}`} subtitle={q.name} width={660} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record the answer</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <Field label="Raised">{fmtDateTime(q.raisedAt)} · {howLabel(q.raisedHow).toLowerCase()}{q.raisedByName ? ` · ${q.raisedByName}` : ''}</Field>
      <Field label="Invoice">{q.invoiceNumber} · {fmtMoney(q.balance)} still owing · due {fmtDate(q.dueDate)}</Field>
      <div className="lg-mt-3 lg-collections-panels__panel">
        <div className="lg-fs-sm lg-text-muted lg-mb-1">WHAT THEY ASKED, IN THEIR WORDS</div>
        <div className="lg-fs-md">{q.question}</div>
      </div>
      {q.status === 'open' && Number(q.daysOpen) > 14 && (
        <div className="lg-collections-panels__warn-box">Open for <b>{q.daysOpen} days</b>. The invoice has not been chased in that time.</div>
      )}
      <label className="lg-block lg-collections-panels__lbl" htmlFor={form.id('answer')}>The answer going to the debtor<RequiredMark /></label>
      <textarea {...form.require('answer', 'The answer going to the debtor', f.answer)} className="lg-input lg-collections-panels__min-height-110px"
        value={f.answer || ''}
        onChange={(e) => setF((s: any) => ({ ...s, answer: e.target.value }))} />
      <label className="lg-block lg-collections-panels__lbl" htmlFor={form.id('outcome')}>What came of it<RequiredMark /></label>
      <select {...form.require('outcome', 'What came of it', f.outcome)} className="lg-input" value={f.outcome || ''}
        onChange={(e) => setF((s: any) => ({ ...s, outcome: e.target.value }))}>
        <option value="">Choose one</option>
        {OUTCOMES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <div className="lg-fs-md lg-text-muted lg-collections-panels__margin-top-neg-4px">
        <b>None of these moves any money.</b> A credit note is raised on the ledger, where credit notes have always
        been: a product that let an answer on a correspondence screen alter an invoice would have a ledger that could
        be changed from the wrong place.
      </div>
      <div className="lg-mt-3">
        <button className="lg-btn--ghost" disabled={busy} onClick={async () => {
          setBusy(true);
          try { const r: any = await api.colWithdrawQuery(q.id, {}); onSaved(r.note || 'Withdrawn.'); }
          catch (e: any) { setErr(e?.message || String(e)); }
          finally { setBusy(false); }
        }}>The debtor has taken the question back</button>
        <div className="lg-fs-md lg-text-muted lg-mt-1">
          Withdrawn is kept apart from answered on purpose: the council never gave an answer, and the invoice goes
          back on the ladder.
        </div>
      </div>
    </Drawer>
  );
}

// ===========================================================================
// THE RECOVERY LADDER
// ===========================================================================
export function RecoveryLadder({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [fees, setFees] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [edit, setEdit] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.colStages({ active: 'all' }).then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
    api.fees({ module: 'finance' }).then((r: any) => setFees(Array.isArray(r) ? r : (r?.rows || [])))
      .catch(() => setFees([]));
  }, [key]);

  const cols: GridCol[] = [
    { key: 'fromDays', label: 'From', align: 'right', width: 90, render: (r) => `${r.fromDays} d`, value: (r) => Number(r.fromDays) },
    { key: 'name', label: 'Step' },
    { key: 'allowDays', label: 'Allows', width: 100, render: (r) => (r.allowDays ? `${r.allowDays} d` : <span className="lg-text-muted">—</span>), value: (r) => Number(r.allowDays || 0) },
    { key: 'minAmount', label: 'Only above', align: 'right', width: 110, render: (r) => (r.minAmount ? fmtMoney(r.minAmount) : <span className="lg-text-muted">the floor</span>), value: (r) => Number(r.minAmount || 0) },
    {
      key: 'appliesFee', label: 'Charges', width: 190,
      render: (r) => (r.appliesFee ? `${r.feeName || r.feeCode}` : <span className="lg-text-muted">nothing</span>),
      value: (r) => (r.appliesFee ? 1 : 0),
    },
    {
      key: 'wording', label: 'Wording', width: 160,
      render: (r) => (r.isReferral
        ? <span className="lg-text-muted">sends nothing</span>
        : (String(r.wording || '').trim()
          ? <StatusChip label="written" tone="good" />
          : <StatusChip label="not written yet" tone="warning" />)),
      value: (r) => (String(r.wording || '').trim() ? 1 : 0),
    },
    { key: 'timesUsed', label: 'Used', align: 'right', width: 80 },
    { key: 'isActive', label: 'In use', width: 80, render: (r) => (r.isActive ? 'Yes' : 'No'), value: (r) => (r.isActive ? 1 : 0) },
  ];
  const actions: GridAction[] = canConfig ? [
    { label: 'Edit', onClick: (r) => setEdit(r) },
    {
      label: 'Remove',
      onClick: async (r) => {
        try { const x: any = await api.colRemoveStage(r.id); setKey((k) => k + 1); setFlash(x.note || 'Removed.'); }
        catch (e: any) { setErr(e?.message || String(e)); }
      },
    },
  ] : [];
  const blank = rows.filter((r) => r.isActive && !r.isReferral && !String(r.wording || '').trim()).length;

  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        Your council’s debt recovery policy, as rows. Each step says the day it starts at, how long it is allowed,
        whether it charges an administration fee, and <b>what it says</b>. The last step hands the debt to somebody
        else and sends nothing.
      </Lead>
      <div className="lg-collections-panels__warn-box">
        <b>Nothing on this screen came from this product, and that includes the four steps it shipped with.</b> There
        is no statutory ladder for sundry debt: it is your council’s own terms of trade, adopted by resolution. Seven,
        twenty-one, forty-two and seventy days is the shape most published policies take and it is a starting point,
        not a recommendation. Change it to whatever your council resolved.
      </div>
      {blank > 0 && (
        <div className="lg-collections-panels__warn-box">
          <b>{blank} step{blank === 1 ? '' : 's'} ha{blank === 1 ? 's' : 've'} no wording</b>, so sending cannot be
          switched on. The words in a demand for money are read out at the counter when somebody comes in upset, and
          a form of words this product invented would be your council demanding money in sentences nobody there
          approved.
        </div>
      )}
      <DataGrid gridId="ar:ladder" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canConfig ? 'Add a step' : undefined} onCreate={canConfig ? () => setEdit({}) : undefined}
        empty={emptyState('No steps on the ladder.', 'With no steps nothing is ever chased: every debtor shows as below the floor.')} />
      {edit && <StageForm st={edit} fees={fees} onClose={() => setEdit(null)}
        onSaved={(m) => { setEdit(null); setKey((k) => k + 1); setFlash(m); }} />}
    </div>
  );
}

function StageForm({ st, fees, onClose, onSaved }: {
  st: any; fees: any[]; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [f, setF] = useState<any>({
    id: st.id, code: st.code || '', name: st.name || '',
    fromDays: st.fromDays ?? '', allowDays: st.allowDays ?? '', minAmount: st.minAmount ?? '',
    appliesFee: !!st.appliesFee, feeId: st.feeId || '', addsInterest: !!st.addsInterest,
    isReferral: !!st.isReferral, wording: st.wording || '', isActive: st.isActive !== false,
  });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.colSaveStage(f); onSaved(r.note || 'Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={st.id ? 'Edit the step' : 'Add a step'} width={660} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-block lg-collections-panels__lbl" htmlFor={form.id('name')}>What the step is called<RequiredMark /></label>
      <input {...form.require('name', 'What the step is called', f.name)} className="lg-input" value={f.name}
        placeholder="As your council’s policy names it"
        onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} />
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-collections-panels__width-190px"><label className="lg-block lg-collections-panels__lbl">Starts at (days past due)</label>
          <input type="number" min={0} className="lg-input" value={f.fromDays}
            onChange={(e) => setF((s: any) => ({ ...s, fromDays: e.target.value }))} /></div>
        <div className="lg-collections-panels__width-190px"><label className="lg-block lg-collections-panels__lbl">Allows (days)</label>
          <input type="number" min={1} className="lg-input" value={f.allowDays} placeholder="optional"
            onChange={(e) => setF((s: any) => ({ ...s, allowDays: e.target.value }))} /></div>
        <div className="lg-collections-panels__width-190px"><label className="lg-block lg-collections-panels__lbl">Only above</label>
          <input type="number" min={0} step="0.01" className="lg-input" value={f.minAmount} placeholder="the floor"
            onChange={(e) => setF((s: any) => ({ ...s, minAmount: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        The two together are what makes a policy checkable: a council reading "the first notice goes at 21 days and
        allows 21 days" can hold it against the resolution, and one reading only "21" cannot. <b>Only above</b> is
        for a council that chases a hundred dollars at thirty days and a thousand at fourteen.
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={!!f.isReferral}
          onChange={(e) => setF((s: any) => ({ ...s, isReferral: e.target.checked, appliesFee: false, addsInterest: false }))} />
        This is the end of the ladder: the debt is handed to somebody else
      </label>
      {f.isReferral && (
        <div className="lg-collections-panels__info-box">
          A referral step <b>sends nothing</b>. Handing a debt to an agent, to the council’s solicitors or to the
          Local Court is an act somebody carries out, and the register records it against the debtor with who it
          went to and their reference. It needs no wording for that reason.
        </div>
      )}

      {!f.isReferral && (
        <>
          <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
            <input type="checkbox" checked={!!f.appliesFee}
              onChange={(e) => setF((s: any) => ({ ...s, appliesFee: e.target.checked }))} />
            Charge an administration fee at this step
          </label>
          {f.appliesFee && (
            <>
              <label className="lg-block lg-collections-panels__lbl">Which fee</label>
              <select className="lg-input" value={f.feeId}
                onChange={(e) => setF((s: any) => ({ ...s, feeId: e.target.value }))}>
                <option value="">Choose a fee</option>
                {fees.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.feeCode})</option>)}
              </select>
              <div className="lg-fs-md lg-text-muted lg-collections-panels__margin-top-neg-4px">
                A fee and not a number, because a council’s administration charge sits in its adopted fees and
                charges with a GL account behind it and a figure that changes every July. If the fee has no adopted
                amount for the year, the notice still goes and no charge is raised.
              </div>
            </>
          )}
          <label className="lg-block lg-collections-panels__lbl">What this step says<RequiredMark /></label>
          <textarea className="lg-input lg-collections-panels__min-height-130px" value={f.wording}
            placeholder="Your council’s own words. This is what the debtor reads above their statement of account."
            onChange={(e) => setF((s: any) => ({ ...s, wording: e.target.value }))} />
          <div className="lg-fs-md lg-text-muted lg-collections-panels__margin-top-neg-4px">
            Ships blank on purpose. <b>Clearing it switches sending off</b>, because a notice with nothing in it is
            worse than no notice, and the save says so when it happens.
          </div>
        </>
      )}
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-3">
        <input type="checkbox" checked={f.isActive !== false}
          onChange={(e) => setF((s: any) => ({ ...s, isActive: e.target.checked }))} />
        In use
      </label>
    </Drawer>
  );
}

// ===========================================================================
// COLLECTIONS SETTINGS
// ===========================================================================
export function CollectionsSettings({ canConfig }: { canConfig: boolean }) {
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const form = useDialogForm();
  useEffect(() => { api.colSettings().then(setF).catch((e: any) => setErr(e?.message || String(e))); }, []);
  if (err && !f) return <div className="lg-err" role="alert">The collections settings could not be loaded. {err}</div>;
  if (!f) return <div className="lg-text-muted">Loading…</div>;
  async function save() {
    setErr(null);
    try { const r: any = await api.colSaveSettings(f); setF((s: any) => ({ ...s, ...r })); setFlash(r.note || 'Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  const set = (k: string) => (e: any) => setF((s: any) => ({ ...s, [k]: e.target.value }));
  return (
    <div className="lg-collections-panels__max-width-700px">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        <b>Every figure on this screen is your council’s own.</b> Sundry debt recovery has no statutory periods: the
        terms are your terms of trade and the escalation is your adopted policy. What the law constrains is what may
        be done at the end of the ladder, and that end is a referral recorded here and carried out somewhere else.
      </Lead>

      <Block title="Who gets chased">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-collections-panels__width-220px"><label className="lg-block lg-collections-panels__lbl">Do not chase below</label>
            <input type="number" min={0} step="0.01" className="lg-input" disabled={!canConfig}
              value={f.minChaseAmount ?? ''} onChange={set('minChaseAmount')} /></div>
          <div className="lg-collections-panels__width-220px"><label className="lg-block lg-collections-panels__lbl">Grace after the due date (days)</label>
            <input type="number" min={0} className="lg-input" disabled={!canConfig}
              value={f.graceDays ?? ''} onChange={set('graceDays')} /></div>
          <div className="lg-collections-panels__width-240px"><label className="lg-block lg-collections-panels__lbl">Days between letters to one debtor</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig}
              value={f.minDaysBetweenActions ?? ''} onChange={set('minDaysBetweenActions')} /></div>
        </div>
        <div className="lg-fs-md lg-text-muted lg-mt-2">
          The floor is there because the stamp and the officer’s ten minutes cost more than a dollar twenty, and the
          run reports what it chose not to chase so the figure is visible rather than missing. The gap between
          letters is the one that was wrong before: the old run deduped by calendar day, so a council that ran
          collections on Monday and again on Thursday sent the same person two demands at two different steps in one
          week.
        </div>
      </Block>

      <Block title="Arrangements">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-collections-panels__width-240px"><label className="lg-block lg-collections-panels__lbl">An instalment may be late by (days)</label>
            <input type="number" min={0} className="lg-input" disabled={!canConfig}
              value={f.arrangementGraceDays ?? ''} onChange={set('arrangementGraceDays')} /></div>
          <div className="lg-collections-panels__width-200px"><label className="lg-block lg-collections-panels__lbl">Smallest instalment</label>
            <input type="number" min={1} step="0.01" className="lg-input" disabled={!canConfig}
              value={f.minInstalment ?? ''} onChange={set('minInstalment')} /></div>
          <div className="lg-collections-panels__width-240px"><label className="lg-block lg-collections-panels__lbl">Longest an arrangement may run (months)</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig}
              value={f.maxArrangementMonths ?? ''} onChange={set('maxArrangementMonths')} /></div>
        </div>
        <div className="lg-fs-md lg-text-muted lg-mt-2">
          A debtor who pays on the Monday after a Friday instalment has not broken anything, which is what the grace
          is for. The smallest instalment and the longest run are <b>refusals with the figure in them</b> rather than
          silent rounding: an offer below either can still be accepted, and it is accepted by the council changing
          the figure here where somebody can see the decision was made.
        </div>
      </Block>

      <Block title="Queries">
        <div className="lg-collections-panels__width-260px"><label className="lg-block lg-collections-panels__lbl">Answer a query within (days)</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig}
            value={f.queryAnswerDays ?? ''} onChange={set('queryAnswerDays')} /></div>
        <div className="lg-fs-md lg-text-muted lg-mt-2">
          This does not stop anything happening: it is when the worklist starts asking. An invoice under query is
          already out of what the ladder chases, so a query nobody answers is a debt nobody collects.
        </div>
      </Block>

      <Block title="Sending">
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" disabled={!canConfig} checked={!!f.maySend}
            onChange={(e) => setF((s: any) => ({ ...s, maySend: e.target.checked }))} />
          The recovery ladder may send notices
        </label>
        <div className="lg-collections-panels__warn-box">
          <b>Off until your council has written what each step says.</b> Switching it on is refused while a sending
          step has no wording, and clearing a step’s wording switches it back off. A council with this off still gets
          the register, the ladder, the floor and the worklist; what it does not get is this product writing to its
          debtors in words nobody there approved.
        </div>
      </Block>

      <Block title="What the app shows a debtor">
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" disabled={!canConfig} checked={f.portalInvoices !== false}
            onChange={(e) => setF((s: any) => ({ ...s, portalInvoices: e.target.checked }))} />
          Let a debtor see their own invoices and statement
        </label>
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
          <input type="checkbox" disabled={!canConfig} checked={f.portalQueries !== false}
            onChange={(e) => setF((s: any) => ({ ...s, portalQueries: e.target.checked }))} />
          Let a debtor ask a question about an invoice
        </label>
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
          <input type="checkbox" disabled={!canConfig} checked={!!f.portalArrangements}
            onChange={(e) => setF((s: any) => ({ ...s, portalArrangements: e.target.checked }))} />
          Let a debtor ask to pay by instalments
        </label>
        <div className="lg-fs-md lg-text-muted lg-mt-1">
          Asking a question is on and asking for instalments is off, and the difference is what the council is
          agreeing to: a question costs it an answer, and an arrangement is a decision not to collect now, which
          some councils want taken by a person on the telephone. Both say what to do instead when they are off,
          rather than showing a button that fails.
        </div>
      </Block>

      <div className="lg-mt-4 lg-collections-panels__info-box">
        <b>The wording is not ours to write.</b> What a council says on a statement, and what it says when it agrees
        an arrangement, are statements the council makes to a debtor. Both ship blank: the arrangement letter in
        particular is the one record the debtor keeps of what was agreed.
      </div>
      <label className="lg-block lg-collections-panels__lbl">Wording on a statement of account</label>
      <textarea className="lg-input lg-collections-panels__min-height-80px" disabled={!canConfig} value={f.statementWording || ''}
        onChange={set('statementWording')} />
      <label className="lg-block lg-collections-panels__lbl">Wording when the council agrees an arrangement</label>
      <textarea className="lg-input lg-collections-panels__min-height-80px" disabled={!canConfig} value={f.arrangementWording || ''}
        onChange={set('arrangementWording')} />

      {canConfig && <div className="lg-mt-4">{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save settings</button></div>}
    </div>
  );
}

// ===========================================================================
function Stat({ label, v, color }: { label: string; v: any; color?: string }) {
  return <div><div className="lg-fs-xl lg-fw-800 lg-collections-panels__div-i3" style={cssVars({ '--lg-collections-panels-i3-color': cssPx(color || PURPLE) })}>{v}</div><div className="lg-fs-sm lg-text-muted">{label}</div></div>;
}
function Field({ label, children }: { label: string; children: any }) {
  return (
    <div className="lg-flex lg-gap-3 lg-fs-md lg-collections-panels__field-box">
      <span className="lg-text-muted lg-shrink-0 lg-collections-panels__width-200px">{label}</span>
      <span className="lg-flex-1 lg-collections-panels__span-i4">{children}</span>
    </div>
  );
}
function Block({ title, children }: { title: string; children: any }) {
  return <div className="lg-mt-4">
    <div className="lg-fw-700 lg-text-brand lg-collections-panels__margin-sp-2-0-sp-1">{title}</div>
    {children}
  </div>;
}
