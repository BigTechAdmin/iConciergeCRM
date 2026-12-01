import { useEffect, useId, useState } from 'react';
import { Drawer } from './Drawer';
import { Explainer } from './ScreenTabs';
import { api } from './api';
import { useDialog, useDialogForm, useConfirm, RequiredMark } from './Dialog';
import { MUT, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, ReconBadge, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { DataGrid, emptyState, type GridCol } from './DataGrid';
import { KpiTiles, DashCard } from './DashKit';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

/* =============================================================================
 * WATER BILLING — the staff screens.
 *
 * A water business is the one module in this product where the money comes from
 * a MEASUREMENT rather than from a resolution, and the screens are ordered by
 * the work that follows from that: read the meters, resolve what the round threw
 * up, bill the period, take the money, chase what is not paid.
 *
 * Three things on this screen are deliberate and worth saying once here rather
 * than three times below.
 *
 * 1. THE DASHBOARD LEADS WITH WHAT WILL STOP THE RUN. An unconfirmed tariff and
 *    an open reading exception are the two things that make a billing run refuse,
 *    and a council finds out about both at the worst possible moment — the
 *    quarter is due, the officer presses the button, and the product says no. So
 *    they are named on the first screen, with the way to fix them, before
 *    anybody presses anything.
 *
 * 2. BILLING OFFERS THE PREVIEW FIRST. The run writes bills, a journal and an
 *    account balance for every account in a scheme, and it is not undone by a
 *    button. The preview does the whole arithmetic and writes nothing, so the
 *    refusals and the totals are met while there is still time to act on them.
 *
 * 3. THE REGISTERS SAY WHEN THEY ARE NOT SHOWING EVERYTHING. The accounts and
 *    bills reads are capped, and the figures beside them are summed over the
 *    WHOLE register rather than over the capped page: "what is owed" taken from
 *    the most recent five hundred accounts is not an approximation of a water
 *    debtors balance, it is a smaller number, and smaller is the direction that
 *    hurts. See CappedRegisterNotice.tsx.
 * ===========================================================================*/

export const WATER_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'accounts', label: 'Accounts' },
  { key: 'readings', label: 'Readings' },
  { key: 'billing', label: 'Billing Runs' },
  { key: 'bills', label: 'Bills' },
  { key: 'alerts', label: 'Consumption Alerts' },
  { key: 'arrears', label: 'Arrears & Recovery' },
  { key: 'config', label: 'Schemes & Tariffs' },
  { key: 'settings', label: 'Settings' },
];


const kl = (v: any) => (v == null || v === '' ? '' : `${Number(v).toLocaleString('en-AU', { maximumFractionDigits: 1 })} kL`);
const CYCLES: Array<[string, string]> = [
  ['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['four_monthly', 'Four monthly'],
  ['half_yearly', 'Half yearly'], ['annual', 'Annual'],
];
const FUNDS: Array<[string, string]> = [['water', 'Water fund'], ['sewer', 'Sewer fund'], ['dwm', 'Domestic waste fund'], ['general', 'General fund']];
const SUPPLY: Array<[string, string]> = [
  ['residential', 'Residential'], ['commercial', 'Commercial'], ['industrial', 'Industrial'], ['rural', 'Rural'],
  ['standpipe', 'Standpipe'], ['bulk', 'Bulk'], ['council', 'Council property'], ['other', 'Other'],
];
const READING_STATUS: Record<string, { c: string; l: string }> = {
  recorded: { c: 'var(--lg-warning)', l: 'Recorded' }, validated: { c: 'var(--lg-success)', l: 'Validated' },
  exception: { c: 'var(--lg-red-550)', l: 'Exception' }, billed: { c: 'var(--lg-info)', l: 'Billed' },
  superseded: { c: MUT, l: 'Superseded' },
};
const BILL_STATUS: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' }, issued: { c: 'var(--lg-info)', l: 'Issued' }, part_paid: { c: 'var(--lg-warning)', l: 'Part paid' },
  paid: { c: 'var(--lg-success)', l: 'Paid' }, cancelled: { c: 'var(--lg-red-550)', l: 'Cancelled' },
};
const ALERT_KIND: Record<string, string> = {
  over_allocation: 'Over the allocation', high_consumption: 'Much higher than usual',
  possible_leak: 'Possible leak', no_consumption: 'No consumption',
};
const STAGES: Array<[string, string]> = [
  ['reminder', 'Reminder'], ['first_notice', 'First notice'], ['final_notice', 'Final notice'],
  ['approval_sought', 'Approval sought'], ['legal', 'Legal action'], ['referred', 'Referred to an agent'],
  ['withdrawn', 'Withdrawn'],
];
function chip(map: Record<string, { c: string; l: string }>, v: string) {
  const s = map[v] || { c: MUT, l: String(v || '').replace(/_/g, ' ') };
  return <StatusChip label={s.l} color={s.c} />;
}

export function WaterWorkspace({ tab = 'dashboard', canEdit = true, canBill = true, canReceipt = true, canRecover = true, onNavTab }:
{ tab?: string; canEdit?: boolean; canBill?: boolean; canReceipt?: boolean; canRecover?: boolean; onNavTab?: (k: string) => void }) {
  const [t, setT] = useState(tab);
  useEffect(() => setT(tab), [tab]);
  const go = (k: string) => { setT(k); onNavTab?.(k); };
  const label = WATER_TABS.find((x) => x.key === t)?.label || 'Water Billing';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Water Billing', label)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard go={go} />}
        {t === 'accounts' && <Accounts canEdit={canEdit} canReceipt={canReceipt} />}
        {t === 'readings' && <Readings canEdit={canEdit} />}
        {t === 'billing' && <BillingRuns canBill={canBill} />}
        {t === 'bills' && <Bills canBill={canBill} canReceipt={canReceipt} />}
        {t === 'alerts' && <Alerts canEdit={canEdit} />}
        {t === 'arrears' && <Arrears canRecover={canRecover} />}
        {t === 'config' && <Config canEdit={canEdit} />}
        {t === 'settings' && <Settings canEdit={canEdit} />}
      </div>
    </div>
  );
}

/* ---- Dashboard ----------------------------------------------------------- */
function Dashboard({ go }: { go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.waterDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  const months = (d?.consumptionByMonth || []) as any[];
  const peak = months.reduce((m: number, r: any) => Math.max(m, Number(r.kl) || 0), 0);
  return (
    <Panel title="Water Billing" blurb="The council's water business: supply schemes and their tariffs, the accounts and meters behind them, the readings a round or a smart meter brings in, the billing run that turns consumption into charges, and the arrears that follow.">
      {err && <div className="lg-err" role="alert">The water summary could not be loaded, so no figures are shown. {err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-flex lg-col lg-gap-4">
          {/* THE TWO THINGS THAT STOP A BILLING RUN, FIRST. */}
          {!!(d.unconfirmedTariffs || []).length && (
            <div className="lg-err lg-water-workspace__box-bg-amber-50-orange-750" role="alert">
              <strong>A billing run would refuse.</strong> The {d.yearCode || 'current year'} tariff has not been confirmed for{' '}
              {(d.unconfirmedTariffs as any[]).map((u) => u.schemeName).join(', ')}. Confirm the access charge, the allocation,
              the excess rate and the revenue account together under Schemes &amp; Tariffs.{' '}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('config')}>Open Schemes &amp; Tariffs</button>
            </div>
          )}
          {d.exceptions > 0 && (
            <div className="lg-err lg-water-workspace__box-bg-amber-50-orange-750" role="alert">
              {d.exceptions} reading{d.exceptions === 1 ? '' : 's'} {d.exceptions === 1 ? 'is' : 'are'} held as an exception and
              would not be billed. A run over a period that still holds one refuses rather than billing round it.{' '}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('readings')}>Resolve exceptions</button>
            </div>
          )}
          <KpiTiles items={[
            { label: 'Water accounts', value: d.accounts, context: `${d.schemes} scheme${d.schemes === 1 ? '' : 's'}`, onClick: () => go('accounts') },
            { label: 'Meters', value: d.meters, context: d.smartMeters ? `${d.smartMeters} smart` : 'all read by hand', onClick: () => go('accounts') },
            { label: 'Owed on water', value: fmtMoney(d.owed), severity: Number(d.owed) > 0 ? 'info' : 'good', onClick: () => go('arrears') },
            { label: 'Overdue bills', value: d.overdueBills, severity: d.overdueBills > 0 ? 'crit' : 'good', onClick: () => go('bills') },
            { label: 'Readings in exception', value: d.exceptions, severity: d.exceptions > 0 ? 'warn' : 'good', onClick: () => go('readings') },
          ]} />
          <DashCard title="Consumption billed" sub="kilolitres a month, last 13 months">
            {months.length === 0
              ? <div className="lg-empty">No validated readings yet, so there is no consumption to chart. Enter or import a round under Readings.</div>
              : (
                <div className="lg-flex lg-items-end lg-gap-2 lg-water-workspace__box-h140">
                  {months.map((m: any) => (
                    <div key={m.month} className="lg-flex-1 lg-text-center" title={`${m.month}: ${kl(m.kl)}`}>
                      <div className="lg-water-workspace__box-bg-brand-rounded lg-water-workspace__div-i1" style={cssVars({ '--lg-water-workspace-i1-height': cssPx(Math.max(2, peak > 0 ? (Number(m.kl) / peak) * 110 : 2)) })} />
                      <div className="lg-fs-xs lg-text-muted lg-mt-1">{String(m.month).slice(5)}</div>
                    </div>
                  ))}
                </div>
              )}
          </DashCard>
          <DashCard title="Recent billing runs" sub="what was raised, and whether it reached the ledger">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Period</th><th className="lg-th--last">State</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Accounts</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Billed</th><th className="lg-th--last">Ledger</th></tr></thead>
              <tbody>
                {(d.recentRuns || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{fmtDate(r.periodFrom)} to {fmtDate(r.periodTo)}</td>
                    <td className="lg-capitalize lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{r.state}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{r.accountsBilled}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(r.totalBilled)}</td>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{r.glJournalId ? 'Posted' : <span className="lg-empty">Not posted</span>}</td>
                  </tr>
                ))}
                {!(d.recentRuns || []).length && <tr><td colSpan={5} className="lg-empty">No billing run yet.</td></tr>}
              </tbody>
            </table>
          </DashCard>
        </div>
      )}
    </Panel>
  );
}

/* ---- Accounts ------------------------------------------------------------ */
function Accounts({ canEdit, canReceipt }: { canEdit: boolean; canReceipt: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [schemes, setSchemes] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [schemeId, setSchemeId] = useState('');
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{ totalOwed: number; withBalance: number }>>(null);
  const load = () => {
    api.waterAccounts({ q, schemeId, status }).then((r) => { setRows(r); setError(null); }).catch((e: any) => { setRows([]); setError(e.message); });
    /* Summed over the WHOLE register. The list is capped and ordered by account
       number, so a total taken from it is a total of whichever accounts sort
       first, which is not a figure about anything. */
    api.waterAccountsCount({ schemeId, status }).then(setCount).catch(() => setCount(countUnavailable()));
  };
  useEffect(() => { load(); }, [q, schemeId, status]);
  useEffect(() => { api.waterSchemes().then(setSchemes).catch(() => setSchemes([])); }, []);
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'accountNumber', label: 'Account' },
    { key: 'payer', label: 'Payer' },
    { key: 'address', label: 'Supplied to' },
    { key: 'schemeName', label: 'Scheme' },
    { key: 'supplyKind', label: 'Supply', render: (r) => (SUPPLY.find(([k]) => k === r.supplyKind)?.[1] || r.supplyKind) },
    { key: 'meters', label: 'Meters', align: 'right' },
    { key: 'lastReadingDate', label: 'Last read', render: (r) => (r.lastReadingDate ? fmtDate(r.lastReadingDate) : <span className="lg-empty">never</span>) },
    { key: 'balance', label: 'Balance', align: 'right', render: (r) => fmtMoney(r.balance) },
    { key: 'status', label: 'Status', render: (r) => <span className="lg-capitalize">{r.status}</span> },
  ];
  return (
    <Panel title="Water accounts" blurb="One account per supply. An account belongs to a rate assessment, so the person a water bill goes to is the ratepayer the rates module already names, and it follows the land when that changes.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-water-workspace__div-i2"><label className="lg-label">Search</label><input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Account number, payer, assessment or address" /></div>
        <div><label className="lg-label">Scheme</label><select className="lg-input" value={schemeId} onChange={(e) => setSchemeId(e.target.value)}><option value="">Every scheme</option>{schemes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        <div><label className="lg-label">Status</label><select className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="disconnected">Disconnected</option><option value="closed">Closed</option></select></div>
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-water-workspace__box-blue-750">
          {/* Both ride on the count, and both say so when it did not answer: a
              water debtors figure that quietly reads as nothing because a second
              request failed is how an account stops being chased. */}
          <span>Water accounts: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Owed across all of them: <b>{read ? fmtMoney(read.totalOwed) : COUNT_UNREAD}</b></span>
          <span>With a balance: <b>{read ? read.withBalance : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="water accounts"
        advice={<>{read ? 'The figures above are for every water account. ' : ''}To find one account, search by its number, the payer, the assessment number or the address — the search runs over the whole register rather than over the rows below.</>} />
      <DataGrid gridId="water-accounts" rows={rows} error={error} columns={cols}
        onRowClick={(r) => api.waterAccount(r.id).then(setOpen).catch((e: any) => setError(e.message))}
        onCreate={canEdit ? () => setEdit({ commsPreference: 'post', supplyKind: 'residential', status: 'active' }) : undefined}
        createLabel="New water account"
        actions={[{ label: 'Open', onClick: (r) => api.waterAccount(r.id).then(setOpen).catch((e: any) => setError(e.message)) }]}
        empty={emptyState('No water accounts yet.', 'An account is opened against the rate assessment it supplies, which is what gives the bill a ratepayer and an address. Set the scheme up first under Schemes & Tariffs.')} />
      {open && <AccountDrawer account={open} canEdit={canEdit} canReceipt={canReceipt}
        onClose={() => setOpen(null)}
        onChanged={() => { api.waterAccount(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onEdit={() => { setEdit(open); setOpen(null); }} />}
      {edit && <AccountEditor account={edit} schemes={schemes} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </Panel>
  );
}

function AccountDrawer({ account, canEdit, canReceipt, onClose, onChanged, onEdit }:
{ account: any; canEdit: boolean; canReceipt: boolean; onClose: () => void; onChanged: () => void; onEdit: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const { setFlash, flashRegion } = useFlash();
  const [meter, setMeter] = useState<any | null>(null);
  const [replace, setReplace] = useState<any | null>(null);
  const [reading, setReading] = useState<any | null>(null);
  const [money, setMoney] = useState(false);
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-water-workspace__box-w780-no-outline" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{account.accountNumber}</div>
            <div className="lg-fs-sm lg-fw-400 lg-water-workspace__box-faded">
              {account.payer || 'No payer on the assessment'} · {account.schemeName} · assessment {account.assessmentNumber}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          <div className="lg-flex lg-gap-4 lg-mb-4">
            <div className="lg-flex-1"><div className="lg-hint">Supplied to</div><div>{account.address || <span className="lg-empty">No address on the property</span>}</div></div>
            <div className="lg-text-right"><div className="lg-hint">Balance</div><div className="lg-fs-2xl lg-fw-800 lg-text-brand">{fmtMoney(account.balance)}</div></div>
          </div>
          <div className="lg-hint lg-mb-4" >
            {SUPPLY.find(([k]) => k === account.supplyKind)?.[1] || account.supplyKind}
            {account.unitLabel ? ` · ${account.unitLabel}` : ''}
            {' · notices by '}{account.commsPreference}
            {account.connectedDate ? ` · connected ${fmtDate(account.connectedDate)}` : ''}
            {account.disconnectedDate ? ` · disconnected ${fmtDate(account.disconnectedDate)}` : ''}
          </div>

          <Section title="Meters">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Number</th><th className="lg-th--last">Kind</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Last read</th><th className="lg-th--last">When</th><th className="lg-th--last">Status</th><th className="lg-th--last" /></tr></thead>
              <tbody>
                {account.meters.map((m: any) => (
                  <tr key={m.id}>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{m.meterNumber}{m.externalRef ? <div className="lg-hint">{m.externalSystem} {m.externalRef}</div> : null}</td>
                    <td className="lg-capitalize lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{m.kind}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{m.lastReading ?? ''}</td>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{m.lastReadingDate ? fmtDate(m.lastReadingDate) : <span className="lg-empty">never</span>}</td>
                    <td className="lg-capitalize lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{m.status}</td>
                    <td className="lg-text-right lg-nowrap lg-fs-base lg-water-workspace__cell-rule-bottom-padded">
                      {canEdit && m.status === 'active' && <>
                        <button className="lg-btn--sm" onClick={() => setReading({ meterId: m.id, meterNumber: m.meterNumber, readingDate: new Date().toISOString().slice(0, 10) })}>Reading</button>{' '}
                        <button className="lg-btn--sm" onClick={() => setReplace(m)}>Replace</button>{' '}
                        <button className="lg-btn--sm" onClick={() => setMeter(m)}>Edit</button>
                      </>}
                    </td>
                  </tr>
                ))}
                {!account.meters.length && <tr><td colSpan={6} className="lg-empty">No meter on this account, so nothing can be read or billed.</td></tr>}
              </tbody>
            </table>
            {canEdit && <div className="lg-mt-2"><button className="lg-btn--sm" onClick={() => setMeter({ accountId: account.id, kind: 'manual', digits: 6, multiplier: 1, status: 'active' })}>Add a meter</button></div>}
          </Section>

          <Section title="Consumption">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Read on</th><th className="lg-th--last">Meter</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Days</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Used</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">A day</th></tr></thead>
              <tbody>
                {account.consumption.map((r: any, i: number) => (
                  <tr key={i}>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{fmtDate(r.readingDate)}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{r.meterNumber}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{r.days ?? ''}</td><td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{kl(r.consumptionKl)}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{r.days > 0 ? kl(Number(r.consumptionKl) / Number(r.days)) : ''}</td>
                  </tr>
                ))}
                {!account.consumption.length && <tr><td colSpan={5} className="lg-empty">No consumption yet. A first reading has nothing to be measured from and carries none.</td></tr>}
              </tbody>
            </table>
          </Section>

          <Section title="Bills">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Number</th><th className="lg-th--last">Period</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Used</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Total</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Outstanding</th><th className="lg-th--last">Status</th></tr></thead>
              <tbody>
                {account.bills.map((b: any) => (
                  <tr key={b.id}>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded"><a href={api.waterBillUrl(b.id)} target="_blank" rel="noreferrer" className="lg-text-brand">{b.billNumber}</a></td>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{fmtDate(b.periodFrom)} to {fmtDate(b.periodTo)}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{kl(b.consumptionKl)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(b.total)}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(b.balance)}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{chip(BILL_STATUS, b.status)}</td>
                  </tr>
                ))}
                {!account.bills.length && <tr><td colSpan={6} className="lg-empty">No bill raised on this account yet.</td></tr>}
              </tbody>
            </table>
          </Section>

          <Section title="Ledger">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Type</th><th className="lg-th--last">Reference</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Amount</th></tr></thead>
              <tbody>
                {account.ledger.map((l: any) => (
                  <tr key={l.id}>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{fmtDate(l.effectiveDate)}</td>
                    <td className="lg-capitalize lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{String(l.txnType).replace('_', ' ')}</td>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{l.reference || l.reason || ''}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(l.amount)}</td>
                  </tr>
                ))}
                {!account.ledger.length && <tr><td colSpan={4} className="lg-empty">Nothing on the ledger yet.</td></tr>}
              </tbody>
            </table>
            {canReceipt && <div className="lg-mt-2"><button className="lg-btn--sm" onClick={() => setMoney(true)}>Take a payment or adjust</button></div>}
          </Section>

          {!!account.alerts.length && (
            <Section title="Consumption alerts sent">
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Sent</th><th className="lg-th--last">About</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Used</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Compared with</th></tr></thead>
                <tbody>{account.alerts.map((a: any) => (
                  <tr key={a.id}><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{fmtDateTime(a.sentAt)}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{ALERT_KIND[a.alertKind] || a.alertKind}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{kl(a.consumptionKl)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{kl(a.thresholdKl)}</td></tr>
                ))}</tbody>
              </table>
            </Section>
          )}

          {!!account.recovery.length && (
            <Section title="Recovery">
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Stage</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Balance then</th><th className="lg-th--last">Approval</th></tr></thead>
                <tbody>{account.recovery.map((r: any) => (
                  <tr key={r.id}>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{fmtDate(r.actionDate)}</td>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{STAGES.find(([k]) => k === r.stage)?.[1] || r.stage}{r.heldReason ? <div className="lg-hint">{r.heldReason}</div> : null}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(r.balanceAt)}</td>
                    <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{r.approvalState === 'not_required' ? '' : <>{r.approvalState}{r.approvedBy ? <div className="lg-hint">{r.approvedBy}, {fmtDate(r.approvedAt)}</div> : null}</>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </Section>
          )}
        </div>
        <div className="lg-drawer-foot">
          {canEdit && <button className="lg-btn--ghost" onClick={onEdit}>Edit account</button>}
          <button className="lg-btn" onClick={onClose}>Close</button>
        </div>
      </div>
      {meter && <MeterEditor meter={meter} accountId={account.id} onClose={() => setMeter(null)} onSaved={() => { setMeter(null); onChanged(); }} />}
      {replace && <MeterReplace meter={replace} onClose={() => setReplace(null)} onSaved={() => { setReplace(null); onChanged(); }} />}
      {reading && <ReadingEditor reading={reading} onClose={() => setReading(null)}
        onSaved={(msg) => { setReading(null); setFlash(msg); onChanged(); }} />}
      {money && <MoneyDialog account={account} onClose={() => setMoney(false)} onSaved={(msg) => { setMoney(false); setFlash(msg); onChanged(); }} />}
    </div>
  );
}

function Section({ title, children }: { title: string; children: any }) {
  return (
    <div className="lg-mb-5">
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced">{title}</div>
      {children}
    </div>
  );
}

/* Build 38 (Changes for Claude version 8): one form position across the product. This module's
   forms opened as a centred box; they now open as every other form does, through the shared
   Drawer: a new record as a page where Create Customer opens, an existing one beside the screen. */
function Modal({ title, width = 560, onClose, children, foot, guided }: { title: string; width?: number; onClose: () => void; children: any; foot: any; guided?: boolean }) {
  return <Drawer title={title} width={Math.max(width, 560)} onClose={onClose} footer={foot} guided={guided}>{children}</Drawer>;
}

function AccountEditor({ account, schemes, onClose, onSaved }: { account: any; schemes: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...account });
  const [err, setErr] = useState<string | null>(null);
  const [pq, setPq] = useState('');
  const [hits, setHits] = useState<any[]>([]);
  const [resolving, setResolving] = useState(false);
  /* THE ASSESSMENT IS CHOSEN BY FINDING THE PROPERTY, because that is what an
     officer has: an address, not an assessment number. The property search and
     the assessment-for-property lookup are the rates module's own, so a water
     account cannot end up pointing at an assessment the rates module does not
     have. */
  const findProperty = (q: string) => {
    setPq(q);
    if (q.trim().length < 2) { setHits([]); return; }
    api.rateAssessmentPropertySearch(q).then(setHits).catch(() => setHits([]));
  };
  const pick = async (p: any) => {
    setResolving(true);
    try {
      const a = await api.assessmentForProperty(p.id);
      setF({ ...f, assessmentId: a.id, propertyId: p.id, addressPicked: p.address });
      setHits([]); setPq('');
    } catch (e: any) { setErr(e.message); } finally { setResolving(false); }
  };
  async function save() { try { await api.waterSaveAccount(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={account.id ? `Water account ${account.accountNumber}` : 'New water account'} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!account.id && (
        <>
          <label className="lg-label" htmlFor={form.id('assessmentId')}>Property supplied<RequiredMark /></label>
          <input {...form.require('assessmentId', 'Property supplied', f.assessmentId)} className="lg-input" value={f.addressPicked || pq}
            onChange={(e) => { setF({ ...f, assessmentId: '', addressPicked: '' }); findProperty(e.target.value); }}
            placeholder="Start typing an address or a property number" />
          <div className="lg-hint">The account is opened against this property's rate assessment, which is who the bill goes to.</div>
          {resolving && <div className="lg-hint">Finding the assessment…</div>}
          {!!hits.length && (
            <div className="lg-mt-2 lg-water-workspace__box-max-h190-bordered">
              {hits.map((p) => (
                <div key={p.id} className="lg-pointer lg-fs-base lg-water-workspace__box-rule-bottom-padded" onClick={() => pick(p)}>
                  {p.address}<div className="lg-hint">{p.propertyNumber}</div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('schemeId')}>Scheme<RequiredMark /></label>
          <select {...form.require('schemeId', 'Scheme', f.schemeId)} className="lg-input" value={f.schemeId || ''} onChange={(e) => setF({ ...f, schemeId: e.target.value })}>
            <option value="">Choose a scheme…</option>
            {schemes.filter((s) => s.isActive || s.id === f.schemeId).map((s) => <option key={s.id} value={s.id}>{s.name}{s.isBulk ? ' (bulk)' : ''}</option>)}
          </select>
        </div>
        <div className="lg-flex-1"><label className="lg-label">Supply</label>
          <select className="lg-input" value={f.supplyKind || 'residential'} onChange={(e) => setF({ ...f, supplyKind: e.target.value })}>
            {SUPPLY.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div className="lg-flex-1"><label className="lg-label">Unit or tenancy</label><input className="lg-input" value={f.unitLabel || ''} onChange={(e) => setF({ ...f, unitLabel: e.target.value })} placeholder="Unit 2, Shop 4 — where one lot has several supplies" /></div>
        <div><label className="lg-label">Notices by</label>
          <select className="lg-input" value={f.commsPreference || 'post'} onChange={(e) => setF({ ...f, commsPreference: e.target.value })}>
            <option value="post">Post</option><option value="email">Email</option><option value="both">Both</option>
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div><label className="lg-label">Connected</label><DateInput type="date" className="lg-input" value={(f.connectedDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, connectedDate: e.target.value })} /></div>
        <div><label className="lg-label">Disconnected</label><DateInput type="date" className="lg-input" value={(f.disconnectedDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, disconnectedDate: e.target.value })} /></div>
        <div><label className="lg-label">Status</label>
          <select className="lg-input" value={f.status || 'active'} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="active">Active</option><option value="inactive">Inactive</option>
            <option value="disconnected">Disconnected</option><option value="closed">Closed</option>
          </select>
        </div>
      </div>
      <div className="lg-mt-3"><label className="lg-label">Notes</label><textarea className="lg-input lg-water-workspace__textarea-min-h60" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
    </Modal>
  );
}

function MeterEditor({ meter, accountId, onClose, onSaved }: { meter: any; accountId: string; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...meter, accountId });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.waterSaveMeter(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={meter.id ? `Meter ${meter.meterNumber}` : 'Add a meter'} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label" htmlFor={form.id('meterNumber')}>Meter number<RequiredMark /></label>
      <input {...form.require('meterNumber', 'Meter number', f.meterNumber)} className="lg-input" value={f.meterNumber || ''} onChange={(e) => setF({ ...f, meterNumber: e.target.value })} />
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div><label className="lg-label">Kind</label><select className="lg-input" value={f.kind || 'manual'} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="manual">Read by hand</option><option value="smart">Smart meter</option></select></div>
        <div className="lg-flex-1"><label className="lg-label">Make</label><input className="lg-input" value={f.make || ''} onChange={(e) => setF({ ...f, make: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Model</label><input className="lg-input" value={f.model || ''} onChange={(e) => setF({ ...f, model: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div><label className="lg-label">Size (mm)</label><input className="lg-input lg-water-workspace__input-w90" value={f.sizeMm ?? ''} onChange={(e) => setF({ ...f, sizeMm: e.target.value === '' ? null : Number(e.target.value) })} /></div>
        <div><label className="lg-label">Dial digits</label><input className="lg-input lg-water-workspace__input-w90" value={f.digits ?? 6} onChange={(e) => setF({ ...f, digits: Number(e.target.value) })} />
          <div className="lg-hint">What the dial rolls over at.</div>
        </div>
        <div><label className="lg-label">Multiplier</label><input className="lg-input lg-water-workspace__input-w90" value={f.multiplier ?? 1} onChange={(e) => setF({ ...f, multiplier: Number(e.target.value) })} /></div>
        <div><label className="lg-label">Installed</label><DateInput type="date" className="lg-input" value={(f.installedDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, installedDate: e.target.value })} /></div>
      </div>
      {f.kind === 'smart' && (
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div className="lg-flex-1"><label className="lg-label">Platform</label><input className="lg-input" value={f.externalSystem || ''} onChange={(e) => setF({ ...f, externalSystem: e.target.value })} placeholder="Aqualus" /></div>
          <div className="lg-flex-1"><label className="lg-label">Platform reference</label><input className="lg-input" value={f.externalRef || ''} onChange={(e) => setF({ ...f, externalRef: e.target.value })} />
            <div className="lg-hint">What the reading import matches on, before the meter number.</div>
          </div>
        </div>
      )}
      <div className="lg-mt-3"><label className="lg-label">Where it is</label><input className="lg-input" value={f.locationNote || ''} onChange={(e) => setF({ ...f, locationNote: e.target.value })} placeholder="Front boundary, left of the driveway" /></div>
      {f.id && <div className="lg-mt-3"><label className="lg-label">Status</label>
        <select className="lg-input" value={f.status || 'active'} onChange={(e) => setF({ ...f, status: e.target.value })}>
          <option value="active">Active</option><option value="faulty">Faulty</option><option value="suspended">Suspended</option><option value="removed">Removed</option>
        </select></div>}
    </Modal>
  );
}

function MeterReplace({ meter, onClose, onSaved }: { meter: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ replacedOn: new Date().toISOString().slice(0, 10), kind: meter.kind, digits: meter.digits, multiplier: meter.multiplier, openingReading: 0 });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.waterReplaceMeter(meter.id, f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={`Replace meter ${meter.meterNumber}`} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Replace the meter</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-hint lg-mb-3" >
        A replacement is not a change of meter number. The meter coming off the wall keeps its whole reading history and takes a
        final reading, and the new one starts from its own dial, so the consumption either side of the swap is a fact rather than
        an inference.
      </div>
      <div className="lg-flex lg-gap-3">
        <div><label className="lg-label" htmlFor={form.id('finalReading')}>Final reading on the old meter<RequiredMark /></label>
          <input {...form.require('finalReading', 'Final reading on the old meter', f.finalReading)} className="lg-input lg-water-workspace__input-w150"
            value={f.finalReading ?? ''} onChange={(e) => setF({ ...f, finalReading: e.target.value === '' ? null : Number(e.target.value) })} />
          <div className="lg-hint">Required: without it the consumption up to the change is a guess, and the first bill after a replacement is the one a household questions.</div>
        </div>
        <div><label className="lg-label">Replaced on</label><DateInput type="date" className="lg-input" value={(f.replacedOn || '').slice(0, 10)} onChange={(e) => setF({ ...f, replacedOn: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('meterNumber')}>New meter number<RequiredMark /></label>
          <input {...form.require('meterNumber', 'New meter number', f.meterNumber)} className="lg-input" value={f.meterNumber || ''} onChange={(e) => setF({ ...f, meterNumber: e.target.value })} /></div>
        <div><label className="lg-label">Starting reading</label><input className="lg-input lg-water-workspace__input-w130" value={f.openingReading ?? 0} onChange={(e) => setF({ ...f, openingReading: Number(e.target.value) })} />
          <div className="lg-hint">Asked for rather than assumed: a refurbished meter does not start at zero.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div><label className="lg-label">Kind</label><select className="lg-input" value={f.kind || 'manual'} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="manual">Read by hand</option><option value="smart">Smart meter</option></select></div>
        <div><label className="lg-label">Dial digits</label><input className="lg-input lg-water-workspace__input-w90" value={f.digits ?? 6} onChange={(e) => setF({ ...f, digits: Number(e.target.value) })} /></div>
        <div><label className="lg-label">Multiplier</label><input className="lg-input lg-water-workspace__input-w90" value={f.multiplier ?? 1} onChange={(e) => setF({ ...f, multiplier: Number(e.target.value) })} /></div>
      </div>
    </Modal>
  );
}

function ReadingEditor({ reading, onClose, onSaved }: { reading: any; onClose: () => void; onSaved: (msg: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...reading });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try {
      const r: any = await api.waterAddReading(f);
      onSaved(r?.status === 'exception'
        ? `The reading was recorded and is held as an exception: ${r.exception || 'it needs an officer to look at it'}. A billing run over this period will refuse until it is resolved.`
        : `Reading recorded${r?.consumptionKl != null ? `, ${kl(r.consumptionKl)} since the last one` : ''}.`);
    } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Reading for meter ${reading.meterNumber || ''}`} width={460} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Record the reading</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3">
        <div><label className="lg-label" htmlFor={form.id('reading')}>What the dial read<RequiredMark /></label>
          <input {...form.require('reading', 'What the dial read', f.reading)} className="lg-input lg-water-workspace__input-w150" value={f.reading ?? ''}
            onChange={(e) => setF({ ...f, reading: e.target.value === '' ? null : Number(e.target.value) })} />
          <div className="lg-hint">The reading, not the consumption.</div>
        </div>
        <div><label className="lg-label">Read on</label><DateInput type="date" className="lg-input" value={(f.readingDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, readingDate: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div><label className="lg-label">How</label><select className="lg-input" value={f.source || 'manual'} onChange={(e) => setF({ ...f, source: e.target.value })}><option value="manual">Read</option><option value="estimate">Estimated</option></select></div>
        <div className="lg-flex-1"><label className="lg-label">Read by</label><input className="lg-input" value={f.readerName || ''} onChange={(e) => setF({ ...f, readerName: e.target.value })} /></div>
      </div>
    </Modal>
  );
}

function MoneyDialog({ account, onClose, onSaved }: { account: any; onClose: () => void; onSaved: (msg: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ accountId: account.id, txnType: 'payment', effectiveDate: new Date().toISOString().slice(0, 10) });
  const [err, setErr] = useState<string | null>(null);
  const needsReason = f.txnType === 'adjustment' || f.txnType === 'writeoff';
  async function save() {
    try { await api.waterTransaction(f); onSaved('Posted to the water account.'); } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Money on ${account.accountNumber}`} width={500} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Post it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3">
        <div><label className="lg-label">What this is</label>
          <select className="lg-input" value={f.txnType} onChange={(e) => setF({ ...f, txnType: e.target.value })}>
            <option value="payment">Payment</option><option value="writeoff">Write-off</option>
            <option value="adjustment">Adjustment</option><option value="refund">Refund</option><option value="interest">Interest</option>
          </select>
        </div>
        <div><label className="lg-label" htmlFor={form.id('amount')}>Amount<RequiredMark /></label>
          <input {...form.require('amount', 'Amount', f.amount)} className="lg-input lg-water-workspace__input-w130" value={f.amount ?? ''}
            onChange={(e) => setF({ ...f, amount: e.target.value === '' ? null : Number(e.target.value) })} />
        </div>
        <div><label className="lg-label">Date</label><DateInput type="date" className="lg-input" value={(f.effectiveDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, effectiveDate: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div className="lg-flex-1"><label className="lg-label">Method</label><input className="lg-input" value={f.method || ''} onChange={(e) => setF({ ...f, method: e.target.value })} placeholder="BPAY, EFTPOS, cash, direct debit" /></div>
        <div className="lg-flex-1"><label className="lg-label">Reference</label><input className="lg-input" value={f.reference || ''} onChange={(e) => setF({ ...f, reference: e.target.value })} /></div>
      </div>
      <div className="lg-mt-3">
        <label className="lg-label" htmlFor={form.id('reason')}>Reason{needsReason && <RequiredMark />}</label>
        {needsReason
          ? <input {...form.require('reason', 'Reason', f.reason)} className="lg-input" value={f.reason || ''} onChange={(e) => setF({ ...f, reason: e.target.value })} />
          : <input className="lg-input" value={f.reason || ''} onChange={(e) => setF({ ...f, reason: e.target.value })} />}
        {needsReason && <div className="lg-hint">An adjustment or a write-off with nothing beside it is the one an auditor asks about.</div>}
      </div>
    </Modal>
  );
}

/* ---- Readings ------------------------------------------------------------ */
function Readings({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState('exception');
  const [batch, setBatch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [resolve, setResolve] = useState<any | null>(null);
  const [imp, setImp] = useState(false);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.waterReadings({ status: status || undefined, batch: batch || undefined })
    .then((r) => { setRows(r); setError(null); }).catch((e: any) => { setRows([]); setError(e.message); });
  useEffect(() => { load(); }, [status, batch]);
  const cols: GridCol[] = [
    { key: 'readingDate', label: 'Read on', render: (r) => fmtDate(r.readingDate) },
    { key: 'accountNumber', label: 'Account' },
    { key: 'meterNumber', label: 'Meter' },
    { key: 'reading', label: 'Dial', align: 'right' },
    { key: 'consumptionKl', label: 'Used', align: 'right', render: (r) => kl(r.consumptionKl) },
    { key: 'days', label: 'Days', align: 'right' },
    { key: 'source', label: 'How', render: (r) => <span className="lg-capitalize">{r.isEstimate ? 'Estimate' : r.source}</span> },
    { key: 'status', label: 'Status', render: (r) => chip(READING_STATUS, r.status) },
    { key: 'exceptionNote', label: 'Why it is held', render: (r) => (r.status === 'exception' ? (r.exceptionNote || r.exceptionCode || '') : '') },
    { key: 'importBatch', label: 'Batch', defaultHidden: true },
  ];
  return (
    <Panel title="Readings" blurb="What the meters said. A reading is validated before a period can be billed, and one that fails validation is held as an exception with the reason on it rather than quietly dropped: a run over a period that still holds one refuses rather than billing round it.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end">
        <div><label className="lg-label">Status</label>
          <select className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="exception">Exceptions only</option><option value="">Every reading</option>
            <option value="recorded">Recorded</option><option value="validated">Validated</option>
            <option value="billed">Billed</option><option value="superseded">Superseded</option>
          </select>
        </div>
        <div><label className="lg-label">Import batch</label><input className="lg-input" value={batch} onChange={(e) => setBatch(e.target.value)} placeholder="RB00001" /></div>
        {canEdit && <button className="lg-btn--ghost" onClick={() => setImp(true)}>Import a reading file</button>}
      </div>
      <DataGrid gridId="water-readings" rows={rows} error={error} columns={cols}
        actions={canEdit ? [{ label: 'Resolve', onClick: (r) => setResolve(r), hide: (r) => r.status !== 'exception' }] : undefined}
        empty={emptyState(status === 'exception' ? 'No readings are held as an exception.' : 'No readings yet.',
          status === 'exception' ? 'Every reading taken has either validated or been resolved, so a billing run has nothing to refuse over.'
            : 'Readings arrive from a reading round, entered against a meter on the account, or from a smart meter platform through Import a reading file.')} />
      {resolve && <ResolveDialog reading={resolve} onClose={() => setResolve(null)} onSaved={(m) => { setResolve(null); setFlash(m); load(); }} />}
      {imp && <ImportDialog onClose={() => setImp(false)} onDone={(m) => { setImp(false); setFlash(m); load(); }} />}
    </Panel>
  );
}

function ResolveDialog({ reading, onClose, onSaved }: { reading: any; onClose: () => void; onSaved: (msg: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ action: 'accept' });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { await api.waterResolveReading(reading.id, f); onSaved('The exception is resolved and the record says who decided.'); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Reading of ${reading.reading} on ${reading.meterNumber}`} width={520} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Resolve it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-hint lg-mb-3" >
        Account {reading.accountNumber}, read {fmtDate(reading.readingDate)}. Held because: {reading.exceptionNote || reading.exceptionCode || 'it failed validation'}.
      </div>
      <label className="lg-label">What is the answer</label>
      <select className="lg-input" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })}>
        <option value="accept">Accept it as read — the consumption is real</option>
        <option value="correct">Correct the reading</option>
        <option value="estimate">Replace it with an estimate</option>
        <option value="discard">Discard it — the meter or the read was wrong</option>
      </select>
      {(f.action === 'correct' || f.action === 'estimate') && (
        <div className="lg-mt-3"><label className="lg-label" htmlFor={form.id('reading')}>{f.action === 'correct' ? 'The reading it should be' : 'The estimated reading'}<RequiredMark /></label>
          <input {...form.require('reading', 'Reading', f.reading)} className="lg-input lg-water-workspace__input-w160" value={f.reading ?? ''}
            onChange={(e) => setF({ ...f, reading: e.target.value === '' ? null : Number(e.target.value) })} /></div>
      )}
      <div className="lg-mt-3"><label className="lg-label" htmlFor={form.id('note')}>Why<RequiredMark /></label>
        <textarea {...form.require('note', 'Why', f.note)} className="lg-input lg-water-workspace__textarea-min-h70" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
        <div className="lg-hint">Required. An exception resolved with nothing beside it is the one an auditor asks about, and a bill raised from it cannot be explained.</div>
      </div>
    </Modal>
  );
}

function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const [system, setSystem] = useState('Aqualus');
  const [text, setText] = useState('');
  const [res, setRes] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /* CSV PARSED IN THE BROWSER, posted as rows, because the import's whole value
     is the report it gives back: which lines matched nothing and why. A file
     upload would put that report one step further from the person holding the
     file. */
  async function run() {
    /* SAID, rather than shown by a dead button: an officer looking at a grey
       Import has no way to find out what it is waiting for. */
    if (!text.trim()) {
      setErr('There is nothing to import yet. Paste the platform\'s CSV into the box below: the first line is read as the column names.');
      return;
    }
    setBusy(true); setErr(null);
    try {
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const head = (lines.shift() || '').split(',').map((h) => h.trim().toLowerCase());
      const ix = (names: string[]) => head.findIndex((h) => names.includes(h));
      const iRef = ix(['externalref', 'external_ref', 'reference', 'device', 'deviceid']);
      const iNum = ix(['meternumber', 'meter_number', 'meter']);
      const iDate = ix(['readingdate', 'reading_date', 'date', 'read_at']);
      const iVal = ix(['reading', 'value', 'index']);
      if (iDate < 0 || iVal < 0) throw new Error('The file needs a reading date column and a reading column. The first line is read as the column names.');
      const rows = lines.map((l) => {
        const c = l.split(',').map((x) => x.trim());
        return { externalRef: iRef >= 0 ? c[iRef] : '', meterNumber: iNum >= 0 ? c[iNum] : '', readingDate: c[iDate], reading: Number(c[iVal]) };
      });
      const r = await api.waterImportReadings({ system, rows });
      setRes(r);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title="Import readings" width={720} onClose={onClose}
      foot={res
        ? <button className="lg-btn" onClick={() => onDone(`Batch ${res.batch}: ${res.accepted} reading${res.accepted === 1 ? '' : 's'} accepted, ${res.unmatchedCount} unmatched, ${res.exceptionCount} held as exceptions.`)}>Done</button>
        : <><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={run}>{busy ? 'Importing…' : 'Import'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!res ? (
        <>
          <div className="lg-hint lg-mb-3" >
            Paste the platform's CSV. A row is matched on the platform's own reference first and the meter number second, and a row
            that matches nothing is reported rather than dropped, because that report is what lets the two systems be reconciled.
          </div>
          <div className="lg-flex lg-gap-3 lg-items-end lg-mb-3">
            <div><label className="lg-label">Platform</label><input className="lg-input" value={system} onChange={(e) => setSystem(e.target.value)} /></div>
            <div className="lg-hint">Matched against the platform recorded on each smart meter.</div>
          </div>
          <label className="lg-label">The file</label>
          <textarea className="lg-input lg-fs-md lg-water-workspace__textarea-min-h190-inherit-font"
            placeholder={'reference,meter,date,reading\nAQ-88412,M100001,2026-09-30,1288'}
            value={text} onChange={(e) => setText(e.target.value)} />
        </>
      ) : (
        <div>
          <div className="lg-banner">Batch <strong>{res.batch}</strong>: {res.seen} line{res.seen === 1 ? '' : 's'} read, {res.accepted} accepted.</div>
          {res.unmatchedCount > 0 && (
            <>
              <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced-2">{res.unmatchedCount} matched no meter</div>
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Line</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Why</th></tr></thead>
                <tbody>{res.unmatched.map((u: any) => <tr key={u.line}><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{u.line}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{u.ref}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{u.why}</td></tr>)}</tbody>
              </table>
            </>
          )}
          {res.exceptionCount > 0 && (
            <>
              <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced-2">{res.exceptionCount} held as an exception</div>
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Line</th><th className="lg-th--last">Meter</th><th className="lg-th--last">Why</th></tr></thead>
                <tbody>{res.exceptions.map((x: any) => <tr key={x.line}><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{x.line}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{x.meter}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{x.why}</td></tr>)}</tbody>
              </table>
              <div className="lg-hint lg-mt-2" >These are on the Readings screen under Exceptions. A billing run over the period refuses until they are resolved.</div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ---- Billing runs -------------------------------------------------------- */
function BillingRuns({ canBill }: { canBill: boolean }) {
  const [runs, setRuns] = useState<any[]>([]);
  const [schemes, setSchemes] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.waterRuns().then((r) => { setRuns(r); setError(null); }).catch((e: any) => { setRuns([]); setError(e.message); });
  useEffect(() => { load(); api.waterSchemes().then(setSchemes).catch(() => setSchemes([])); }, []);
  async function postGl(r: any) {
    try { const x: any = await api.waterPostRunToGl(r.id); setFlash(`Journal ${x?.journalNumber || ''} posted to the ${x?.fund || 'water'} fund.`); load(); }
    catch (e: any) { setFlash(e.message, 'fail'); }
  }
  return (
    <Panel title="Billing runs" blurb="A run turns a period's readings into bills, one per account, and records what it did. It refuses rather than guesses: an unconfirmed tariff and an open reading exception both stop it, and the preview meets those refusals before a quarter is raised.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      {canBill && <div className="lg-mb-3"><button className="lg-btn" onClick={() => setOpen(true)}>Bill a period</button></div>}
      <DataGrid gridId="water-runs" rows={runs} error={error}
        columns={[
          { key: 'periodFrom', label: 'Period', render: (r) => `${fmtDate(r.periodFrom)} to ${fmtDate(r.periodTo)}` },
          { key: 'schemeName', label: 'Scheme', render: (r) => r.schemeName || 'Every scheme' },
          { key: 'runKind', label: 'Kind', render: (r) => <span className="lg-capitalize">{r.runKind}</span> },
          { key: 'yearCode', label: 'Year' },
          { key: 'accountsBilled', label: 'Billed', align: 'right' },
          { key: 'accountsSkipped', label: 'Skipped', align: 'right' },
          { key: 'consumptionKl', label: 'Consumption', align: 'right', render: (r) => kl(r.consumptionKl) },
          { key: 'totalBilled', label: 'Raised', align: 'right', render: (r) => fmtMoney(r.totalBilled) },
          { key: 'journalNumber', label: 'Ledger', render: (r) => (r.journalNumber ? r.journalNumber : <span className="lg-empty">Not posted</span>) },
          { key: 'state', label: 'State', render: (r) => <span className="lg-capitalize">{r.state}</span> },
        ]}
        onRowClick={(r) => api.waterRun(r.id).then(setDetail).catch((e: any) => setError(e.message))}
        actions={[
          { label: 'Open', onClick: (r) => api.waterRun(r.id).then(setDetail).catch((e: any) => setError(e.message)) },
          ...(canBill ? [{ label: 'Post to the ledger', onClick: postGl, hide: (r: any) => !!r.glJournalId }] : []),
        ]}
        empty={emptyState('No billing run yet.', 'A run bills one period for one scheme, or for every scheme at once. Press Bill a period: the preview does the whole arithmetic and writes nothing.')} />
      {open && <RunDialog schemes={schemes} onClose={() => setOpen(false)} onDone={(m) => { setOpen(false); setFlash(m); load(); }} />}
      {detail && <RunDetail run={detail} onClose={() => setDetail(null)} />}
    </Panel>
  );
}

function RunDialog({ schemes, onClose, onDone }: { schemes: any[]; onClose: () => void; onDone: (msg: string) => void }) {
  const [f, setF] = useState<any>({ runKind: 'cycle', periodFrom: '', periodTo: '', dueDate: '', schemeId: '' });
  const [pre, setPre] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dto = () => ({ ...f, schemeId: f.schemeId || null, dueDate: f.dueDate || null });
  async function preview() {
    setBusy(true); setErr(null); setPre(null);
    try { setPre(await api.waterBillPreview(dto())); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  async function run() {
    /* SAID, rather than shown by a dead button. And the sentence is the argument
       for previewing rather than a complaint about the order of two presses. */
    if (!pre) {
      setErr('Preview the run first. The preview computes every bill and writes nothing, so the refusals and the '
        + 'totals are met while there is still time to act on them, and raising the bills is not undone by a button.');
      return;
    }
    setBusy(true); setErr(null);
    try {
      const r: any = await api.waterBillRun(dto());
      onDone(`${r.accounts} bill${r.accounts === 1 ? '' : 's'} raised for ${fmtMoney(r.totals?.billed)}${r.skipped?.length ? `, ${r.skipped.length} account(s) skipped` : ''}. Post it to the ledger from the register.`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title="Bill a period" width={700} onClose={onClose}
      foot={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn--ghost" disabled={busy} onClick={preview}>{busy && !pre ? 'Working…' : 'Preview'}</button>
        {/* NOT disabled until previewed. A grey button is an officer with no way
            to find out what it is waiting for; this one says it. */}
        <button className="lg-btn" disabled={busy} onClick={run}>Raise the bills</button>
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div><label className="lg-label">From</label><DateInput type="date" className="lg-input" value={f.periodFrom} onChange={(e) => { setPre(null); setF({ ...f, periodFrom: e.target.value }); }} /></div>
        <div><label className="lg-label">To</label><DateInput type="date" className="lg-input" value={f.periodTo} onChange={(e) => { setPre(null); setF({ ...f, periodTo: e.target.value }); }} /></div>
        <div><label className="lg-label">Due</label><DateInput type="date" className="lg-input" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></div>
        <div><label className="lg-label">Scheme</label>
          <select className="lg-input" value={f.schemeId} onChange={(e) => { setPre(null); setF({ ...f, schemeId: e.target.value }); }}>
            <option value="">Every active scheme</option>
            {schemes.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div><label className="lg-label">Kind</label>
          <select className="lg-input" value={f.runKind} onChange={(e) => { setPre(null); setF({ ...f, runKind: e.target.value }); }}>
            <option value="cycle">Cycle</option><option value="annual">Annual reconciliation</option>
            <option value="bulk">Bulk supply</option><option value="adhoc">One off</option>
          </select>
        </div>
      </div>
      <div className="lg-hint lg-mt-2" >
        The preview computes every bill and writes nothing. Raising the bills is not undone by a button: a bill taken off the
        register afterwards is a cancellation with a reason on it.
      </div>
      {pre && (
        <div className="lg-mt-4">
          <div className="lg-banner">
            {pre.accounts} account{pre.accounts === 1 ? '' : 's'} would be billed {fmtMoney(pre.totals?.billed)} for {kl(pre.totals?.kl)} —
            {' '}{fmtMoney(pre.totals?.access)} access and {fmtMoney(pre.totals?.consumption)} consumption, in {pre.yearCode}.
          </div>
          {!!(pre.skipped || []).length && (
            <>
              <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced-2">{pre.skipped.length} would be skipped</div>
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Account</th><th className="lg-th--last">Why</th></tr></thead>
                <tbody>{pre.skipped.slice(0, 50).map((s: any, i: number) => <tr key={i}><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{s.accountNumber}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{s.why}</td></tr>)}</tbody>
              </table>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

function RunDetail({ run, onClose }: { run: any; onClose: () => void }) {
  return (
    <Modal title={`Run ${fmtDate(run.periodFrom)} to ${fmtDate(run.periodTo)}`} width={820} onClose={onClose}
      foot={<button className="lg-btn" onClick={onClose}>Close</button>}>
      <div className="lg-hint lg-mb-3" >
        {run.schemeName || 'Every scheme'} · {run.yearCode} · {run.runKind} · {run.state}
        {run.dueDate ? ` · due ${fmtDate(run.dueDate)}` : ''}
      </div>
      <div className="lg-flex lg-mb-4 lg-water-workspace__box-bordered-rounded">
        {[['Accounts billed', run.accountsBilled], ['Skipped', run.accountsSkipped], ['Consumption', kl(run.consumptionKl)],
          ['Access', fmtMoney(run.totalAccess)], ['Consumption charges', fmtMoney(run.totalConsumption)], ['Raised', fmtMoney(run.totalBilled)]].map(([l, v]: any) => (
            <div key={l} className="lg-flex-1 lg-p-3 lg-text-center lg-water-workspace__box-rule-right">
              <div className="lg-fs-xs lg-text-muted">{l}</div><div className="lg-fw-600">{v}</div>
            </div>
          ))}
      </div>
      {!!(run.skipped || []).length && (
        <>
          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced">Skipped, and why</div>
          <table className="lg-w-full lg-collapse lg-mb-4">
            <thead><tr><th className="lg-th--last">Account</th><th className="lg-th--last">Why</th></tr></thead>
            <tbody>{(run.skipped as any[]).slice(0, 100).map((s, i) => <tr key={i}><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{s.accountNumber}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{s.why}</td></tr>)}</tbody>
          </table>
        </>
      )}
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced">Bills raised</div>
      <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last">Bill</th><th className="lg-th--last">Account</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Used</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Excess</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Total</th><th className="lg-th--last">Status</th></tr></thead>
        <tbody>
          {(run.bills || []).map((b: any) => (
            <tr key={b.id}>
              <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded"><a href={api.waterBillUrl(b.id)} target="_blank" rel="noreferrer" className="lg-text-brand">{b.billNumber}</a></td>
              <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{b.accountNumber}</td><td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{kl(b.consumptionKl)}</td>
              <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{kl(b.excessKl)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(b.total)}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{chip(BILL_STATUS, b.status)}</td>
            </tr>
          ))}
          {!(run.bills || []).length && <tr><td colSpan={6} className="lg-empty">No bills on this run.</td></tr>}
        </tbody>
      </table>
    </Modal>
  );
}

/* ---- Bills --------------------------------------------------------------- */
function Bills({ canBill, canReceipt }: { canBill: boolean; canReceipt: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.waterBills({ status: status || undefined, overdueOnly })
    .then((r) => { setRows(r); setError(null); }).catch((e: any) => { setRows([]); setError(e.message); });
  useEffect(() => { load(); }, [status, overdueOnly]);
  async function cancel(b: any) {
    const reason = await ask({
      title: `Cancel bill ${b.billNumber}?`,
      consequence: 'The charge is reversed off the account and the bill stays on the register as cancelled, with this reason on it. A bill that has had money taken against it cannot be cancelled at all: that is an adjustment, so the receipt survives.',
      confirmLabel: 'Cancel the bill', danger: true,
      reason: { label: 'Why', required: true, requiredMessage: 'A cancelled bill needs a reason. One with nothing beside it is the one an auditor asks about.' },
    });
    if (reason == null) return;
    try { await api.waterCancelBill(b.id, { reason }); setFlash('The bill is cancelled and the charge is reversed off the account.'); load(); }
    catch (e: any) { setFlash(e.message, 'fail'); }
  }
  return (
    <Panel title="Water bills" blurb="Every bill raised, what it was raised from, and what is still outstanding on it. A bill holds its own readings and its own figures, copied when it was raised, so it still explains itself after the tariff has changed.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      {confirmNode}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end">
        <div><label className="lg-label">Status</label>
          <select className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any status</option><option value="issued">Issued</option><option value="part_paid">Part paid</option>
            <option value="paid">Paid</option><option value="cancelled">Cancelled</option>
          </select>
        </div>
        <label className="lg-label lg-flex lg-items-center lg-gap-2 lg-mb-3" >
          <input type="checkbox" checked={overdueOnly} onChange={(e) => setOverdueOnly(e.target.checked)} /> Overdue only
        </label>
      </div>
      <DataGrid gridId="water-bills" rows={rows} error={error}
        columns={[
          { key: 'billNumber', label: 'Bill' },
          { key: 'accountNumber', label: 'Account' },
          { key: 'payer', label: 'Payer' },
          { key: 'periodFrom', label: 'Period', render: (r) => `${fmtDate(r.periodFrom)} to ${fmtDate(r.periodTo)}` },
          { key: 'consumptionKl', label: 'Used', align: 'right', render: (r) => kl(r.consumptionKl) },
          { key: 'excessKl', label: 'Excess', align: 'right', render: (r) => kl(r.excessKl) },
          { key: 'total', label: 'Total', align: 'right', render: (r) => fmtMoney(r.total) },
          { key: 'balance', label: 'Outstanding', align: 'right', render: (r) => fmtMoney(r.balance) },
          { key: 'dueDate', label: 'Due', render: (r) => <span className={`${((r.isOverdue)) ? 'lg-water-workspace__span-i4--v1a' : ''}`}>{fmtDate(r.dueDate)}</span> },
          { key: 'status', label: 'Status', render: (r) => chip(BILL_STATUS, r.status) },
        ]}
        onRowClick={(r) => api.waterBill(r.id).then(setOpen).catch((e: any) => setError(e.message))}
        actions={[
          { label: 'Open', onClick: (r) => api.waterBill(r.id).then(setOpen).catch((e: any) => setError(e.message)) },
          { label: 'Print', onClick: (r) => window.open(api.waterBillUrl(r.id), '_blank') },
          { label: 'Download PDF', onClick: (r) => window.open(api.asPdf(api.waterBillUrl(r.id)), '_blank') },
          ...(canBill ? [{ label: 'Cancel', onClick: cancel, danger: true, hide: (r: any) => r.status === 'cancelled' }] : []),
        ]}
        empty={emptyState('No water bills yet.', 'Bills are raised by a billing run over a period of readings, under Billing Runs.')} />
      {open && <BillDetail bill={open} canReceipt={canReceipt} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function BillDetail({ bill, canReceipt, onClose }: { bill: any; canReceipt: boolean; onClose: () => void }) {
  return (
    <Modal title={`Bill ${bill.billNumber}`} width={720} onClose={onClose}
      foot={<>
        <a href={api.asPdf(api.waterBillUrl(bill.id))} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-water-workspace__link-plain">Download PDF</a>
        <button className="lg-btn" onClick={onClose}>Close</button>
      </>}>
      <div className="lg-hint lg-mb-3" >
        Account {bill.accountNumber} · {bill.payer || 'no payer on the assessment'} · {bill.schemeName}
        {bill.address ? ` · ${bill.address}` : ''}
      </div>
      <div className="lg-flex lg-mb-4 lg-water-workspace__box-bordered-rounded">
        {[['Period', `${fmtDate(bill.periodFrom)} to ${fmtDate(bill.periodTo)}`], ['Opening', bill.openingReading ?? ''],
          ['Closing', bill.closingReading ?? ''], ['Used', kl(bill.consumptionKl)], ['Allocation', kl(bill.allocationKl)],
          ['Excess', kl(bill.excessKl)]].map(([l, v]: any) => (
            <div key={l} className="lg-flex-1 lg-p-3 lg-text-center lg-water-workspace__box-rule-right">
              <div className="lg-fs-xs lg-text-muted">{l}</div><div className="lg-fw-600">{v}</div>
            </div>
          ))}
      </div>
      <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last">What</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Quantity</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Rate</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Amount</th></tr></thead>
        <tbody>
          {(bill.lines || []).map((l: any) => (
            <tr key={l.seq}>
              <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{l.description}</td>
              <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{l.quantity != null ? `${l.quantity}${l.unit ? ` ${l.unit}` : ''}` : ''}</td>
              <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{l.rate != null ? fmtMoney(l.rate) : ''}</td>
              <td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(l.amount)}</td>
            </tr>
          ))}
          <tr><td className="lg-fw-700 lg-fs-base lg-water-workspace__cell-rule-bottom-padded" colSpan={3}>Total</td><td className="lg-fw-700 lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(bill.total)}</td></tr>
          <tr><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded" colSpan={3}>Outstanding</td><td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(bill.balance)}</td></tr>
        </tbody>
      </table>
      {canReceipt && bill.balance > 0 && <div className="lg-hint lg-mt-3" >Money is taken on the account rather than on the bill, and is allocated oldest first. Open the account from the Accounts register.</div>}
    </Modal>
  );
}

/* ---- Alerts -------------------------------------------------------------- */
function Alerts({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.waterAlerts().then((r) => { setRows(r); setError(null); }).catch((e: any) => { setRows([]); setError(e.message); });
  useEffect(() => { load(); api.waterSettings().then(setSettings).catch(() => setSettings(null)); }, []);
  async function sweep() {
    try { const r: any = await api.waterRunAlerts(60); setFlash(`${r?.raised || 0} alert${r?.raised === 1 ? '' : 's'} raised over the readings of the last 60 days.`); load(); }
    catch (e: any) { setFlash(e.message, 'fail'); }
  }
  return (
    <Panel title="Consumption alerts" blurb="What the council has told a household about its own water use: over the allocation, well above what this property usually uses, or water flowing continuously in a way that looks like a leak. Each one is sent once per reading.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      {settings && !settings.alertsEnabled && (
        <div className="lg-err lg-water-workspace__box-bg-amber-50-orange-750" role="alert">
          Alerts are switched off, so nothing is being sent. Switch them on under Settings.
          <Explainer summary="Why they arrive switched off">
            Installing a release must never start sending mail to residents, and the high-use factor and the leak
            threshold should be the council&rsquo;s own figures before the first household hears from them.
          </Explainer>
        </div>
      )}
      {canEdit && <div className="lg-mb-3"><button className="lg-btn--ghost" onClick={sweep}>Check the last 60 days of readings</button></div>}
      <DataGrid gridId="water-alerts" rows={rows} error={error}
        columns={[
          { key: 'sentAt', label: 'Sent', render: (r) => fmtDateTime(r.sentAt) },
          { key: 'accountNumber', label: 'Account' },
          { key: 'payer', label: 'Told' },
          { key: 'alertKind', label: 'About', render: (r) => ALERT_KIND[r.alertKind] || r.alertKind },
          { key: 'consumptionKl', label: 'Used', align: 'right', render: (r) => kl(r.consumptionKl) },
          { key: 'thresholdKl', label: 'Compared with', align: 'right', render: (r) => kl(r.thresholdKl) },
        ]}
        empty={emptyState('No consumption alert has been sent.', 'An alert is raised when a reading is validated, if alerts are switched on under Settings and the reading is over the allocation, well above the account\'s own history, or a continuous flow.')} />
    </Panel>
  );
}

/* ---- Arrears and recovery ------------------------------------------------ */
function Arrears({ canRecover }: { canRecover: boolean }) {
  const [aged, setAged] = useState<any>(null);
  const [cand, setCand] = useState<any>(null);
  const [schemes, setSchemes] = useState<any[]>([]);
  const [schemeId, setSchemeId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    api.waterAged(schemeId || undefined).then((r) => { setAged(r); setError(null); }).catch((e: any) => { setAged(null); setError(e.message); });
    if (canRecover) api.waterRecoveryCandidates().then(setCand).catch(() => setCand(null));
  };
  useEffect(() => { load(); }, [schemeId]);
  useEffect(() => { api.waterSchemes().then(setSchemes).catch(() => setSchemes([])); }, []);
  return (
    <Panel title="Arrears and recovery" blurb="What is outstanding, how old it is, and who is a recovery candidate. An account on a payment arrangement is shown held with the arrangement named rather than hidden: the council still needs to see the money is outstanding and that something is in place about it.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      <div className="lg-mb-3"><label className="lg-label">Scheme</label>
        <select className="lg-input lg-water-workspace__select-w280" value={schemeId} onChange={(e) => setSchemeId(e.target.value)}>
          <option value="">Every scheme</option>{schemes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
      {aged && (
        <>
          <div className="lg-flex lg-mb-3 lg-water-workspace__box-bordered-rounded">
            {[['Current', aged.current], ['1 to 30 days', aged.d30], ['31 to 60', aged.d60], ['61 to 90', aged.d90], ['Over 90', aged.d90plus], ['Total', aged.total]].map(([l, v]: any) => (
              <div key={l} className="lg-flex-1 lg-p-3 lg-text-center lg-water-workspace__box-rule-right">
                <div className="lg-fs-xs lg-text-muted">{l}</div><div className="lg-fw-600">{fmtMoney(v)}</div>
              </div>
            ))}
          </div>
          {/* The two halves, and whether they agree. An account balance can hold a
              payment in advance, which is on no bill, so a difference is not
              automatically a defect — it is the figure a finance officer reconciles. */}
          <div className="lg-flex lg-items-center lg-gap-3 lg-fs-base lg-mb-5 lg-water-workspace__box-blue-750">
            <ReconBadge ok={aged.reconciled} />
            <span>
              {aged.reconciled
                ? `What the bills say is outstanding (${fmtMoney(aged.total)}) matches what the accounts say they owe.`
                : `The bills say ${fmtMoney(aged.total)} is outstanding and the accounts say ${fmtMoney(aged.accountBalances)}, a difference of ${fmtMoney(aged.difference)}. A payment in advance sits on an account and on no bill, so this is a figure to reconcile rather than a fault.`}
            </span>
          </div>
          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced">Largest balances</div>
          <table className="lg-w-full lg-collapse lg-mb-5">
            <thead><tr><th className="lg-th--last">Account</th><th className="lg-th--last">Payer</th><th className="lg-th--last">Oldest due</th><th className="lg-text-right lg-th--last lg-water-workspace__head-align-left">Balance</th><th className="lg-th--last">Arrangement</th></tr></thead>
            <tbody>
              {(aged.worst || []).map((w: any) => (
                <tr key={w.id}><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{w.accountNumber}</td><td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{w.payer || ''}</td>
                  <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{w.oldestDue ? fmtDate(w.oldestDue) : ''}</td><td className="lg-fs-base lg-text-right lg-tabular lg-water-workspace__cell-rule-bottom-padded">{fmtMoney(w.balance)}</td>
                  <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded">{w.onArrangement ? 'On an arrangement' : ''}</td></tr>
              ))}
              {!(aged.worst || []).length && <tr><td colSpan={5} className="lg-empty">Nothing is outstanding.</td></tr>}
            </tbody>
          </table>
        </>
      )}
      {canRecover && cand && (
        <>
          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced">
            Recovery candidates <span className="lg-hint lg-fw-400" >more than {cand.afterDays} days past a due date</span>
          </div>
          <DataGrid gridId="water-recovery" rows={cand.candidates} error={null}
            columns={[
              { key: 'accountNumber', label: 'Account' },
              { key: 'payer', label: 'Payer' },
              { key: 'schemeName', label: 'Scheme' },
              { key: 'balance', label: 'Owing', align: 'right', render: (r) => fmtMoney(r.balance) },
              { key: 'oldestDue', label: 'Oldest due', render: (r) => (r.oldestDue ? fmtDate(r.oldestDue) : '') },
              { key: 'daysOverdue', label: 'Days', align: 'right' },
              { key: 'lastStage', label: 'Last step', render: (r) => (r.lastStage ? (STAGES.find(([k]) => k === r.lastStage)?.[1] || r.lastStage) : <span className="lg-empty">none</span>) },
              { key: 'mayEscalate', label: 'Held', render: (r) => (r.mayEscalate ? '' : <span title={r.heldReason || ''}>On an arrangement</span>) },
            ]}
            actions={[{ label: 'Record a step', onClick: (r) => setStep(r) }]}
            empty={emptyState('Nothing is far enough overdue for recovery.', `An account becomes a candidate when a bill has been unpaid for more than ${cand.afterDays} days, which the council sets under Settings.`)} />
        </>
      )}
      {step && <RecoveryDialog candidate={step} onClose={() => setStep(null)} onSaved={(m) => { setStep(null); setFlash(m); load(); }} />}
    </Panel>
  );
}

function RecoveryDialog({ candidate, onClose, onSaved }: { candidate: any; onClose: () => void; onSaved: (msg: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ accountId: candidate.id, stage: 'reminder' });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try {
      const r: any = await api.waterRecordRecovery(f);
      onSaved(r?.held
        ? `Recorded as held: ${r.heldReason || 'the account is on a payment arrangement'}.`
        : 'The recovery step is recorded.');
    } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Recovery on ${candidate.accountNumber}`} width={540} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-hint lg-mb-3" >
        {fmtMoney(candidate.balance)} owing, oldest bill due {candidate.oldestDue ? fmtDate(candidate.oldestDue) : 'unknown'}
        {candidate.daysOverdue ? ` (${candidate.daysOverdue} days)` : ''}.
      </div>
      {!candidate.mayEscalate && (
        <div className="lg-err lg-water-workspace__box-bg-amber-50-orange-750" role="alert">
          {candidate.heldReason} Escalating this account is recorded as held rather than carried out, which is the rule rather
          than a refusal to work: the arrangement is the agreement the council already made.
        </div>
      )}
      <label className="lg-label">The step</label>
      <select className="lg-input" value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })}>
        {STAGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      {f.stage === 'legal' && (
        <div className="lg-hint lg-mt-2" >
          Legal action cannot be recorded without an approval already given: the database refuses a legal step with no approver
          and no time on it, because "the General Manager approved it" is the fact a court asks about. Record Approval sought
          first, then have it decided.
        </div>
      )}
      <div className="lg-mt-3"><label className="lg-label">Note</label>
        <textarea className="lg-input lg-water-workspace__textarea-min-h70" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
    </Modal>
  );
}

/* ---- Schemes and tariffs ------------------------------------------------- */
function Config({ canEdit }: { canEdit: boolean }) {
  const [schemes, setSchemes] = useState<any[]>([]);
  const [tariffs, setTariffs] = useState<any[]>([]);
  const [years, setYears] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [scheme, setScheme] = useState<any | null>(null);
  const [tariff, setTariff] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    api.waterSchemes().then((r) => { setSchemes(r); setError(null); }).catch((e: any) => { setSchemes([]); setError(e.message); });
    api.waterTariffs().then(setTariffs).catch(() => setTariffs([]));
  };
  useEffect(() => {
    load();
    api.waterYears().then(setYears).catch(() => setYears([]));
    api.waterRevenueAccounts().then(setAccounts).catch(() => setAccounts([]));
  }, []);
  /* NOT named `confirm`: a bare `confirm(` in this app is the browser dialog,
     which cannot be validated and which a screen reader never meets, and
     db/staffnavtest.js counts every file that still contains one. */
  async function confirmTariff(t: any) {
    try { await api.waterConfirmTariff(t.id); setFlash(`The ${t.yearCode} tariff for ${t.schemeName} is confirmed and can be billed.`); load(); }
    catch (e: any) { setFlash(e.message, 'fail'); }
  }
  return (
    <Panel title="Schemes and tariffs" blurb="A scheme is a water supply with its own prices and its own billing cycle; a bulk scheme is billed on every kilolitre with no allocation at all. A year's tariff is confirmed before it can be billed, and editing a figure withdraws the confirmation rather than carrying somebody's approval onto numbers they never saw.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced-3">Schemes</div>
      <DataGrid gridId="water-schemes" rows={schemes} error={error}
        columns={[
          { key: 'code', label: 'Code' }, { key: 'name', label: 'Name' },
          { key: 'isBulk', label: 'Bulk', render: (r) => (r.isBulk ? 'Bulk supply' : '') },
          { key: 'billingCycle', label: 'Cycle', render: (r) => (CYCLES.find(([k]) => k === r.billingCycle)?.[1] || r.billingCycle) },
          { key: 'fund', label: 'Fund', render: (r) => (FUNDS.find(([k]) => k === r.fund)?.[1] || r.fund) },
          { key: 'accounts', label: 'Accounts', align: 'right' },
          { key: 'isActive', label: 'Active', render: (r) => (r.isActive ? 'Yes' : 'No') },
        ]}
        onCreate={canEdit ? () => setScheme({ billingCycle: 'quarterly', fund: 'water', isActive: true }) : undefined} createLabel="New scheme"
        actions={canEdit ? [{ label: 'Edit', onClick: (r) => setScheme(r) }] : undefined}
        empty={emptyState('No water scheme yet.', 'A scheme is the supply a council prices and bills as one thing: the town supply, a village scheme, a bulk arrangement with a neighbouring council.')} />

      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced-4">Tariffs</div>
      <DataGrid gridId="water-tariffs" rows={tariffs} error={null}
        columns={[
          { key: 'yearCode', label: 'Year' }, { key: 'schemeName', label: 'Scheme' },
          { key: 'accessCharge', label: 'Access charge', align: 'right', render: (r) => fmtMoney(r.accessCharge) },
          { key: 'allocationKl', label: 'Allocation', align: 'right', render: (r) => (r.isBulk ? 'none (bulk)' : kl(r.allocationKl)) },
          { key: 'excessRate', label: 'Excess rate', align: 'right', render: (r) => (r.tiers?.length ? `${r.tiers.length} tiers` : `${fmtMoney(r.excessRate)} / kL`) },
          { key: 'revenueAccountCode', label: 'Revenue account', render: (r) => (r.revenueAccountCode ? `${r.revenueAccountCode} ${r.revenueAccountName}` : <span className="lg-empty">not set</span>) },
          { key: 'confirmedAt', label: 'Confirmed', render: (r) => (r.confirmedAt ? <span>{fmtDate(r.confirmedAt)}{r.confirmedBy ? <div className="lg-hint">{r.confirmedBy}</div> : null}</span> : <StatusChip label="Not confirmed" color="var(--lg-red-550)" />) },
        ]}
        onCreate={canEdit ? () => setTariff({ tiers: [] }) : undefined} createLabel="New tariff"
        actions={canEdit ? [
          { label: 'Edit', onClick: (r) => setTariff(r) },
          { label: 'Confirm', onClick: confirmTariff, hide: (r) => !!r.confirmedAt },
        ] : undefined}
        empty={emptyState('No tariff set yet.', 'A tariff is one scheme for one financial year: the access charge per cycle, the year\'s allocation, what the excess costs, and where the income posts. A billing run refuses until it is confirmed.')} />

      {scheme && <SchemeEditor scheme={scheme} onClose={() => setScheme(null)} onSaved={() => { setScheme(null); load(); }} />}
      {tariff && <TariffEditor tariff={tariff} schemes={schemes} years={years} accounts={accounts}
        onClose={() => setTariff(null)} onSaved={() => { setTariff(null); load(); }} />}
    </Panel>
  );
}

function SchemeEditor({ scheme, onClose, onSaved }: { scheme: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...scheme });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.waterSaveScheme(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={scheme.id ? `Scheme ${scheme.code}` : 'New water scheme'} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3">
        <div><label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'Code', f.code)} className="lg-input lg-water-workspace__input-w140" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
          <div className="lg-hint">Appears on the bill and in the state return.</div>
        </div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div><label className="lg-label">Billing cycle</label>
          <select className="lg-input" value={f.billingCycle || 'quarterly'} onChange={(e) => setF({ ...f, billingCycle: e.target.value })}>
            {CYCLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div><label className="lg-label">Fund</label>
          <select className="lg-input" value={f.fund || 'water'} onChange={(e) => setF({ ...f, fund: e.target.value })}>
            {FUNDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <div className="lg-hint">Where a billing run's journal posts.</div>
        </div>
      </div>
      <label className="lg-label lg-flex lg-items-center lg-gap-2 lg-mt-3" >
        <input type="checkbox" checked={!!f.isBulk} onChange={(e) => setF({ ...f, isBulk: e.target.checked })} /> Bulk supply
      </label>
      <div className="lg-hint">A bulk scheme has no allocation: every kilolitre is charged. That changes the arithmetic rather than the price, so it belongs on the scheme and not on each account.</div>
      <label className="lg-label lg-flex lg-items-center lg-gap-2 lg-mt-3" >
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active
      </label>
      <div className="lg-mt-3"><label className="lg-label">Notes</label><textarea className="lg-input lg-water-workspace__textarea-min-h60" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
    </Modal>
  );
}

function TariffEditor({ tariff, schemes, years, accounts, onClose, onSaved }:
{ tariff: any; schemes: any[]; years: any[]; accounts: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...tariff, tiers: (tariff.tiers || []).map((t: any) => ({ ...t })) });
  const [err, setErr] = useState<string | null>(null);
  const setTier = (i: number, patch: any) => setF({ ...f, tiers: f.tiers.map((t: any, j: number) => (i === j ? { ...t, ...patch } : t)) });
  async function save() { try { await api.waterSaveTariff(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={tariff.id ? `${tariff.yearCode} tariff for ${tariff.schemeName}` : 'New tariff'} width={680} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {tariff.confirmedAt && (
        <div className="lg-err lg-water-workspace__box-bg-amber-50-orange-750" role="alert">
          This tariff is confirmed. Saving a change withdraws the confirmation, because the confirmation is a statement about
          particular figures and must not be carried forward onto numbers nobody approved. It will need confirming again before
          the next billing run.
        </div>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('schemeId')}>Scheme<RequiredMark /></label>
          <select {...form.require('schemeId', 'Scheme', f.schemeId)} className="lg-input" value={f.schemeId || ''} disabled={!!tariff.id} onChange={(e) => setF({ ...f, schemeId: e.target.value })}>
            <option value="">Choose a scheme…</option>{schemes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('financialYearId')}>Financial year<RequiredMark /></label>
          <select {...form.require('financialYearId', 'Financial year', f.financialYearId)} className="lg-input" value={f.financialYearId || ''} disabled={!!tariff.id} onChange={(e) => setF({ ...f, financialYearId: e.target.value })}>
            <option value="">Choose a year…</option>{years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div><label className="lg-label">Access charge per cycle</label><input className="lg-input lg-water-workspace__input-w130" value={f.accessCharge ?? ''} onChange={(e) => setF({ ...f, accessCharge: Number(e.target.value) })} /></div>
        <div><label className="lg-label">Allocation for the year (kL)</label><input className="lg-input lg-water-workspace__input-w150" value={f.allocationKl ?? ''} onChange={(e) => setF({ ...f, allocationKl: Number(e.target.value) })} />
          <div className="lg-hint">Pro-rated to each billing period. Ignored on a bulk scheme.</div>
        </div>
        <div><label className="lg-label">Flat excess rate per kL</label><input className="lg-input lg-water-workspace__input-w130" value={f.excessRate ?? ''} onChange={(e) => setF({ ...f, excessRate: Number(e.target.value) })} />
          <div className="lg-hint">Used when there are no tiers.</div>
        </div>
      </div>
      <div className="lg-mt-3"><label className="lg-label">Revenue account</label>
        <select className="lg-input" value={f.revenueAccountId || ''} onChange={(e) => setF({ ...f, revenueAccountId: e.target.value })}>
          <option value="">Not set</option>
          {accounts.map((a: any) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
        </select>
        <div className="lg-hint">Confirmation refuses without one: a tariff with no account behind it bills into nothing.</div>
      </div>

      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced-5">Tiers</div>
      <div className="lg-hint lg-mb-2" >
        A tiered tariff charges more per kilolitre the more is used, and the bill shows one line per tier so a household can check
        it. Leave this empty to use the flat rate. Only the last tier may be open ended.
      </div>
      <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last">From (kL)</th><th className="lg-th--last">To (kL)</th><th className="lg-th--last">Rate per kL</th><th className="lg-th--last" /></tr></thead>
        <tbody>
          {f.tiers.map((t: any, i: number) => (
            <tr key={i}>
              <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded"><input className="lg-input lg-mb-0 lg-water-workspace__input-w100" value={t.fromKl ?? ''} onChange={(e) => setTier(i, { fromKl: Number(e.target.value) })} /></td>
              <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded"><input className="lg-input lg-mb-0 lg-water-workspace__input-w100" value={t.toKl ?? ''} placeholder="and above" onChange={(e) => setTier(i, { toKl: e.target.value === '' ? null : Number(e.target.value) })} /></td>
              <td className="lg-fs-base lg-water-workspace__cell-rule-bottom-padded"><input className="lg-input lg-mb-0 lg-water-workspace__input-w110" value={t.ratePerKl ?? ''} onChange={(e) => setTier(i, { ratePerKl: Number(e.target.value) })} /></td>
              <td className="lg-text-right lg-fs-base lg-water-workspace__cell-rule-bottom-padded"><button className="lg-btn--sm" onClick={() => setF({ ...f, tiers: f.tiers.filter((_: any, j: number) => j !== i) })}>Remove</button></td>
            </tr>
          ))}
          {!f.tiers.length && <tr><td colSpan={4} className="lg-empty">No tiers: the flat excess rate above is charged on every kilolitre over the allocation.</td></tr>}
        </tbody>
      </table>
      <div className="lg-mt-2">
        <button className="lg-btn--sm" onClick={() => setF({ ...f, tiers: [...f.tiers, { seq: f.tiers.length + 1, fromKl: f.tiers.length ? (f.tiers[f.tiers.length - 1].toKl ?? 0) : 0, toKl: null, ratePerKl: 0 }] })}>Add a tier</button>
      </div>
    </Modal>
  );
}

/* ---- Settings ------------------------------------------------------------ */
function Settings({ canEdit }: { canEdit: boolean }) {
  const [f, setF] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const { setFlash, flashRegion } = useFlash();
  useEffect(() => {
    api.waterSettings().then((r) => { setF(r); setError(null); }).catch((e: any) => { setF(null); setError(e.message); });
    api.waterYears().then(setYears).catch(() => setYears([]));
  }, []);
  async function save() {
    try { await api.waterSaveSettings(f); setFlash('Saved.'); } catch (e: any) { setFlash(e.message, 'fail'); }
  }
  return (
    <Panel title="Water settings" blurb="The figures a council tunes rather than resolves each year: what counts as high use, what looks like a leak, how long an unpaid bill waits before it is a recovery candidate, and the identity the state return is lodged under.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      {!f ? (error ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-water-workspace__box-max-w620">
          <label className="lg-label lg-flex lg-items-center lg-gap-2 lg-mb-1" >
            <input type="checkbox" disabled={!canEdit} checked={!!f.alertsEnabled} onChange={(e) => setF({ ...f, alertsEnabled: e.target.checked })} /> Send consumption alerts
          </label>
          <div className="lg-hint lg-mb-4" >
            Off on arrival, on purpose: installing a release must never start sending mail to residents. Switch it on once the two
            figures below are the council's own.
          </div>
          <div className="lg-flex lg-gap-3">
            <div><label className="lg-label">High use is this many times usual</label>
              <input className="lg-input lg-water-workspace__input-w110" disabled={!canEdit} value={f.highConsumptionFactor ?? ''} onChange={(e) => setF({ ...f, highConsumptionFactor: Number(e.target.value) })} />
              <div className="lg-hint">Compared with this account's own average daily use. Must be more than 1: at 1, every reading above average is an alert.</div>
            </div>
            <div><label className="lg-label">A leak flows at least this many kL a day</label>
              <input className="lg-input lg-water-workspace__input-w110" disabled={!canEdit} value={f.leakMinKlPerDay ?? ''} onChange={(e) => setF({ ...f, leakMinKlPerDay: Number(e.target.value) })} />
              <div className="lg-hint">Continuous flow for the whole of a reading period.</div>
            </div>
          </div>
          <div className="lg-flex lg-gap-3 lg-mt-4">
            <div><label className="lg-label">Hold a reading over this many kL for review</label>
              <input className="lg-input lg-water-workspace__input-w110" disabled={!canEdit} value={f.validateMaxKl ?? ''} onChange={(e) => setF({ ...f, validateMaxKl: Number(e.target.value) })} />
              <div className="lg-hint">A reading jumping further than this is an exception rather than a bill.</div>
            </div>
            <div><label className="lg-label">Recovery candidate after this many days</label>
              <input className="lg-input lg-water-workspace__input-w110" disabled={!canEdit} value={f.recoveryAfterDays ?? ''} onChange={(e) => setF({ ...f, recoveryAfterDays: Number(e.target.value) })} />
            </div>
          </div>
          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-water-workspace__box-spaced-4">The state return</div>
          <div className="lg-hint lg-mb-2" >
            The NSW Water Supply and Sewerage Performance Monitoring return (SWIM), built from the registers. This is the identity
            it is lodged under.
          </div>
          <div className="lg-flex lg-gap-3">
            <div><label className="lg-label">Utility code</label><input className="lg-input lg-water-workspace__input-w140" disabled={!canEdit} value={f.swimUtilityCode || ''} onChange={(e) => setF({ ...f, swimUtilityCode: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label">Contact</label><input className="lg-input" disabled={!canEdit} value={f.swimContactName || ''} onChange={(e) => setF({ ...f, swimContactName: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label">Contact email</label><input className="lg-input" disabled={!canEdit} value={f.swimContactEmail || ''} onChange={(e) => setF({ ...f, swimContactEmail: e.target.value })} /></div>
          </div>
          <div className="lg-flex lg-gap-3 lg-mt-4 lg-items-end">
            <div><label className="lg-label">Year to extract</label>
              <select className="lg-input lg-water-workspace__select-w200" value={yearId} onChange={(e) => setYearId(e.target.value)}>
                <option value="">Current year</option>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}
              </select>
            </div>
            <a href={api.waterSwimUrl(yearId || undefined)} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-water-workspace__link-plain">Download the SWIM extract</a>
          </div>
          {canEdit && <div className="lg-mt-5"><button className="lg-btn" onClick={save}>Save settings</button></div>}
        </div>
      )}
    </Panel>
  );
}
