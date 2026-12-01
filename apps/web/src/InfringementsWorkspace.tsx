import { AdjustmentsAndProsecutions } from './Prosecutions';
import { AgencyMessagesPanel } from './AgencyConnections';
import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { PURPLE, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { Drawer } from './Drawer';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { FileDocuments } from './FileDocuments';
import { InfringementStagesPanel, InfringementReportsPanel } from './InfringementStages';
import { KpiTiles, DashCard, DashTwoCol, Worklist, type KpiTile, type WorkItem } from './DashKit';
import './styles/screens/batch4.css';

/* =============================================================================
 * PENALTY NOTICES — the staff side.
 *
 * Four facts about this screen are not cosmetic, and each one is here because a
 * notice is a legal instrument rather than an invoice:
 *
 *   THE AMOUNT IS NEVER TYPED. The officer picks the offence and the date, and
 *   the screen ASKS the server what a notice would be — for the financial year
 *   the offence falls in, not for today. A field an officer could type a penalty
 *   into is a field somebody types last year's figure into.
 *
 *   ISSUING AND SERVING ARE TWO BUTTONS, because for half of these notices they
 *   are two days: a dumping notice is written on Friday, the owner is identified
 *   on Monday and it is posted on Tuesday, and the 28 days run from the posting.
 *   One combined "issue" button is how a council gives somebody four days fewer
 *   than the Act gives them.
 *
 *   WITHDRAW, CAUTION, REFER AND DECIDE A REVIEW ARE A DIFFERENT PERMISSION, and
 *   this screen hides them on `canDecide` rather than on `canEdit`. The server
 *   refuses them anyway (`infringements.decide`); the screen agrees with it so a
 *   kerbside officer is not shown a button that will tell them off.
 *
 *   NOTHING IS TRANSMITTED. The enforcement tab prepares a referral and records
 *   that a person made it. It says so in those words, in the place somebody
 *   would otherwise assume this product had sent something to Revenue NSW.
 * ===========================================================================*/

export const INF_TABS: Array<{ key: string; label: string }> = [
  { key: 'dashboard', label: 'Infringement Dashboard' },
  { key: 'register', label: 'Penalty Notices' },
  { key: 'enforcement', label: 'Overdue & Enforcement' },
  { key: 'offences', label: 'Offences & Penalties' },
  { key: 'stages', label: 'Enforcement Stages' },
  { key: 'prosecutions', label: 'Write-offs & Prosecutions' },
  { key: 'reports', label: 'Infringement Reports' },
  { key: 'settings', label: 'Infringement Settings' },
];
const TITLES: Record<string, string> = {
  dashboard: 'Dashboard', register: 'Penalty Notices', enforcement: 'Overdue & Enforcement',
  offences: 'Offences & Penalties', stages: 'Enforcement Stages', prosecutions: 'Write-offs & Prosecutions', reports: 'Infringement Reports', settings: 'Settings',
};

const CATEGORY: Record<string, string> = {
  parking: 'Parking', animals: 'Companion animals', waste: 'Waste & litter',
  environment: 'Environment', health: 'Food & health', local_law: 'Local approvals', other: 'Other',
};

/* The statuses `statusTone` has no word for. 'served' is the live, payable state
   and is waiting on the person; a court election and a referral have left the
   council's hands, which is neither good news nor bad. */
const TONE: Record<string, any> = {
  served: 'waiting', court_elected: 'progress', referred: 'progress', cautioned: 'neutral',
};
const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', issued: 'Issued', served: 'Served', under_review: 'Under review',
  court_elected: 'Court elected', referred: 'Referred', paid: 'Paid',
  withdrawn: 'Withdrawn', cautioned: 'Caution given',
};
const Status = ({ s }: { s?: string | null }) =>
  <StatusChip status={s} tone={TONE[String(s || '')]} label={STATUS_LABEL[String(s || '')] || undefined} />;

const SERVICE_METHODS: Array<[string, string]> = [
  ['on_vehicle', 'Left on the vehicle'], ['in_person', 'Handed to the person'],
  ['post', 'Posted'], ['email', 'Emailed'],
];
const GROUNDS: Array<[string, string]> = [
  ['mistake_of_identity', 'Mistake of identity'],
  ['offence_not_committed', 'The offence was not committed'],
  ['exceptional_circumstances', 'Exceptional circumstances'],
  ['special_circumstances', 'Special circumstances'],
  ['notice_defective', 'The notice is defective'],
  ['caution_sought', 'A caution is sought instead'],
  ['other', 'Other'],
];
const nowLocal = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function InfringementsWorkspace({ tab = 'dashboard', canEdit = true, canDecide = false, canConfig = false }: {
  tab?: string; canEdit?: boolean; canDecide?: boolean; canConfig?: boolean;
}) {
  const [t, setT] = useState(tab);
  const [regStatus, setRegStatus] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const goRegister = (status: string) => { setRegStatus(status); setT('register'); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Infringements', TITLES[t] || 'Penalty Notices')} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard onRegister={goRegister} onEnforcement={() => setT('enforcement')} onOffences={() => setT('offences')} />}
        {t === 'register' && <Register key={regStatus} canEdit={canEdit} canDecide={canDecide} initialStatus={regStatus} onOpen={setOpen} />}
        {t === 'enforcement' && <Enforcement canEdit={canEdit} canDecide={canDecide} onOpen={setOpen} />}
        {t === 'offences' && <Offences canConfig={canConfig} />}
        {t === 'stages' && <InfringementStagesPanel canDecide={canDecide} canConfig={canConfig} />}
        {t === 'prosecutions' && <AdjustmentsAndProsecutions canEdit={canEdit} canDecide={canDecide} />}
        {t === 'reports' && <InfringementReportsPanel />}
        {t === 'settings' && <Settings canConfig={canConfig} />}
      </div>
      {open && <NoticeDrawer id={open} canEdit={canEdit} canDecide={canDecide} onClose={() => setOpen(null)} />}
    </div>
  );
}

// ===========================================================================
// DASHBOARD
// ===========================================================================
function Dashboard({ onRegister, onEnforcement, onOffences }: { onRegister: (s: string) => void; onEnforcement: () => void; onOffences: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ready, setReady] = useState<{ priced: number; total: number } | null>(null);
  useEffect(() => { api.infSummary().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  /* HOW MANY OFFENCES CAN ACTUALLY ISSUE A NOTICE. The catalogue ships with no
     amounts at all (a stale statutory penalty is worse than an empty one), so
     "19 of 24 offences have this year's penalty set" is the single most useful
     number on this screen in a council's first month and is useless after it. */
  useEffect(() => {
    api.infOffences({ activeOnly: 'true' })
      .then((rows) => setReady({ priced: rows.filter((o: any) => o.penaltyFeeId).length, total: rows.length }))
      .catch(() => setReady(null));
  }, []);
  if (err) return <div className="lg-err" role="alert">The infringement dashboard could not be loaded, so none of its figures are shown. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;

  const tiles: KpiTile[] = [
    { label: 'On issue', value: d.live, onClick: () => onRegister('served'), context: 'issued or served, not yet settled' },
    { label: 'Overdue', value: d.overdue, onClick: () => onRegister(''), severity: Number(d.overdue) > 0 ? 'warn' : undefined },
    { label: 'Outstanding', value: fmtMoney(d.outstanding), onClick: () => onRegister('served') },
    { label: 'Received', value: fmtMoney(d.received), onClick: () => onRegister('paid'), severity: 'good' },
  ];

  const waiting: WorkItem[] = [
    { title: 'Reviews to decide', meta: 'the council has been asked to look again', tag: String(d.underReview || 0), tagKind: Number(d.underReview) > 0 ? 'warn' : 'info', onClick: () => onRegister('under_review') },
    { title: 'Drafts not yet issued', meta: 'written at the kerb, waiting on somebody', tag: String(d.draft || 0), tagKind: 'info', onClick: () => onRegister('draft') },
    { title: 'Overdue, ready to refer', meta: 'prepared here, never transmitted from here', tag: String(d.overdue || 0), tagKind: Number(d.overdue) > 0 ? 'warn' : 'info', onClick: onEnforcement },
    { title: 'Elected to court', meta: 'on their way to a court, not to enforcement', tag: String(d.courtElected || 0), tagKind: 'info', onClick: () => onRegister('court_elected') },
  ];

  const maxCat = Math.max(1, ...(d.byCategory || []).map((c: any) => Number(c.n)));
  return (
    <div>
      <KpiTiles items={tiles} />
      <DashTwoCol
        main={
          <DashCard title="Notices by what they were issued for">
            {(d.byCategory || []).length === 0 && <div className="lg-text-muted lg-fs-md">No penalty notices have been written yet.</div>}
            {(d.byCategory || []).map((c: any) => (
              <div key={c.category} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
                <span className="lg-infringements-workspace__w150 lg-infringements-workspace__span-i1">{CATEGORY[c.category] || c.category}</span>
                <div className="lg-flex-1 lg-infringements-workspace__dashboard-scroll">
                  <div className="lg-infringements-workspace__dashboard-panel lg-infringements-workspace__div-i2" style={cssVars({ '--lg-infringements-workspace-i2-width': cssPx(`${(Number(c.n) / maxCat) * 100}%`) })} />
                </div>
                <span className="lg-text-right lg-fw-700 lg-infringements-workspace__w44">{c.n}</span>
              </div>
            ))}
          </DashCard>
        }
        rail={<>
          <DashCard title="Waiting on the council" pad={false}>
            <Worklist items={waiting} />
          </DashCard>
          {/* THE WITHDRAWAL RATE IS ON THE SCREEN DELIBERATELY. It is the figure
              a council is asked about at estimates and in a GIPA request, and
              the one nobody volunteers. A council that can see it is a council
              that can explain it. */}
          <DashCard title="Withdrawal rate" sub="of every notice issued">
            <div className={`lg-fw-800 lg-infringements-workspace__dashboard-box ${(Number(d.withdrawalRate) > 10) ? 'lg-infringements-workspace__div-i3--v1a' : 'lg-infringements-workspace__div-i3--v1b'}`}>{d.withdrawalRate}%</div>
            <div className="lg-fs-md lg-text-muted lg-mt-1">
              {d.withdrawn} withdrawn. This is the figure a council is asked about and it is here so it is never a surprise.
            </div>
          </DashCard>
          {ready && (
            <DashCard title="Offences ready to issue under">
              <div className={`lg-fw-800 lg-infringements-workspace__dashboard-box ${(ready.priced < ready.total) ? 'lg-infringements-workspace__div-i4--v1a' : 'lg-infringements-workspace__div-i4--v1b'}`}>{ready.priced} of {ready.total}</div>
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                An offence with no penalty recorded for the year of the offence cannot issue a notice, because the notice would be for nothing and could not be enforced.
                {ready.priced < ready.total && <> <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-infringements-workspace__dashboard-button" onClick={onOffences}>Set the penalties</button></>}
              </div>
            </DashCard>
          )}
        </>}
      />
    </div>
  );
}

// ===========================================================================
// THE REGISTER
// ===========================================================================
function Register({ canEdit, canDecide, initialStatus = '', onOpen }: {
  canEdit: boolean; canDecide: boolean; initialStatus?: string; onOpen: (id: string) => void;
}) {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState(initialStatus);
  const [category, setCategory] = useState('');
  const [plate, setPlate] = useState('');
  const [key, setKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const confirm = useConfirm();
  useEffect(() => {
    const t = setTimeout(() => api.infList({ status: status || undefined, category: category || undefined, plate: plate.trim() || undefined })
      .then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }), 180);
    return () => clearTimeout(t);
  }, [status, category, plate, key]);
  const reload = (m?: string) => { setKey((k) => k + 1); if (m) setFlash(m); };

  const cols: GridCol[] = [
    { key: 'noticeNumber', label: 'Notice', width: 110, render: (r) => <b className="lg-text-brand">{r.noticeNumber}</b> },
    { key: 'offence', label: 'Offence', render: (r) => r.offence },
    { key: 'offenceAt', label: 'Offence date', width: 130, render: (r) => fmtDateTime(r.offenceAt), value: (r) => r.offenceAt },
    { key: 'plate', label: 'Plate', width: 90, render: (r) => r.plate || '—' },
    { key: 'recipientName', label: 'Against', render: (r) => r.recipientName || (r.plate ? 'The vehicle' : '—') },
    { key: 'amount', label: 'Penalty', align: 'right', width: 90, render: (r) => fmtMoney(r.amount), value: (r) => Number(r.amount) },
    { key: 'outstanding', label: 'Outstanding', align: 'right', width: 100, render: (r) => fmtMoney(r.outstanding), value: (r) => Number(r.outstanding) },
    { key: 'dueDate', label: 'Due', width: 100, render: (r) => (r.dueDate ? fmtDate(r.dueDate) : '—'), value: (r) => r.dueDate || '' },
    { key: 'status', label: 'Status', width: 120, render: (r) => <Status s={r.status} />, value: (r) => r.status },
  ];

  const actions: GridAction[] = [
    { label: 'Open', onClick: (r) => onOpen(r.id) },
    {
      label: 'Withdraw',
      onClick: async (r) => {
        const reason = await confirm.ask({
          title: `Withdraw ${r.noticeNumber}?`,
          consequence: `${fmtMoney(r.outstanding)} stops being payable and the notice stays in the register as withdrawn. It is not deleted: the register has to show that the council issued it and then withdrew it, and the pattern of withdrawals is the first thing an auditor asks about.`,
          confirmLabel: 'Withdraw it', danger: true,
          reason: { label: 'Why is it being withdrawn?', requiredMessage: 'A reason is required. A withdrawal nobody can explain is the one an auditor stops on.' },
        });
        if (reason === null) return;
        try { await api.infWithdraw(r.id, { reason }); reload(`${r.noticeNumber} withdrawn.`); } catch (e: any) { setErr(e?.message || String(e)); }
      },
      hide: (r) => !canDecide || ['draft', 'withdrawn', 'cautioned', 'paid'].includes(r.status),
    },
  ];

  return (
    <div>
      {flashRegion}
      {confirm.node}
      <Lead>
        A penalty notice carries <b>the amount that applied on the day of the offence</b>, and the time to pay runs from
        the day it was <b>served</b> rather than the day it was written. Both are worked out here rather than typed, which
        is what makes a notice enforceable. Withdrawing one, deciding a review and referring one for enforcement are a
        different permission from writing one: an officer at the kerb issues and does not decide.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by status" className="lg-input lg-mb-0 lg-infringements-workspace__w170" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {Object.entries(STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Filter by what it was issued for" className="lg-input lg-mb-0 lg-infringements-workspace__w190" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Everything</option>
          {Object.entries(CATEGORY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {/* A plate is typed however it was written on the notice; the server
            normalises both sides, so "abc 12 d" finds ABC12D. */}
        <input aria-label="Find the notices against one registration number" placeholder="Registration number"
          className="lg-input lg-mb-0 lg-infringements-workspace__w170" value={plate} onChange={(e) => setPlate(e.target.value)} />
      </div>
      <DataGrid gridId="inf:register" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canEdit ? 'New notice' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined}
        onRowClick={(r) => onOpen(r.id)}
        empty={emptyState('No penalty notices yet.',
          'A notice is written against an offence in the catalogue, at a date and time, and its penalty is the one that applied in that financial year. It stays a draft until somebody issues it.')} />
      {creating && <NewNotice onClose={() => setCreating(false)} onSaved={(n) => { setCreating(false); reload(`${n} recorded as a draft.`); }} />}
    </div>
  );
}

// ===========================================================================
// WRITING ONE
// ===========================================================================
function NewNotice({ onClose, onSaved }: { onClose: () => void; onSaved: (noticeNumber: string) => void }) {
  const [offences, setOffences] = useState<any[]>([]);
  const [f, setF] = useState<any>({ offenceAt: nowLocal(), plateState: 'NSW', isCompany: false });
  const [quote, setQuote] = useState<any>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => { api.infOffences({ activeOnly: 'true' }).then(setOffences).catch((e: any) => setErr(e?.message || String(e))); }, []);
  const offence = offences.find((o) => o.id === f.offenceId);

  /* THE PENALTY IS ASKED FOR, NEVER TYPED, and it is asked again whenever the
     offence, the date or "this is a company" changes — because all three change
     the answer. The officer sees the figure and the financial year it came from
     BEFORE they commit, which is the whole point: a notice carrying the wrong
     year's penalty is unenforceable and is only ever found out in court. */
  useEffect(() => {
    if (!f.offenceId || !f.offenceAt) { setQuote(null); setQuoteErr(null); return; }
    let live = true;
    api.infQuote(f.offenceId, new Date(f.offenceAt).toISOString(), !!f.isCompany)
      .then((q) => { if (live) { setQuote(q); setQuoteErr(null); } })
      .catch((e: any) => { if (live) { setQuote(null); setQuoteErr(e?.message || String(e)); } });
    return () => { live = false; };
  }, [f.offenceId, f.offenceAt, f.isCompany]);

  async function save() {
    setErr(null);
    try {
      const r = await api.infCreate({ ...f, offenceAt: new Date(f.offenceAt).toISOString() });
      onSaved(r.noticeNumber);
    } catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title="New penalty notice" subtitle="Recorded as a draft" width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record as a draft</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label" htmlFor={form.id('offenceId')}>Offence<RequiredMark /></label>
      <select {...form.require('offenceId', 'Offence', f.offenceId)} className="lg-input" value={f.offenceId || ''}
        onChange={(e) => setF((s: any) => ({ ...s, offenceId: e.target.value }))}>
        <option value="">Choose the offence…</option>
        {Object.entries(CATEGORY).map(([cat, label]) => {
          const group = offences.filter((o) => o.category === cat);
          if (!group.length) return null;
          return <optgroup key={cat} label={label}>{group.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.shortTitle}</option>)}</optgroup>;
        })}
      </select>
      {offence && (
        <div className="lg-fs-md lg-text-muted lg-mb-2 lg-infringements-workspace__new-notice-box">
          {offence.legislation}{offence.clause ? ` ${offence.clause}` : ''}
          {offence.guidance ? <> · {offence.guidance}</> : null}
        </div>
      )}

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-infringements-workspace__w230">
          <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label" htmlFor={form.id('offenceAt')}>Date and time of the offence<RequiredMark /></label>
          <input {...form.require('offenceAt', 'Date and time of the offence', f.offenceAt)} type="datetime-local" className="lg-input"
            value={f.offenceAt || ''} onChange={(e) => setF((s: any) => ({ ...s, offenceAt: e.target.value }))} />
        </div>
        <div className="lg-flex-1 lg-infringements-workspace__div-i5">
          <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Where</label>
          <input className="lg-input" placeholder="47 Kentucky St, outside the school" value={f.locationText || ''}
            onChange={(e) => setF((s: any) => ({ ...s, locationText: e.target.value }))} />
        </div>
      </div>

      {/* WHAT THE NOTICE WILL BE FOR, before anybody commits to it. */}
      {quote && (
        <div className="lg-infringements-workspace__new-notice-card">
          <div className="lg-fs-2xl lg-fw-800 lg-text-brand">{fmtMoney(quote.amount)}</div>
          <div className="lg-fs-md lg-text-muted">
            The penalty for {quote.financialYear}, which is the financial year the offence falls in — not this year's figure
            {quote.isCompany ? ', at the corporation rate' : ''}.
          </div>
        </div>
      )}
      {quoteErr && <div className="lg-err" role="alert">{quoteErr}</div>}

      <div className="lg-fw-700 lg-text-brand lg-infringements-workspace__new-notice-box-2">The vehicle, if there is one</div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-infringements-workspace__w150"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Registration</label>
          <input className="lg-input" value={f.plate || ''} onChange={(e) => setF((s: any) => ({ ...s, plate: e.target.value }))} /></div>
        <div className="lg-infringements-workspace__w90"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">State</label>
          <input className="lg-input" value={f.plateState || ''} onChange={(e) => setF((s: any) => ({ ...s, plateState: e.target.value }))} /></div>
        <div className="lg-infringements-workspace__w130"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Make</label>
          <input className="lg-input" value={f.vehicleMake || ''} onChange={(e) => setF((s: any) => ({ ...s, vehicleMake: e.target.value }))} /></div>
        <div className="lg-infringements-workspace__w130"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Model</label>
          <input className="lg-input" value={f.vehicleModel || ''} onChange={(e) => setF((s: any) => ({ ...s, vehicleModel: e.target.value }))} /></div>
      </div>

      <div className="lg-fw-700 lg-text-brand lg-infringements-workspace__new-notice-box-2">Who it is against</div>
      <Lead tone="plain">
        A notice left on a vehicle can be issued with nobody named — that is service under the Act. Any other way of
        serving it has to be on a person or a company, and the module refuses to issue one otherwise.
      </Lead>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-flex-1 lg-infringements-workspace__div-i5"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Name</label>
          <input className="lg-input" value={f.recipientName || ''} onChange={(e) => setF((s: any) => ({ ...s, recipientName: e.target.value }))} /></div>
        <div className="lg-flex-1 lg-infringements-workspace__div-i5"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Address</label>
          <input className="lg-input" value={f.recipientAddress || ''} onChange={(e) => setF((s: any) => ({ ...s, recipientAddress: e.target.value }))} /></div>
      </div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-infringements-workspace__new-notice-label-2">
        <input type="checkbox" checked={!!f.isCompany} onChange={(e) => setF((s: any) => ({ ...s, isCompany: e.target.checked }))} />
        It is against a corporation, which usually carries a higher penalty
      </label>
      <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">What the officer saw</label>
      <textarea className="lg-input lg-infringements-workspace__new-notice-textarea" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Drawer>
  );
}

// ===========================================================================
// ONE NOTICE
// ===========================================================================
function NoticeDrawer({ id, canEdit, canDecide, onClose }: { id: string; canEdit: boolean; canDecide: boolean; onClose: () => void }) {
  const [n, setN] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const load = () => api.infGet(id).then((r) => { setN(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  const done = (m: string) => { setAct(null); setFlash(m); load(); };

  if (!n) {
    return <Drawer title="Penalty notice" width={760} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">That penalty notice could not be loaded. {err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const openReview = (n.reviews || []).find((r: any) => !r.decidedAt);
  const openNom = (n.nominations || []).find((x: any) => !x.outcome);
  const live = !['withdrawn', 'cautioned', 'paid'].includes(n.status);

  return (
    <Drawer title={n.noticeNumber} subtitle={<span className="lg-ml-3"><Status s={n.status} /></span>} width={760} onClose={onClose}
      headerActions={<>
        {canEdit && n.status === 'draft' && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-infringements-workspace__notice-drawer-button" onClick={() => setAct('issue')}>Issue</button>}
        {canEdit && n.status === 'issued' && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-infringements-workspace__notice-drawer-button" onClick={() => setAct('serve')}>Record service</button>}
        {canEdit && live && n.servedAt && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-infringements-workspace__notice-drawer-button" onClick={() => setAct('review')}>Review requested</button>}
        {canEdit && live && n.plate && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-infringements-workspace__notice-drawer-button" onClick={() => setAct('nominate')}>Nominate driver</button>}
        {canDecide && live && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-infringements-workspace__notice-drawer-button" onClick={() => setAct('withdraw')}>Withdraw</button>}
        {canDecide && live && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-infringements-workspace__notice-drawer-button" onClick={() => setAct('caution')}>Caution instead</button>}
        {canDecide && live && n.servedAt && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-infringements-workspace__notice-drawer-button" onClick={() => setAct('court')}>Court elected</button>}
        {canDecide && live && n.dueDate && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-infringements-workspace__notice-drawer-button" onClick={() => setAct('refer')}>Refer</button>}
      </>}>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
        <Stat label="Penalty" v={fmtMoney(n.amount)} />
        <Stat label="Paid" v={fmtMoney(n.amountPaid)} color="var(--lg-success)" />
        <Stat label="Outstanding" v={fmtMoney(n.outstanding)} color={Number(n.outstanding) > 0 ? 'var(--lg-warning)' : 'var(--lg-success)'} />
        <Stat label="Payable by" v={n.dueDate ? fmtDate(n.dueDate) : 'Not served yet'} />
      </div>

      <Field label="Offence">{n.offenceCode} · {n.offence}</Field>
      <Field label="Issued under">{n.legislation}{n.clause ? ` ${n.clause}` : ''}</Field>
      <Field label="When">{fmtDateTime(n.offenceAt)}</Field>
      <Field label="Where">{n.locationText || n.propertyAddress || '—'}</Field>
      {n.plate && <Field label="Vehicle">{n.plate}{n.plateState ? ` (${n.plateState})` : ''}{n.vehicleMake ? ` · ${n.vehicleMake}` : ''}{n.vehicleModel ? ` ${n.vehicleModel}` : ''}</Field>}
      <Field label="Against">{n.recipientName || (n.plate ? 'The vehicle, with nobody named' : '—')}{n.isCompany ? ' (a corporation)' : ''}</Field>
      {n.recipientAddress && <Field label="Address">{n.recipientAddress}</Field>}
      <Field label="Written by">{n.officerName || '—'}</Field>
      {n.servedAt && <Field label="Served">{fmtDateTime(n.servedAt)} · {(SERVICE_METHODS.find((m) => m[0] === n.serviceMethod) || [, n.serviceMethod])[1]}</Field>}
      {n.chargeNumber && <Field label="Charge">{n.chargeNumber} — a penalty is receipted through the same ledger as every other charge, so part payment and a receipt number come free</Field>}
      {n.demeritPoints > 0 && (
        <Field label="Demerit points">
          {n.demeritPoints} are recorded against this offence. <b>This product applies none of them</b>: demerits follow the
          licence and are Transport for NSW's, and the number is here because an officer is asked.
        </Field>
      )}
      {n.withdrawalReason && <Field label="Withdrawn because">{n.withdrawalReason}</Field>}
      {n.referredAt && (
        <Field label="Referred">
          {fmtDate(n.referredAt)}{n.referralReference ? ` · ${n.referralReference}` : ''}. The notice's history says whether it was sent
          electronically (when the fines referral connection is on) or recorded by an officer, and nothing else.
        </Field>
      )}
      {n.notes && <Field label="What the officer saw">{n.notes}</Field>}

      {(n.reviews || []).length > 0 && (
        <Block title="Reviews">
          {n.reviews.map((r: any) => (
            <div key={r.id} className="lg-flex lg-items-center lg-gap-3 lg-infringements-workspace__notice-drawer-box">
              <div className="lg-flex-1 lg-infringements-workspace__div-i8">
                <div className="lg-fs-md"><b>{(GROUNDS.find((g) => g[0] === r.ground) || [, r.ground])[1]}</b> · asked {fmtDate(r.requestedAt)}{r.requestedBy ? ` by ${r.requestedBy}` : ''}</div>
                {r.submission && <div className="lg-fs-md lg-text-muted">{r.submission}</div>}
                {r.decidedAt && <div className="lg-fs-md lg-text-muted">Decided {fmtDate(r.decidedAt)}: <b>{r.decision}</b> — {r.reasons}</div>}
              </div>
              {!r.decidedAt && canDecide && <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-infringements-workspace__dashboard-button" onClick={() => setAct(`decide:${r.id}`)}>Decide it</button>}
              {!r.decidedAt && !canDecide && <span className="lg-fs-sm lg-text-muted">waiting on somebody who may decide it</span>}
            </div>
          ))}
        </Block>
      )}

      {(n.nominations || []).length > 0 && (
        <Block title="Driver nominations">
          {n.nominations.map((x: any) => (
            <div key={x.id} className="lg-flex lg-items-center lg-gap-3 lg-infringements-workspace__notice-drawer-box">
              <div className="lg-flex-1 lg-infringements-workspace__div-i8">
                <div className="lg-fs-md"><b>{x.nominatedName}</b>{x.nominatedAddress ? ` · ${x.nominatedAddress}` : ''}</div>
                <div className="lg-fs-md lg-text-muted">
                  Received {fmtDate(x.receivedAt)}{x.licenceNumber ? ` · licence ${x.licenceNumber}` : ''}
                  {x.declarationSighted ? ' · statutory declaration sighted' : ' · no declaration sighted'}
                  {x.outcome ? ` · ${x.outcome}${x.outcomeReason ? `: ${x.outcomeReason}` : ''}` : ''}
                </div>
              </div>
              {!x.outcome && canDecide && <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-infringements-workspace__dashboard-button" onClick={() => setAct(`nom:${x.id}`)}>Decide it</button>}
            </div>
          ))}
        </Block>
      )}

      {/* THE DOCUMENTS, AND WHY THEY ARE THE GENERIC FILE VIEW RATHER THAN AN
          UPLOADER OF THIS MODULE'S OWN. Three different records land here — the
          officer's photographs, the statutory declaration nominating a driver,
          and whatever a person posted in with a review — and each has a
          retention a records manager decides. The file view is what shows that
          decision beside the document, so a notice's photographs are not
          documents nothing in the council has sentenced. `canEdit` is
          deliberately not passed: the server answers whether this officer may
          file against this record, and a screen that guesses hands somebody an
          upload button that refuses them. */}
      <div className="lg-mt-4">
        <AgencyMessagesPanel subjectType="infringement" subjectId={n.id} title="Sent to the enforcement agency" />
        <FileDocuments register="infringement" recordId={n.id} title="Documents on this notice" />
      </div>

      <Block title="History">
        {(n.events || []).map((e: any, i: number) => (
          <div key={i} className="lg-items-start lg-flex lg-items-center lg-gap-3 lg-infringements-workspace__notice-drawer-box">
            <span className="lg-text-muted lg-fs-md lg-infringements-workspace__w140">{fmtDateTime(e.happenedAt)}</span>
            <span className="lg-fs-md lg-fw-700 lg-infringements-workspace__w110">{String(e.kind).replace(/_/g, ' ')}</span>
            <span className="lg-flex-1 lg-fs-md lg-infringements-workspace__span-i1">{e.detail}{e.officerName ? <span className="lg-text-muted"> — {e.officerName}</span> : null}</span>
          </div>
        ))}
      </Block>

      {act && <ActionForm notice={n} act={act} openReview={openReview} openNom={openNom}
        onClose={() => setAct(null)} onDone={done} onError={setErr} />}
    </Drawer>
  );
}

/* Every act on a notice, in one small form, because they share a shape: a few
   fields, a reason that is often required, and a refusal from the server that
   has to be shown where the officer is looking rather than in a browser box. */
function ActionForm({ notice, act, openReview, openNom, onClose, onDone, onError }: {
  notice: any; act: string; openReview: any; openNom: any;
  onClose: () => void; onDone: (m: string) => void; onError: (m: string) => void;
}) {
  const [f, setF] = useState<any>({ serviceMethod: 'post', servedAt: nowLocal(), ground: 'exceptional_circumstances', decision: 'confirmed', outcome: 'accepted' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const kind = act.split(':')[0];
  const arg = act.split(':')[1];

  const TITLES2: Record<string, string> = {
    issue: 'Issue the notice', serve: 'Record how it was served', withdraw: 'Withdraw the notice',
    caution: 'Give a caution instead', court: 'Record a court election', refer: 'Refer it for enforcement',
    review: 'Record a review request', decide: 'Decide the review', nominate: 'Nominate the driver',
    nom: 'Decide the nomination',
  };

  async function run() {
    setErr(null);
    const at = f.servedAt ? new Date(f.servedAt).toISOString() : undefined;
    try {
      if (kind === 'issue') {
        const r = await api.infIssue(notice.id, f.serveNow ? { serviceMethod: f.serviceMethod, servedAt: at } : {});
        onDone(r?.dueDate ? `Issued and served. Payable by ${fmtDate(r.dueDate)}.` : 'Issued. Record the service when it is posted or handed over, because the days run from then.');
      } else if (kind === 'serve') {
        const r = await api.infServe(notice.id, { serviceMethod: f.serviceMethod, servedAt: at });
        onDone(`Service recorded. Payable by ${fmtDate(r.dueDate)}.`);
      } else if (kind === 'withdraw') {
        await api.infWithdraw(notice.id, { reason: f.reason }); onDone('Withdrawn, with the reason on the record.');
      } else if (kind === 'caution') {
        await api.infCaution(notice.id, { reason: f.reason }); onDone('A caution was given instead and the charge was cancelled.');
      } else if (kind === 'court') {
        await api.infCourtElection(notice.id, { detail: f.detail }); onDone('Court election recorded. It will not be referred for enforcement.');
      } else if (kind === 'refer') {
        const r = await api.infRefer(notice.id, { reference: f.reference });
        onDone(`Recorded as referred to ${r?.agency || 'the enforcement agency'}. Nothing was transmitted.`);
      } else if (kind === 'review') {
        await api.infRequestReview(notice.id, { ground: f.ground, submission: f.submission, requestedBy: f.requestedBy });
        onDone('Review recorded. Nothing is referred and no reminder goes out while it is open.');
      } else if (kind === 'decide') {
        await api.infDecideReview(arg || openReview?.id, { decision: f.decision, reasons: f.reasons });
        onDone('Review decided, with the reasons on the record.');
      } else if (kind === 'nominate') {
        await api.infNominate(notice.id, { nominatedName: f.nominatedName, nominatedAddress: f.nominatedAddress, licenceNumber: f.licenceNumber, declarationSighted: !!f.declarationSighted });
        onDone('Nomination recorded.');
      } else if (kind === 'nom') {
        const r = await api.infDecideNomination(arg || openNom?.id, { outcome: f.outcome, reason: f.reason });
        onDone(r?.replacementNumber ? `Accepted. ${r.replacementNumber} was issued to the person named and this notice was withdrawn.` : 'Nomination rejected, with the reason on the record.');
      }
    } catch (e: any) { setErr(e?.message || String(e)); onError(''); }
  }

  const methodPicker = (
    <div className="lg-flex lg-gap-3 lg-wrap">
      <div className="lg-infringements-workspace__w210"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">How it was served</label>
        <select className="lg-input" value={f.serviceMethod} onChange={(e) => setF((s: any) => ({ ...s, serviceMethod: e.target.value }))}>
          {SERVICE_METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select></div>
      <div className="lg-infringements-workspace__w230"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">When</label>
        <input type="datetime-local" className="lg-input" value={f.servedAt || ''} onChange={(e) => setF((s: any) => ({ ...s, servedAt: e.target.value }))} /></div>
    </div>
  );

  return (
    <Drawer title={TITLES2[kind] || 'Act on the notice'} subtitle={notice.noticeNumber} width={560} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(run)} className="lg-btn">{kind === 'refer' ? 'Record the referral' : 'Save'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}

      {kind === 'issue' && <>
        <Lead tone="plain">
          Issuing raises the penalty as a charge so it can be receipted. <b>Serving is a separate act</b> unless the notice
          was left on the vehicle or handed over there and then: the time to pay runs from service, so a notice that will
          be printed and posted tomorrow is issued now and served tomorrow.
        </Lead>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-infringements-workspace__action-form-label">
          <input type="checkbox" checked={!!f.serveNow} onChange={(e) => setF((s: any) => ({ ...s, serveNow: e.target.checked }))} />
          It was served at the same time
        </label>
        {f.serveNow && methodPicker}
      </>}

      {kind === 'serve' && <>
        <Lead tone="plain">The 28 days start on the day recorded here, not on the day the notice was written.</Lead>
        {methodPicker}
      </>}

      {(kind === 'withdraw' || kind === 'caution') && <>
        <Lead tone="plain">
          {kind === 'withdraw'
            ? 'The notice stays in the register as withdrawn and the charge is cancelled with it. A notice that has been paid cannot be withdrawn until the money has gone back.'
            : 'A caution ends the matter without a penalty. The charge is cancelled, and the council has to be able to explain why one person was cautioned and another was not.'}
        </Lead>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label" htmlFor={form.id('reason')}>Why<RequiredMark /></label>
        <textarea {...form.require('reason', 'Why', f.reason)} className="lg-input lg-infringements-workspace__action-form-textarea" value={f.reason || ''}
          onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
      </>}

      {kind === 'court' && <>
        <Lead tone="plain">
          Once a person elects to have the matter dealt with by a court, the notice is never referred for enforcement
          instead. Recording it here is what stops that happening.
        </Lead>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">What was received</label>
        <textarea className="lg-input lg-infringements-workspace__new-notice-textarea" value={f.detail || ''} onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      </>}

      {kind === 'refer' && <>
        <Lead tone="plain">
          <b>iConciergeCRM transmits nothing.</b> This records that a person referred the notice, and the reference the agency gave
          back, so the council's own file says where it went. The sending itself is done in the agency's own system.
        </Lead>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">The agency's reference, if you have it yet</label>
        <input className="lg-input" value={f.reference || ''} onChange={(e) => setF((s: any) => ({ ...s, reference: e.target.value }))} />
      </>}

      {kind === 'review' && <>
        <Lead tone="plain">
          A review stops the clock: while it is open the notice is not referred and no reminder goes out. The ground is
          one of the grounds the Fines Act names, so a council can count its own decisions by them.
        </Lead>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Ground</label>
        <select className="lg-input" value={f.ground} onChange={(e) => setF((s: any) => ({ ...s, ground: e.target.value }))}>
          {GROUNDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Who asked</label>
        <input className="lg-input" value={f.requestedBy || ''} onChange={(e) => setF((s: any) => ({ ...s, requestedBy: e.target.value }))} placeholder={notice.recipientName || ''} />
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">What they said</label>
        <textarea className="lg-input lg-infringements-workspace__action-form-textarea" value={f.submission || ''} onChange={(e) => setF((s: any) => ({ ...s, submission: e.target.value }))} />
      </>}

      {kind === 'decide' && <>
        <Lead tone="plain">
          The reasons are sent to the person who asked, so a review decided without them is not a review. Extending the
          time to pay restarts the clock from today, because the person has been waiting on this answer.
        </Lead>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Decision</label>
        <select className="lg-input" value={f.decision} onChange={(e) => setF((s: any) => ({ ...s, decision: e.target.value }))}>
          <option value="confirmed">Confirm the notice</option>
          <option value="withdrawn">Withdraw it</option>
          <option value="caution">Give a caution instead</option>
          <option value="extended">Extend the time to pay</option>
        </select>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label" htmlFor={form.id('reasons')}>Reasons<RequiredMark /></label>
        <textarea {...form.require('reasons', 'Reasons', f.reasons)} className="lg-input lg-infringements-workspace__action-form-textarea-2" value={f.reasons || ''}
          onChange={(e) => setF((s: any) => ({ ...s, reasons: e.target.value }))} />
      </>}

      {kind === 'nominate' && <>
        <Lead tone="plain">
          Accepting a nomination withdraws this notice and issues a fresh one to the person named, carrying the same
          offence and the same date — so it carries the penalty that applied on the day.
        </Lead>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label" htmlFor={form.id('nominatedName')}>Who was driving<RequiredMark /></label>
        <input {...form.require('nominatedName', 'Who was driving', f.nominatedName)} className="lg-input" value={f.nominatedName || ''}
          onChange={(e) => setF((s: any) => ({ ...s, nominatedName: e.target.value }))} />
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Their address</label>
        <input className="lg-input" value={f.nominatedAddress || ''} onChange={(e) => setF((s: any) => ({ ...s, nominatedAddress: e.target.value }))} />
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Licence number</label>
        <input className="lg-input" value={f.licenceNumber || ''} onChange={(e) => setF((s: any) => ({ ...s, licenceNumber: e.target.value }))} />
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-infringements-workspace__action-form-label-2">
          <input type="checkbox" checked={!!f.declarationSighted} onChange={(e) => setF((s: any) => ({ ...s, declarationSighted: e.target.checked }))} />
          A statutory declaration was sighted
        </label>
      </>}

      {kind === 'nom' && <>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Outcome</label>
        <select className="lg-input" value={f.outcome} onChange={(e) => setF((s: any) => ({ ...s, outcome: e.target.value }))}>
          <option value="accepted">Accept it — withdraw this notice and issue one to the driver</option>
          <option value="rejected">Reject it</option>
        </select>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">{f.outcome === 'rejected' ? 'Why it is rejected (the person is entitled to the reason)' : 'Any note'}</label>
        <textarea className="lg-input lg-infringements-workspace__action-form-textarea" value={f.reason || ''} onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
      </>}
    </Drawer>
  );
}

// ===========================================================================
// OVERDUE AND ENFORCEMENT
// ===========================================================================
function Enforcement({ canEdit, canDecide, onOpen }: { canEdit: boolean; canDecide: boolean; onOpen: (id: string) => void }) {
  const [overdue, setOverdue] = useState<any[]>([]);
  const [reminders, setReminders] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  /* NOT ASKED FOR AT ALL WHERE IT WOULD BE REFUSED, and then the `catch` for
     the case the screen is wrong about. Firing a request you already know will
     answer 403 is not harmless here: every refusal is an audited event, so a
     screen that does it on open fills the log with refusals of its own making
     and buries the one that matters. The server remains the authority — the
     route is `@RequirePermission('infringements.decide')` either way. */
  const [denied, setDenied] = useState(!canDecide);
  const [key, setKey] = useState(0);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    if (!canDecide) { setOverdue([]); setDenied(true); }
    else {
      api.infEnforcementDue().then((r) => { setOverdue(r); setDenied(false); })
        /* And if the screen is wrong about it, the refusal is not drawn in red:
           it is the separation working, and the sentence says which half of it
           this officer is on. */
        .catch((e: any) => { setOverdue([]); if (/403|permission/i.test(String(e?.message))) setDenied(true); else setErr(e?.message || String(e)); });
    }
    /* THE REMINDER LIST IS FETCHED EITHER WAY. Sending somebody a reminder
       before their notice is due is not a decision about enforcement, it is the
       opposite of one, and it is the half of this screen an issuing officer is
       meant to work. An early `return` above put it behind the permission it has
       nothing to do with. */
    api.infRemindersDue().then(setReminders).catch(() => setReminders([]));
  }, [key, canDecide]);

  const chosen = reminders.filter((r) => picked[r.id]).map((r) => r.id);
  async function markSent() {
    try { const r = await api.infMarkReminded(chosen); setPicked({}); setKey((k) => k + 1); setFlash(`${r.sent} notice(s) marked as reminded.`); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  const overdueCols: GridCol[] = [
    { key: 'noticeNumber', label: 'Notice', width: 110, render: (r) => <b className="lg-text-brand">{r.noticeNumber}</b> },
    { key: 'offence', label: 'Offence' },
    { key: 'recipientName', label: 'Against', render: (r) => r.recipientName || (r.plate ? `The vehicle ${r.plate}` : '—') },
    { key: 'dueDate', label: 'Was due', width: 100, render: (r) => fmtDate(r.dueDate), value: (r) => r.dueDate },
    { key: 'daysOverdue', label: 'Days over', align: 'right', width: 90, render: (r) => r.daysOverdue, value: (r) => Number(r.daysOverdue) },
    { key: 'outstanding', label: 'Outstanding', align: 'right', width: 100, render: (r) => fmtMoney(r.outstanding), value: (r) => Number(r.outstanding) },
  ];

  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        <b>iConciergeCRM does not transmit anything to an enforcement agency.</b> What this screen does is show which notices have
        gone past the council's own referral window, so a person can decide on them one at a time and record where each
        one went. Nothing here runs at night and nothing here is sent. A notice under review, or one elected to a court,
        is never on this list.
      </Lead>

      <div className="lg-fw-700 lg-text-brand lg-infringements-workspace__enforcement-box">Overdue, past the referral window</div>
      {denied
        ? <div className="lg-fs-md lg-text-muted lg-infringements-workspace__enforcement-box-2">
            Referring a notice for enforcement is a different authority from writing one, and this list is part of it. You
            can see the register and write notices; deciding on an overdue one is for an officer who holds the deciding
            permission.
          </div>
        : <DataGrid gridId="inf:overdue" columns={overdueCols} rows={overdue} error={err} onRowClick={(r) => onOpen(r.id)}
            actions={[{ label: 'Open', onClick: (r) => onOpen(r.id) }]}
            empty="Nothing is past the referral window. A notice under review, or one elected to a court, is never on this list." />}

      <div className="lg-fw-700 lg-text-brand lg-infringements-workspace__enforcement-box-3">Coming due — a reminder before the due date</div>
      <div className="lg-fs-md lg-text-muted lg-mb-2">
        A reminder goes out through the same messaging path as every other notice in this product. Marking one here records
        that it went, so the same person is not reminded again every time this screen is opened.
      </div>
      {reminders.length === 0
        ? <div className="lg-empty">Nothing is coming due inside the reminder window.</div>
        : <>
          <table className="lg-w-full lg-collapse lg-fs-md">
            <thead><tr>{['', 'Notice', 'Against', 'Due', 'Outstanding'].map((h, i) => (
              <th key={i} className={`lg-text-muted lg-fw-600 lg-infringements-workspace__enforcement-head-cell lg-infringements-workspace__th-i11 ${(i === 4) ? 'lg-infringements-workspace__th-i11--v1a' : 'lg-infringements-workspace__th-i11--v1b'}`}>{h}</th>
            ))}</tr></thead>
            <tbody>
              {reminders.map((r) => (
                <tr key={r.id}>
                  <td className="lg-infringements-workspace__enforcement-cell"><input type="checkbox" aria-label={`Include ${r.noticeNumber} in the reminders marked as sent`}
                    checked={!!picked[r.id]} onChange={(e) => setPicked((s) => ({ ...s, [r.id]: e.target.checked }))} /></td>
                  <td className="lg-infringements-workspace__enforcement-cell"><b className="lg-text-brand">{r.noticeNumber}</b></td>
                  <td className="lg-infringements-workspace__enforcement-cell">{r.recipientName || '—'}</td>
                  <td className="lg-infringements-workspace__enforcement-cell">{fmtDate(r.dueDate)}</td>
                  <td className="lg-text-right lg-infringements-workspace__enforcement-cell">{fmtMoney(r.outstanding)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* NO DEAD BUTTON HERE, and that is a product rule rather than this
              screen's taste: a grey control an officer cannot press and cannot
              find out why is the commonest reason somebody decides a screen is
              broken. With nothing ticked there is nothing to press, so what is
              drawn is the sentence that tells them what to do instead. */}
          {canEdit && (chosen.length > 0
            ? <button className="lg-btn lg-mt-3" onClick={markSent}>
                Mark {chosen.length} as reminded
              </button>
            : <div className="lg-fs-md lg-text-muted lg-mt-3">
                Tick the notices a reminder has gone out for, and this records the date against each of them.
              </div>)}
        </>}
    </div>
  );
}

// ===========================================================================
// THE OFFENCE CATALOGUE
// ===========================================================================
function Offences({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  useEffect(() => { api.infOffences().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [key]);

  const cols: GridCol[] = [
    { key: 'code', label: 'Code', width: 150, render: (r) => <b className="lg-text-brand">{r.code}</b> },
    { key: 'shortTitle', label: 'Offence, as printed on the notice' },
    { key: 'category', label: 'Group', width: 150, render: (r) => CATEGORY[r.category] || r.category, value: (r) => r.category },
    { key: 'legislation', label: 'Issued under', render: (r) => `${r.legislation}${r.clause ? ` ${r.clause}` : ''}` },
    { key: 'penaltyFeeName', label: 'Penalty held in', render: (r) => r.penaltyFeeName || <span className="lg-text-danger">nothing — cannot issue</span> },
    { key: 'companyFeeName', label: 'Corporation', render: (r) => r.companyFeeName || '—' },
    { key: 'isActive', label: 'Active', width: 80, render: (r) => <StatusChip status={r.isActive ? 'active' : 'inactive'} />, value: (r) => (r.isActive ? 'active' : 'inactive') },
  ];

  return (
    <div>
      <Lead>
        The catalogue ships with the offences a council's own officers issue, across parking, companion animals, waste,
        the environment, food and health, and the council's own approvals. <b>It ships with no amounts.</b> A penalty is
        set by regulation and changes, usually in the week before 1 July, so a figure built into a product is stale from
        the day it ships — and a notice issued for the wrong amount cannot be enforced. Each offence points at a fee, and
        the figure is set against that fee for each financial year in <b>Fees &amp; Charges</b>, where a finance team
        already keeps every other "what applies this year".
      </Lead>
      <DataGrid gridId="inf:offences" columns={cols} rows={rows} error={err}
        actions={canConfig ? [{ label: 'Open', onClick: (r) => setEdit(r) }] : [] as GridAction[]}
        onRowClick={canConfig ? (r) => setEdit(r) : undefined}
        createLabel={canConfig ? 'New offence' : undefined} onCreate={canConfig ? () => setEdit('new') : undefined}
        empty={emptyState('No offences in the catalogue.',
          'An offence is what a notice is issued under, so nothing can be issued until there is one here. The catalogue ships with the twenty a council’s own officers use; if this list is empty the reference data has not been loaded, and a council adds its own local-law offences with New offence.')} />
      {edit && <OffenceEditor row={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setKey((k) => k + 1); }} />}
    </div>
  );
}

function OffenceEditor({ row, onClose, onSaved }: { row: any | null; onClose: () => void; onSaved: () => void }) {
  const [o, setO] = useState<any>(row ? { ...row } : { category: 'parking', isActive: true, demeritPoints: 0, isVehicle: false, seq: 100 });
  const [fees, setFees] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => { api.fees({ module: 'infringements' }).then(setFees).catch(() => setFees([])); }, []);
  async function save() {
    setErr(null);
    try { await api.infSaveOffence({ ...o, demeritPoints: Number(o.demeritPoints) || 0, seq: Number(o.seq) || 100 }); onSaved(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={row ? `${row.code} — ${row.shortTitle}` : 'New offence'} width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save offence</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-infringements-workspace__w180"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'Code', o.code)} className="lg-input" value={o.code || ''} disabled={!!row}
            onChange={(e) => setO((s: any) => ({ ...s, code: e.target.value.toUpperCase() }))} /></div>
        <div className="lg-flex-1 lg-infringements-workspace__div-i12"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label" htmlFor={form.id('shortTitle')}>Offence, as printed on the notice<RequiredMark /></label>
          <input {...form.require('shortTitle', 'Offence', o.shortTitle)} className="lg-input" value={o.shortTitle || ''}
            onChange={(e) => setO((s: any) => ({ ...s, shortTitle: e.target.value }))} /></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-flex-1 lg-infringements-workspace__div-i13"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label" htmlFor={form.id('legislation')}>Act it is issued under<RequiredMark /></label>
          <input {...form.require('legislation', 'Act', o.legislation)} className="lg-input" value={o.legislation || ''}
            onChange={(e) => setO((s: any) => ({ ...s, legislation: e.target.value }))} /></div>
        <div className="lg-infringements-workspace__w130"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Clause</label>
          <input className="lg-input" value={o.clause || ''} onChange={(e) => setO((s: any) => ({ ...s, clause: e.target.value }))} /></div>
        <div className="lg-infringements-workspace__w170"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Group</label>
          <select className="lg-input" value={o.category} onChange={(e) => setO((s: any) => ({ ...s, category: e.target.value }))}>
            {Object.entries(CATEGORY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mb-2">
        A penalty notice that does not say which Act and provision it is issued under is not a valid notice, which is why
        both are fields of their own rather than part of the wording.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">The fee that holds the penalty</label>
      <select className="lg-input" value={o.penaltyFeeId || ''} onChange={(e) => setO((s: any) => ({ ...s, penaltyFeeId: e.target.value || null }))}>
        <option value="">Nothing — an offence with no fee cannot issue a notice</option>
        {fees.map((fe) => <option key={fe.id} value={fe.id}>{fe.feeCode} · {fe.name}</option>)}
      </select>
      <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">The fee for a corporation, where one pays more</label>
      <select className="lg-input" value={o.companyFeeId || ''} onChange={(e) => setO((s: any) => ({ ...s, companyFeeId: e.target.value || null }))}>
        <option value="">The same as a person</option>
        {fees.map((fe) => <option key={fe.id} value={fe.id}>{fe.feeCode} · {fe.name}</option>)}
      </select>
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <div className="lg-infringements-workspace__w130"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Demerit points</label>
          <input type="number" className="lg-input" value={o.demeritPoints ?? 0} onChange={(e) => setO((s: any) => ({ ...s, demeritPoints: e.target.value }))} /></div>
        <div className="lg-infringements-workspace__w110"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Order</label>
          <input type="number" className="lg-input" value={o.seq ?? 100} onChange={(e) => setO((s: any) => ({ ...s, seq: e.target.value }))} /></div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-pb-3">
          <input type="checkbox" checked={!!o.isVehicle} onChange={(e) => setO((s: any) => ({ ...s, isVehicle: e.target.checked }))} />
          It is a vehicle offence
        </label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-pb-3">
          <input type="checkbox" checked={o.isActive !== false} onChange={(e) => setO((s: any) => ({ ...s, isActive: e.target.checked }))} />
          Officers may issue under it
        </label>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mb-2">
        Demerit points are recorded because an officer is asked about them. <b>This product applies none of them</b>: they
        follow the licence and they are Transport for NSW's.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Guidance for the officer</label>
      <textarea className="lg-input lg-infringements-workspace__new-notice-textarea" value={o.guidance || ''} onChange={(e) => setO((s: any) => ({ ...s, guidance: e.target.value }))} />
    </Drawer>
  );
}

// ===========================================================================
// SETTINGS
// ===========================================================================
function Settings({ canConfig }: { canConfig: boolean }) {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const form = useDialogForm();
  useEffect(() => { api.infSettings().then((r) => { setS(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e))); }, []);
  async function save() {
    setErr(null);
    try {
      const r = await api.infSaveSettings({
        paymentDays: Number(s.paymentDays), referralDays: Number(s.referralDays),
        reminderDays: s.reminderDays === '' || s.reminderDays === null ? null : Number(s.reminderDays),
        enforcementAgency: s.enforcementAgency, reviewWording: s.reviewWording, allowCaution: !!s.allowCaution,
      });
      setS(r); setFlash('Saved.');
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  if (!s) return err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading…</div>;
  return (
    <div className="lg-infringements-workspace__settings-box">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <Lead>
        These are the council's own rules, and one of them has a floor it cannot go under: the time to pay. A council may
        give longer than the Act gives and it may not give less, so a shorter figure is refused here rather than producing
        notices nobody can enforce.
      </Lead>
      <fieldset disabled={!canConfig} className="lg-p-0 lg-m-0 lg-infringements-workspace__settings-fieldset">
        <div className="lg-flex lg-gap-4 lg-wrap">
          <div className="lg-infringements-workspace__w160"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Days to pay</label>
            <input type="number" className="lg-input" value={s.paymentDays ?? 28} onChange={(e) => setS((x: any) => ({ ...x, paymentDays: e.target.value }))} /></div>
          <div className="lg-infringements-workspace__w200"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Remind this many days before</label>
            <input type="number" className="lg-input" value={s.reminderDays ?? ''} placeholder="leave empty to send none"
              onChange={(e) => setS((x: any) => ({ ...x, reminderDays: e.target.value }))} /></div>
          <div className="lg-infringements-workspace__w200"><label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">Refer this many days after due</label>
            <input type="number" className="lg-input" value={s.referralDays ?? 14} onChange={(e) => setS((x: any) => ({ ...x, referralDays: e.target.value }))} /></div>
        </div>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">The enforcement agency this council refers to</label>
        <input className="lg-input" value={s.enforcementAgency || ''} onChange={(e) => setS((x: any) => ({ ...x, enforcementAgency: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted lg-mb-2">
          Recorded on the referral so the council's own file says where a notice went. <b>Nothing is transmitted to it from
          here.</b>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-infringements-workspace__action-form-label-2">
          <input type="checkbox" checked={!!s.allowCaution} onChange={(e) => setS((x: any) => ({ ...x, allowCaution: e.target.checked }))} />
          This council may give a caution instead of a penalty notice
        </label>
        <label className="lg-block lg-fs-md lg-fw-600 lg-infringements-workspace__new-notice-label">What a resident is told about asking for a review</label>
        <textarea className="lg-input lg-infringements-workspace__action-form-textarea-2" value={s.reviewWording || ''}
          onChange={(e) => setS((x: any) => ({ ...x, reviewWording: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted">
          This is the wording shown to the person the notice is against, in the resident app, beside their own notice.
        </div>
        {canConfig && <div className="lg-mt-4">{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save settings</button></div>}
      </fieldset>
    </div>
  );
}

// ===========================================================================
function Stat({ label, v, color }: { label: string; v: any; color?: string }) {
  return <div><div className="lg-fs-xl lg-fw-800 lg-infringements-workspace__div-i14" style={cssVars({ '--lg-infringements-workspace-i14-color': cssPx(color || PURPLE) })}>{v}</div><div className="lg-fs-sm lg-text-muted">{label}</div></div>;
}
function Field({ label, children }: { label: string; children: any }) {
  return (
    <div className="lg-flex lg-gap-3 lg-fs-md lg-infringements-workspace__field-box">
      <span className="lg-text-muted lg-shrink-0 lg-infringements-workspace__w150">{label}</span>
      <span className="lg-flex-1 lg-infringements-workspace__span-i1">{children}</span>
    </div>
  );
}
function Block({ title, children }: { title: string; children: any }) {
  return <div className="lg-mt-4">
    <div className="lg-fw-700 lg-text-brand lg-infringements-workspace__block-box">{title}</div>
    {children}
  </div>;
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as InfringementsDashboard };
