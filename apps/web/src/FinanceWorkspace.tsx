import { useEffect, useId, useState, useContext } from 'react';
import { AccountCode4, splitAccount } from './AccountCode4';
import { Drawer } from './Drawer';
import { GlProjectsPanel } from './GlProjects';
import { BudgetPrepPanel, MyBudgetPanel, LtfpPanel } from './BudgetPrep';
import { StatutoryReportsPanel, FinanceDashboardsPanel } from './StatutoryReports';
import { LedgerHistoryPanel } from './LegacyArchive';
import { api, finJournalCategories, openJournalConfirmation } from './api';
import { useDialog, useDialogForm, RequiredMark } from './Dialog';
import { PURPLE, MUT, fmtDate, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { screenName, screenNav } from './Modules';
import { ScreenTitleBar, moduleHeader, ScreenNav } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { PeriodClose, ModuleCloseRules, ReconciliationsPanel, GstExceptionsPanel, FbtPanel, LedgerExportsPanel } from './ClosingPanels';
import { DataGrid, emptyState, EmptyStateLink } from './DataGrid';
import { ReportViewer } from './ReportViewer';
import { InvestmentRegister, BorrowingsRegister } from './TreasuryPanels';
import { LoansAndLeasesPanel } from './TreasuryExtras';
import { FundsPanel } from './BudgetFundPanels';
import { BudgetActualView, QuarterlyReviewsHub } from './BudgetWorkbench';
import { FinancialYearSetup, AccountPartsSetup, TrackingSetup, TrackingFields, TrackingEnquiry, useSegmentNames } from './GlSetup';
import { GrantsRegister, ReservesRegister } from './GrantReservePanels';
import { GrantsExtrasPanel } from './GrantsExtras';
import { BankFilesPanel } from './BankFilesPanel';
import { ReservesExtrasPanel } from './ReservesExtras';
import { StatutorySchedules } from './StatutorySchedulePanels';
import { KpiTiles, DashCard, type KpiTile } from './DashKit';
import { FileDocuments } from './FileDocuments';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

export const FINANCE_TABS: Array<{ key: string; label: string }> = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'accounts', label: 'Chart of Accounts' },
  { key: 'journal', label: 'Journal Entry' },
  { key: 'journals', label: 'Journals' },
  { key: 'standing', label: 'Standing Journals' },
  { key: 'batch', label: 'Batch Import' },
  { key: 'commitments', label: 'Commitments' },
  { key: 'enquiry', label: 'GL Enquiry' },
  { key: 'trial', label: 'Trial Balance' },
  { key: 'statements', label: 'Financial Statements' },
  { key: 'annual', label: 'Annual Statements (GPFS)' },
  { key: 'schedules', label: 'Permissible Income & SPFS' },
  { key: 'budget', label: 'Budget vs Actual' },
  /* Build 52: "Budgets" (an annual figure per account typed straight into the
     ledger budget) is gone: it was a second way to set a budget that bypassed
     the versions, the four parts and the reviews. Budget Preparation sets the
     budget and Push into the ledger writes it; an old link to it opens there. */
  { key: 'budgetprep', label: 'Budget Preparation' },
  { key: 'mybudget', label: 'My Budgets' },
  { key: 'ltfp', label: 'Long Term Financial Plan' },
  { key: 'qbrs', label: 'Quarterly Review (QBRS)' },
  { key: 'funds', label: 'Funds' },
  { key: 'byfunction', label: 'Income by Function' },
  { key: 'costcentres', label: 'Cost Centres' },
  { key: 'projects', label: 'Projects and Sub Projects' },
  { key: 'bankrec', label: 'Bank Reconciliation' },
  { key: 'investments', label: 'Investment Register' },
  { key: 'borrowings', label: 'Loans & Borrowings' },
  { key: 'grants', label: 'Grants Register' },
  { key: 'reserves', label: 'Restricted Reserves' },
  { key: 'bas', label: 'BAS / GST' },
  { key: 'tpar', label: 'TPAR' },
  { key: 'periods', label: 'Fiscal Periods' },
  { key: 'finsettings', label: 'Account Number Parts' },
  { key: 'tracking', label: 'Tracking Categories' },
  { key: 'reconciliations', label: 'Reconciliations' },
  { key: 'gstexceptions', label: 'GST Exceptions' },
  { key: 'fbt', label: 'Fringe Benefits Tax' },
  { key: 'ledgerexports', label: 'Exports for Another System' },
  { key: 'integrity', label: 'Ledger Integrity' },
  { key: 'close', label: 'Year-End Close' },
  { key: 'controls', label: 'Finance Controls' },
  { key: 'reports', label: 'Reports' },
  { key: 'statutory', label: 'Statutory & Council Reports' },
  { key: 'dashboards', label: 'My Finance Dashboards' },
  { key: 'ledgerhistory', label: 'Ledger History (old system)' },
];

/* Build 52 (Changes v15): the Financials menu's folders. A tab not named here is
   in General Ledger. The menu and the title bar both read this. */
export const FINANCE_FOLDERS: Record<string, string[]> = {
  'Budgeting': ['budgetprep', 'budget', 'mybudget', 'qbrs', 'ltfp'],
  'Financial Statements': ['statements', 'annual', 'schedules', 'trial', 'bas', 'gstexceptions', 'tpar', 'fbt', 'byfunction', 'statutory'],
  'GL Setup': ['accounts', 'costcentres', 'projects', 'periods', 'controls', 'finsettings', 'tracking', 'funds'],
};
export const financeFolderOf = (key: string) => Object.entries(FINANCE_FOLDERS).find(([, ks]) => ks.includes(key))?.[0] || 'General Ledger';

/** General Ledger — renders the function selected from the left-hand menu. */
/* canCoa is finance.coa (the chart of accounts and cost centres, WP04.01);
   canAdmin is finance.admin (periods, year-end close and the finance controls,
   WP04.03). Both are separate from canEdit, which every accounts officer has. */
export function FinanceWorkspace({ tab = 'dashboard', canEdit = true, canCoa = false, canAdmin = false, canBudgetApprove = false }: { tab?: string; canEdit?: boolean; canCoa?: boolean; canAdmin?: boolean; canBudgetApprove?: boolean }) {
  const [t, setT] = useState(tab);
  const label = t === 'budgets' ? 'Budget Preparation' : FINANCE_TABS.find((x) => x.key === t)?.label || 'General Ledger';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Financials', `${financeFolderOf(t === 'budgets' ? 'budgetprep' : t)} · ${label}`)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard go={setT} />}
        {t === 'accounts' && <ChartOfAccounts canEdit={canCoa} />}
        {t === 'journal' && <JournalEntry canEdit={canEdit} />}
        {/* The journal register's empty state names Journal Entry, a tab of this
            same screen, so it is handed the tab setter. It is offered only with
            `canEdit`: keying an adjustment POSTS to the ledger, and an officer
            with finance.view alone would arrive at a form that cannot save. */}
        {t === 'journals' && <Journals canEdit={canEdit} onGoJournalEntry={canEdit ? () => setT('journal') : null} />}
        {t === 'standing' && <StandingJournals canEdit={canEdit} />}
        {t === 'batch' && <BatchImport canEdit={canEdit} />}
        {t === 'commitments' && <Commitments canEdit={canEdit} />}
        {t === 'enquiry' && <GLEnquiry />}
        {t === 'trial' && <TrialBalance />}
        {t === 'statements' && <Statements />}
        {t === 'annual' && <AnnualStatements />}
        {t === 'budget' && <BudgetVsActual />}
        {(t === 'budgetprep' || t === 'budgets') && <BudgetPrepPanel canEdit={canEdit} canApprove={canBudgetApprove} />}
        {t === 'mybudget' && <MyBudgetPanel />}
        {t === 'ltfp' && <LtfpPanel canEdit={canEdit} canApprove={canBudgetApprove} />}
        {t === 'statutory' && <StatutoryReportsPanel canEdit={canEdit} />}
        {t === 'ledgerhistory' && <LedgerHistoryPanel />}
        {t === 'dashboards' && <FinanceDashboardsPanel />}
        {t === 'investments' && <InvestmentRegister canEdit={canEdit} />}
        {t === 'borrowings' && <><BorrowingsRegister canEdit={canEdit} /><LoansAndLeasesPanel canEdit={canEdit} /></>}
        {t === 'qbrs' && <QuarterlyReviewsHub onOpenBudget={() => setT('budgetprep')} />}
        {t === 'funds' && <FundsPanel />}
        {t === 'grants' && <><GrantsRegister canEdit={canEdit} /><GrantsExtrasPanel canEdit={canEdit} /></>}
        {t === 'reserves' && <><ReservesRegister canEdit={canEdit} /><ReservesExtrasPanel canEdit={canEdit} /></>}
        {t === 'schedules' && <StatutorySchedules />}
        {t === 'integrity' && <LedgerIntegrity />}
        {t === 'byfunction' && <ByFunction />}
        {t === 'costcentres' && <CostCentres canEdit={canCoa} />}
        {t === 'projects' && <GlProjectsPanel canEdit={canCoa} />}
        {t === 'bankrec' && <BankReconciliation canEdit={canEdit} />}
        {t === 'bas' && <BasWorksheet />}
        {t === 'tpar' && <Tpar />}
        {t === 'periods' && <FiscalPeriods canEdit={canAdmin} />}
        {t === 'finsettings' && <AccountPartsSetup canEdit={canAdmin} />}
        {t === 'tracking' && <TrackingSetup canEdit={canCoa} />}
        {t === 'reconciliations' && <ReconciliationsPanel canEdit={canEdit} canAdmin={canAdmin} />}
        {t === 'gstexceptions' && <GstExceptionsPanel />}
        {t === 'fbt' && <FbtPanel canEdit={canEdit} />}
        {t === 'ledgerexports' && <LedgerExportsPanel />}
        {t === 'close' && <YearEndClose canEdit={canAdmin} />}
        {t === 'controls' && <FinanceControls canAdmin={canAdmin} />}
        {t === 'reports' && <Reports />}
      </div>
    </div>
  );
}

/* "Does the trial balance balance?" — the same boolean question ReconBadge
 * answers for a subledger, in this screen's words. Its own radius 12, its own
 * #256029 and its own #a03 are gone. */
const badge = (ok: boolean) => <StatusChip label={ok ? '✓ Balanced' : '✗ Out of balance'} tone={ok ? 'good' : 'bad'} />;
// The register headers below use the canonical header class (lg-th--last, the
// old S.thLastInHeader in ui.ts) rather than a local copy of it: this file
// draws the General Ledger's nav-level registers.

// ---- Dashboard --------------------------------------------------------------
function Dashboard({ go }: { go: (t: string) => void }) {
  const [s, setS] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.finSummary().then(setS).catch((e) => setError(e.message)); }, []);
  const tiles: KpiTile[] = s ? [
    { label: 'Financial year', value: s.yearCode || '—', context: `${s.accounts} accounts · ${s.journals} journals`, onClick: () => go('journals'), drill: { measure: 'finance.journals' } },
    { label: 'Operating result', value: fmtMoney(s.netResult), severity: s.netResult >= 0 ? 'good' : 'crit', context: `${fmtMoney(s.totalIncome)} income − ${fmtMoney(s.totalExpenses)} expenses`, onClick: () => go('statements'), drill: { measure: 'finance.result' } },
    { label: 'Total assets', value: fmtMoney(s.totalAssets), onClick: () => go('statements'), drill: { measure: 'finance.balance', params: { type: 'asset' } } },
    { label: 'Net equity', value: fmtMoney(s.totalEquity), context: `liabilities ${fmtMoney(s.totalLiabilities)}`, onClick: () => go('statements') },
  ] : [];
  return (
    <Panel title="General Ledger dashboard" blurb="A live snapshot of the council's ledger. Every subledger — rates today, receivables and payables next — posts balanced journals here, so the books always add up.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {!s ? <div className="lg-empty">Loading…</div> : (
        <>
          <KpiTiles items={tiles} />
          <DashCard title="Ledger integrity" sub="live balance checks">
            <div className="lg-flex lg-gap-7 lg-wrap">
              {/* These two open the trial balance and the statements, and the
                  click was the only way to do it: a <div onClick> cannot be
                  reached or operated from a keyboard (WCAG 2.1.1). Real buttons,
                  styled flush so nothing changes on screen. */}
              <button type="button" onClick={() => go('trial')} className="lg-p-0 lg-flex lg-items-center lg-gap-3 lg-pointer lg-fs-base lg-finance-workspace__dashboard-btn">Trial balance {badge(s.trialBalanced)}</button>
              <button type="button" onClick={() => go('statements')} className="lg-p-0 lg-flex lg-items-center lg-gap-3 lg-pointer lg-fs-base lg-finance-workspace__dashboard-btn">Balance sheet {badge(s.balanceSheetBalanced)}</button>
            </div>
          </DashCard>
        </>
      )}
    </Panel>
  );
}

// ---- Chart of Accounts ------------------------------------------------------
function ChartOfAccounts({ canEdit }: { canEdit: boolean }) {
  /* "Administration, Set Up Your Council" is now a control, on the three empty
     states that name it. The name comes from the module table (so this is not a
     fourth place a screen name is written down) and the navigation from
     ScreenNav.openScreen, which hands back null where this officer does not hold
     `migration.run` — and EmptyStateLink then draws the words with no button,
     because a button that 403s is worse than a true sentence. */
  const nav = useContext(ScreenNav);
  const setupLabel = screenName('Administration', 'Set Up Your Council');
  const goSetup = nav.openScreen(screenNav('Administration', setupLabel) || 'setup');
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  /* The register's OWN load failure, kept apart from `error` (which also carries
     the write and picker failures on this screen). A grid that is handed a
     catch-all says "the register could not be read" when what actually failed
     was a save. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.finAccounts().then((r) => { setRows(r); setLoadErr(null); }).catch((e) => { setRows([]); setLoadErr(e.message); });
  useEffect(() => { load(); }, []);
  const typeColor: any = { asset: 'var(--lg-blue-500-4)', liability: 'var(--lg-danger)', equity: 'var(--lg-teal-800)', income: 'var(--lg-green-750)', expense: 'var(--lg-orange-700-8)' };
  return (
    <Panel title="Chart of accounts" blurb="The council's list of ledger accounts, grouped by type. Control accounts (marked ●) are the ones subledgers post to — rates debtors, creditors, and so on.">
      {(error || loadErr) && <div className="lg-err" role="alert">{error || loadErr}</div>}
      {flashRegion}
      <DataGrid gridId="fin-accounts" rows={rows} error={loadErr}
        columns={[
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'accountType', label: 'Type', render: (a: any) => <span className="lg-capitalize lg-finance-workspace__span-i1" style={cssVars({ '--lg-finance-workspace-i1-color': cssPx(typeColor[a.accountType] || 'var(--lg-grey-650)') })}>{a.accountType}</span> },
          { key: 'normalSide', label: 'Normal side', render: (a: any) => <span className="lg-capitalize">{a.normalSide}</span> },
          { key: 'isControl', label: 'Control', value: (a: any) => a.isControl ? 'Control' : '', render: (a: any) => a.isControl ? '●' : '' },
          // The register has to show which accounts have been retired, or an
          // officer has no way of telling that the Active switch took effect
          // short of opening every account. The cell prints the word rather
          // than leaving an inactive account blank, so it reads the same to
          // someone using a screen reader as it does on the page.
          { key: 'isActive', label: 'Active', value: (a: any) => a.isActive === false ? 'Inactive' : 'Active', render: (a: any) => a.isActive === false ? 'Inactive' : 'Active' },
        ]}
        onCreate={canEdit ? () => setEdit({ accountType: 'expense' }) : undefined} createLabel="New account"
        actions={canEdit ? [{ label: 'Edit', onClick: (a: any) => setEdit(a) }] : undefined}
        onRowClick={canEdit ? (a: any) => setEdit(a) : undefined} empty={emptyState('No general ledger accounts yet.', <>An account is one line of the chart of accounts. Load the council&rsquo;s existing chart under Administration, <EmptyStateLink onGo={goSetup} label={`Open ${setupLabel}`}>{setupLabel}</EmptyStateLink>, or add them here one at a time.</>)} />
      {edit && <AccountEditor account={edit} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); setFlash(m); load(); }} onError={setError} />}
    </Panel>
  );
}
function AccountEditor({ account, onClose, onSaved, onError }: { account: any; onClose: () => void; onSaved: (message: string) => void; onError: (m: string) => void }) {
  const [f, setF] = useState<any>({ ...account });
  // The save route reads dto.isActive and counts anything that is not exactly
  // false as active, so a new account is active without being asked and an
  // existing one keeps whatever it had. Reading it through one boolean here
  // keeps the checkbox and what gets posted saying the same thing.
  const active = f.isActive !== false;
  // A retired account can still be carrying money, and deactivating does not
  // move it. Read the balance when the editor opens so the officer is told
  // that, rather than switching the account off in the belief that the
  // balance goes with it and finding it on the trial balance afterwards.
  const [closingBalance, setClosingBalance] = useState<number | null>(null);
  useEffect(() => {
    if (!account.id) { setClosingBalance(null); return; }
    api.finAccountTx(account.id).then((d: { closingBalance?: number }) => setClosingBalance(Number(d?.closingBalance) || 0)).catch(() => setClosingBalance(null));
  }, [account.id]);
  const holdsBalance = closingBalance !== null && Math.abs(closingBalance) >= 0.005;
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  /* The shared dialog form contract. A refusal used to be handed to `onError`,
     which paints it on the PANEL BEHIND this dialog — covered by the overlay and
     taken out of the accessibility tree by `useDialog`, so the officer was told
     nothing at all and the dialog simply appeared to do nothing. It is said in
     the dialog now, in a region that was already there, and marked on the field
     it is about. See Dialog.tsx. */
  const form = useDialogForm();
  /* The two hand-written "is it empty?" checks that were here are `require()`
     calls in the markup below now, so the Save button names the missing field,
     the form carries a legend, and the line beside the button says what is still
     needed BEFORE it is pressed rather than only after. See Dialog.tsx. */
  async function save() {
    try {
      await api.finSaveAccount({ ...f, isActive: active });
      onSaved(`${f.code} ${f.name} saved. ${active ? 'The account is active and can be used on new journal lines.' : 'The account is inactive: it is no longer offered on new journal lines, and everything already posted to it is unchanged.'}`);
    } catch (e: any) {
      const m = e.message || String(e);
      const t = m.toLowerCase();
      form.fail(m, ...(t.includes('code') ? ['code'] : t.includes('name') ? ['name'] : []));
      onError(m);
    }
  }
  return (
    <Drawer title={account.id ? 'Edit account' : 'New account'} onClose={onClose}>
        {form.banner}
        {form.requiredLegend}
        <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
        <input {...form.require('code', 'Code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="e.g. 5700" />
        <div className="lg-finance-workspace__account-editor-spacer" />
        <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
        <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Insurance Expense" />
        <div className="lg-finance-workspace__account-editor-spacer" />
        <label className="lg-label" htmlFor={`${titleId}-type`}>Type</label>
        <select id={`${titleId}-type`} {...form.field('accountType')} className="lg-input" value={f.accountType || 'expense'} onChange={(e) => setF({ ...f, accountType: e.target.value })}>
          {['asset', 'liability', 'equity', 'income', 'expense'].map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}
        </select>
        <div className="lg-finance-workspace__account-editor-spacer" />
        <label className="lg-label" htmlFor={`${titleId}-fund`}>Fund</label>
        <select id={`${titleId}-fund`} className="lg-input" value={f.fund || ''} onChange={(e) => setF({ ...f, fund: e.target.value || null })}>
          <option value="">Not set (the journal&rsquo;s fund)</option>
          <option value="general">General Fund</option><option value="water">Water Fund</option><option value="sewer">Sewer Fund</option><option value="dwm">Domestic Waste Fund</option>
        </select>
        <div className="lg-hint">A journal with lines in two funds is balanced through the interfund accounts set under Funds, so each fund still balances on its own.</div>
        <div className="lg-finance-workspace__account-editor-spacer" />
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.isControl} onChange={(e) => setF({ ...f, isControl: e.target.checked })} /> Control account (a subledger posts to it)</label>
        <div className="lg-finance-workspace__account-editor-spacer" />
        {/* Switching an account off is how a council retires one, and it is the
            only thing that can be done to an account that has been posted to:
            deleting is refused once there are entries. The sentence under the
            box has to say what it does, because "Active" on its own does not,
            and it is described to the box so a screen reader reads it with the
            control rather than only if the user happens past it. */}
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">
          <input type="checkbox" checked={active} aria-describedby="account-active-help" onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active
        </label>
        <div id="account-active-help" className="lg-hint">
          Clear this to retire the account. It stops being offered on new journal lines and drops out of budget entry and the quarterly review. Nothing is deleted: every posted entry stays where it is, and the account still appears in the trial balance, the statements and GL enquiry.
        </div>
        {!active && holdsBalance && (
          <div className="lg-banner lg-mt-2 lg-mb-0 lg-finance-workspace__account-editor-panel-2" role="status">
            Warning: this account still holds {fmtMoney(closingBalance as number)}. Retiring it does not move the money, so that balance keeps showing on the trial balance and the statements until a journal clears it.
          </div>
        )}
        <div className="lg-flex lg-justify-end lg-items-center lg-gap-3 lg-mt-5">
          {form.whyDisabled}
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
          <button {...form.saveButton(save)} className="lg-btn">Save</button>
        </div>
      </Drawer>
  );
}

// ---- Journal Entry ----------------------------------------------------------
/** Build 50: a journal line's four parts, as the journal API takes them. */
function codeLine(l: any) {
  if (!l.accountString) return l;
  const [cc, acct, proj, sub] = splitAccount(l.accountString);
  return { ...l, accountCode: acct, costCentreCode: cc || undefined, projectCode: proj && proj !== '0000' ? proj : undefined, subProjectCode: sub && sub !== '0000' ? sub : undefined };
}
function JournalEntry({ canEdit }: { canEdit: boolean }) {
  const segN = useSegmentNames();
  const [accounts, setAccounts] = useState<any[]>([]);
  const [costCentres, setCostCentres] = useState<any[]>([]);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [narration, setNarration] = useState('');
  /* WP03.03: one journal process; the category is a field in it. */
  const [category, setCategory] = useState('general');
  const [categories, setCategories] = useState<any[]>([]);
  const [reverseAccrual, setReverseAccrual] = useState(false);
  const [reverseDate, setReverseDate] = useState('');
  const [lines, setLines] = useState<any[]>([{ accountCode: '', debit: '', credit: '', narration: '', costCentreCode: '' }, { accountCode: '', debit: '', credit: '', narration: '', costCentreCode: '' }]);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Retired accounts are left out of the picker. Posting does not itself check
  // whether an account is active, so if the list still offered one, switching
  // an account off would change nothing an officer could see and the ledger
  // would keep gaining entries on an account the council has closed.
  /* Swallowed, both pickers came up empty and the officer was left staring at a
     journal form with no accounts in it and nothing saying why. */
  useEffect(() => {
    api.finAccounts().then((a) => setAccounts(a.filter((x: { isActive?: boolean; parentCode?: string | null; code: string }) => x.isActive !== false && (x.parentCode != null || !['1000', '2000', '3000', '4000', '5000'].includes(x.code)))))
      .catch((e: any) => setError(`The chart of accounts could not be loaded, so no account can be chosen below. ${e?.message || ''}`.trim()));
    finJournalCategories().then((cs) => setCategories(cs.filter((x: any) => x.isActive))).catch(() => setCategories([{ code: 'general', name: 'General journal' }]));
    api.finCostCentres().then(setCostCentres)
      .catch((e: any) => setError(`The cost centres could not be loaded, so no function can be tagged on a line. ${e?.message || ''}`.trim()));
  }, []);
  const totalDr = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  const totalCr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  const balanced = totalDr > 0 && Math.abs(totalDr - totalCr) < 0.005;
  const setLine = (i: number, patch: any) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, ...patch } : l));
  async function post() {
    if (narration.trim().length < 3) { setError('Give the reason for this journal, so whoever reads the ledger later knows why it was made.'); return; }
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await api.finCreateJournal({ date, narration, category, post: true, reverseAccrualDate: reverseAccrual && reverseDate ? reverseDate : undefined, lines: lines.map(codeLine).filter((l) => l.accountCode && (Number(l.debit) || Number(l.credit))).map((l) => ({ accountCode: l.accountCode, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, narration: l.narration, costCentreCode: l.costCentreCode || undefined, projectCode: l.projectCode || undefined, subProjectCode: l.subProjectCode || undefined, ...(l.tracking && Object.keys(l.tracking).length ? { tracking: l.tracking } : {}) })) });
      setResult(r); setLines([{ accountCode: '', debit: '', credit: '', narration: '', costCentreCode: '' }, { accountCode: '', debit: '', credit: '', narration: '', costCentreCode: '' }]); setNarration(''); setReverseAccrual(false); setReverseDate('');
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Panel title="Journal entry" blurb="Post a manual double-entry journal. Enter the debit and credit lines; the journal can only be posted when it balances. Every posting is recorded against you and can be reversed.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {result && result.approvalStatus === 'pending' && <div className="lg-banner" role="status">Journal {result.journalNumber} for {fmtMoney(result.totalDebit)} is waiting for approval ({result.approvalReference}). It posts when somebody other than you approves it, and until then it is in no balance or report.{result.reversalJournalNumber ? ` Its auto-reversal ${result.reversalJournalNumber} waits with it.` : ''}</div>}
      {result && result.approvalStatus !== 'pending' && <div className="lg-banner lg-finance-workspace__journal-entry-panel" role="status">Posted journal {result.journalNumber}, {fmtMoney(result.totalDebit)}.{result.reversalJournalNumber ? ` Auto-reversal ${result.reversalJournalNumber} dated ${result.reverseAccrualDate}.` : ''}</div>}
      {result?.id && <div className="lg-mb-3"><button type="button" className="lg-btn--ghost" onClick={() => openJournalConfirmation(result.id)}>Print the journal confirmation</button></div>}
      <div className="lg-flex lg-gap-4 lg-wrap lg-mb-4">
        <div><label className="lg-label">Date</label><DateInput type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-finance-workspace__dateinput-wrap-i11" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div><label className="lg-label" htmlFor="je-category">Category</label>
          <select id="je-category" className="lg-input lg-finance-workspace__journal-entry-select" value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((cat) => <option key={cat.code} value={cat.code}>{cat.name}</option>)}
          </select></div>
        <div className="lg-flex-1 lg-finance-workspace__div-i2"><label className="lg-label" htmlFor="je-reason">Reason<RequiredMark /></label><input id="je-reason" className="lg-input" value={narration} onChange={(e) => setNarration(e.target.value)} placeholder="Why this journal is being made" aria-required="true" /></div>
      </div>
      <div className="lg-flex lg-gap-4 lg-items-center lg-mb-4 lg-finance-workspace__journal-entry-card">
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={reverseAccrual} onChange={(e) => setReverseAccrual(e.target.checked)} /> Reverse accrual — auto-post the opposite entry on:</label>
        <DateInput type="date" aria-label="Date the reversing entry posts" className="lg-input" wrapClassName="lg-date-input--fill lg-finance-workspace__dateinput-wrap-i19" value={reverseDate} disabled={!reverseAccrual} onChange={(e) => setReverseDate(e.target.value)} />
        <span className="lg-hint">e.g. the first day of next month, so a month-end accrual self-reverses.</span>
      </div>
      <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last" colSpan={2}>Account ({segN.costCentre}-{segN.account}-{segN.project}-{segN.subProject}) and tracking</th><th className="lg-th--last">Line detail</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Debit</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Credit</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className="lg-fs-base lg-finance-workspace__journal-entry-cell" colSpan={2}>
                {/* Build 50 (Changes v13): the four-part account number. A balance
                    sheet line (the bank, a control account) may leave the cost
                    centre blank; every other line names all it needs. */}
                <AccountCode4 compact={i > 0} required={false} label={`Journal line ${i + 1} account`} value={l.accountString || (l.accountCode ? `${l.costCentreCode || ''}-${l.accountCode}` : '')} onChange={(v) => setLine(i, { accountString: v })} />
                {/* Build 52: the line's tracking tags, by its natural account's rules. */}
                {l.accountString && <TrackingFields compact accountString={l.accountString} date={date} value={l.tracking} onChange={(t) => setLine(i, { tracking: t })} />}
              </td>
              <td className="lg-fs-base lg-finance-workspace__journal-entry-cell"><input className="lg-input lg-finance-workspace__input-i5" value={l.narration} onChange={(e) => setLine(i, { narration: e.target.value })} placeholder="(optional)" /></td>
              <td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell"><input className="lg-input lg-text-right lg-finance-workspace__journal-entry-input" value={l.debit} onChange={(e) => setLine(i, { debit: e.target.value, credit: '' })} placeholder="0.00" /></td>
              <td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell"><input className="lg-input lg-text-right lg-finance-workspace__journal-entry-input" value={l.credit} onChange={(e) => setLine(i, { credit: e.target.value, debit: '' })} placeholder="0.00" /></td>
              <td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{lines.length > 2 && <button className="lg-btn--sm" aria-label={`Remove journal line ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}><span aria-hidden="true">✕</span></button>}</td>
            </tr>
          ))}
          <tr>
            <td className="lg-fs-base lg-finance-workspace__journal-entry-cell" colSpan={3}><button data-edit-action="add-line" className="lg-btn--ghost" onClick={() => setLines((ls) => [...ls, { accountCode: '', debit: '', credit: '', narration: '', costCentreCode: '' }])}>+ Add line</button></td>
            <td className="lg-fw-700 lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(totalDr)}</td>
            <td className="lg-fw-700 lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(totalCr)}</td>
            <td className="lg-fs-base lg-finance-workspace__journal-entry-cell"></td>
          </tr>
        </tbody>
      </table>
      <div className="lg-flex lg-items-center lg-justify-between lg-mt-4">
        <div>{totalDr > 0 ? (balanced ? badge(true) : <span className="lg-text-danger lg-fs-md">Out of balance by {fmtMoney(Math.abs(totalDr - totalCr))}</span>) : <span className="lg-hint">Enter the debits and credits.</span>}</div>
        {/* LEFT DEAD DELIBERATELY: `balanced` is whether the journal's debits equal its
            credits, and the running total that says so is on this screen beside the
            lines. A journal that does not balance cannot be posted by any accounting
            system, and what is wrong is a NUMBER on one of the lines, not a field this
            button could name. */}
        {canEdit && <button className="lg-btn" title="The journal does not balance, so it cannot be posted." disabled={!balanced || busy} onClick={post}>{busy ? 'Posting…' : 'Post journal'}</button>}
      </div>
    </Panel>
  );
}

const viaWords: Record<string, string> = { position_delegate: 'acting in the position', acting_delegate: 'acting for the holder', planned_delegation: 'under a delegation', override: 'as an override' };
function journalState(j: any): string {
  if (j.approvalStatus === 'pending') return 'Waiting for approval';
  if (j.approvalStatus === 'declined') return 'Declined';
  if (j.approvalStatus === 'withdrawn') return 'Withdrawn';
  const s = String(j.status || '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

// ---- Finance controls (WP04.04, WP04.18) -------------------------------------
/* Whether a journal has to be approved by somebody other than its preparer
   before it posts. Off by default, because turning it on changes how every
   accounts officer works: decide it, then turn it on. Only Finance
   administration (finance.admin) can change it; everybody can read it, because
   an officer keying a journal should know whether it is going to post. */
function FinanceControls({ canAdmin }: { canAdmin: boolean }) {
  const [c, setC] = useState<{ journalApproval: 'off' | 'all' | 'over'; journalApprovalOver: number | null; myAccountRanges: string[] | null } | null>(null);
  const [mode, setMode] = useState<'off' | 'all' | 'over'>('off');
  const [over, setOver] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.finControls().then((r) => { setC(r); setMode(r.journalApproval); setOver(r.journalApprovalOver != null ? String(r.journalApprovalOver) : ''); })
    .catch((e: any) => setError(`The finance controls could not be read. ${e?.message || ''}`.trim()));
  useEffect(() => { load(); }, []);
  async function save() {
    setBusy(true); setError(null); setSaved(null);
    try {
      await api.finSaveControls({ journalApproval: mode, journalApprovalOver: mode === 'over' ? Number(over) : null });
      setSaved('Saved. It applies to the next journal anybody keys.');
      load();
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  const words = (m: string) => m === 'all' ? 'Every manual journal is approved before it posts.'
    : m === 'over' ? `Manual journals of ${c?.journalApprovalOver != null ? fmtMoney(c.journalApprovalOver) : 'the set amount'} or more are approved before they post.`
    : 'Manual journals post as soon as they are keyed.';
  return (
    <Panel title="Finance controls" blurb="Who checks a journal before it reaches the ledger, and which accounts you can journal to. Year-end close and opening or closing a period are in this same administration area, and need the Finance administration permission.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {saved && <div className="lg-banner lg-finance-workspace__journal-entry-panel" role="status">{saved}</div>}
      {c && <>
        <h3 className="lg-fs-base lg-text-brand lg-finance-workspace__finance-controls-heading">Journal approval</h3>
        <p className="lg-fs-md lg-finance-workspace__finance-controls-para">{words(c.journalApproval)}</p>
        <p className="lg-hint lg-finance-workspace__finance-controls-para">A journal that needs approval is written as a draft and raised in People, Approvals. It goes to the first position up the preparer&rsquo;s line whose financial delegation covers the total, and the preparer can never approve it. Batches are approved as one. Journals the modules post themselves (rates, payroll, payments) are not held, because they are approved where they start.</p>
        {canAdmin ? (
          <fieldset className="lg-p-3 lg-mb-3 lg-finance-workspace__finance-controls-fieldset">
            <legend className="lg-fs-md lg-fw-600">Require approval</legend>
            {(['off', 'all', 'over'] as const).map((m) => (
              <label key={m} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
                <input type="radio" name="journalApproval" checked={mode === m} onChange={() => setMode(m)} />
                {m === 'off' ? 'Not required' : m === 'all' ? 'For every manual journal' : 'For journals at or over an amount'}
              </label>
            ))}
            {mode === 'over' && <div className="lg-ml-6"><label className="lg-label" htmlFor="journalApprovalOver">Amount</label><input id="journalApprovalOver" type="number" min="0" className="lg-input lg-finance-workspace__finance-controls-input" value={over} onChange={(e) => setOver(e.target.value)} placeholder="10000" /></div>}
            <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          </fieldset>
        ) : <p className="lg-hint">Changing this needs the Finance administration permission.</p>}
        <h3 className="lg-fs-base lg-text-brand lg-finance-workspace__finance-controls-heading-2">Your account ranges</h3>
        <p className="lg-fs-md lg-m-0">{c.myAccountRanges?.length
          ? `You can put accounts starting ${c.myAccountRanges.join(', ')} on a journal. Your role sets this, under Administration, Users and roles.`
          : 'You are not limited to particular accounts.'}</p>
      </>}
    </Panel>
  );
}

// ---- Journals list ----------------------------------------------------------
function Journals({ canEdit, onGoJournalEntry }: { canEdit: boolean; onGoJournalEntry: (() => void) | null }) {
  const [rows, setRows] = useState<any[]>([]);
  const [open, setOpen] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* The register's OWN load failure, kept apart from `error` (which also carries
     the write and picker failures on this screen). A grid that is handed a
     catch-all says "the register could not be read" when what actually failed
     was a save. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.finJournals().then((r) => { setRows(r); setLoadErr(null); }).catch((e) => { setRows([]); setLoadErr(e.message); });
  useEffect(() => { load(); }, []);
  const srcLabel: any = { rates: 'Rates', manual: 'Manual', opening: 'Opening', reversal: 'Reversal', system: 'System' };
  return (
    <Panel title="Journals" blurb="Every journal posted to the ledger, newest first — from manual entries to the automatic postings made by the rates module. Open one to see its lines, or reverse a posted journal.">
      {(error || loadErr) && <div className="lg-err" role="alert">{error || loadErr}</div>}
      <DataGrid gridId="fin-journals" rows={rows} error={loadErr} onRowClick={(j) => api.finJournal(j.id).then(setOpen)}
        columns={[
          { key: 'journalNumber', label: 'Reference' },
          { key: 'journalDate', label: 'Date', render: (j: any) => fmtDate(j.journalDate) },
          { key: 'source', label: 'Source', value: (j: any) => srcLabel[j.source] || j.source, render: (j: any) => srcLabel[j.source] || j.source },
          { key: 'categoryName', label: 'Category' },
          { key: 'narration', label: 'Reason' },
          { key: 'totalDebit', label: 'Amount', align: 'right' as const, render: (j: any) => fmtMoney(j.totalDebit) },
          { key: 'status', label: 'Status', value: (j: any) => journalState(j), render: (j: any) => <span className="lg-finance-workspace__span-i6" style={cssVars({ '--lg-finance-workspace-i6-color': cssPx(j.status === 'reversed' || j.approvalStatus === 'declined' ? 'var(--lg-danger-text)' : j.approvalStatus === 'pending' ? 'var(--lg-amber-750-3)' : 'var(--lg-green-750)') })}>{journalState(j)}</span> },
          { key: 'preparedBy', label: 'Prepared by' },
          { key: 'approvedBy', label: 'Approved by' },
        ]}
        actions={[{ label: 'View', onClick: (j: any) => api.finJournal(j.id).then(setOpen) }, { label: 'Print confirmation', onClick: (j: any) => openJournalConfirmation(j.id) }]} empty={emptyState('No journals yet.', <>A journal moves money between accounts and is how every correction is made. Most are posted automatically by the modules; key an adjustment yourself on <EmptyStateLink onGo={onGoJournalEntry} label="Open Journal Entry">Journal Entry</EmptyStateLink> and it appears here.</>)} />
      {open && <JournalView journal={open} canEdit={canEdit} onClose={() => setOpen(null)} onReversed={() => { setOpen(null); load(); }} onError={setError} />}
    </Panel>
  );
}
function JournalView({ journal, canEdit, onClose, onReversed, onError }: { journal: any; canEdit: boolean; onClose: () => void; onReversed: () => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  async function reverse() {
    setBusy(true);
    try { await api.finReverseJournal(journal.id); onReversed(); } catch (e: any) { onError(e.message || String(e)); setBusy(false); }
  }
  const [withdrawing, setWithdrawing] = useState(false);
  const [why, setWhy] = useState('');
  async function withdraw() {
    if (!why.trim()) { onError('Say why the journal is being withdrawn. It goes on the approval request.'); return; }
    setBusy(true);
    try { await api.finWithdrawJournal(journal.id, why.trim()); onReversed(); } catch (e: any) { onError(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-p-6 lg-finance-workspace__journal-view-panel" onClick={(e) => e.stopPropagation()}>
        <div className="lg-flex lg-justify-between lg-items-baseline">
          <h2 id={titleId} className="lg-fw-700 lg-text-brand lg-fs-lg lg-m-0">Journal {journal.journalNumber}</h2>
          <div className="lg-fs-md lg-text-muted">{fmtDate(journal.journalDate)} · {journalState(journal)}</div>
        </div>
        <div className="lg-hint lg-mb-3" >{journal.categoryName ? `${journal.categoryName}. ` : ''}{journal.narration}</div>
        <div className="lg-mb-3"><button type="button" className="lg-btn--ghost" onClick={() => openJournalConfirmation(journal.id)}>Print the journal confirmation</button></div>
        {(journal.preparedBy || journal.approvalStatus) && (
          <div className="lg-fs-md lg-mb-3">
            {journal.preparedBy && <>Prepared by {journal.preparedBy}. </>}
            {journal.approvalStatus === 'pending' && <>Waiting for approval under {journal.approvalReference}, in People, Approvals. It is in no balance or report until it is approved.</>}
            {journal.approvalStatus === 'approved' && <>Approved by {journal.approvedBy}{journal.approvedAt ? ` on ${fmtDate(journal.approvedAt)}` : ''}{journal.approvedVia && journal.approvedVia !== 'self' ? ` (${viaWords[journal.approvedVia] || journal.approvedVia})` : ''}, under {journal.approvalReference}.</>}
            {journal.approvalStatus === 'declined' && <>Declined under {journal.approvalReference}. It never posted.</>}
            {journal.approvalStatus === 'withdrawn' && <>Withdrawn before it was approved. It never posted.</>}
          </div>
        )}
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Account</th><th className="lg-th--last">Detail</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Debit</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Credit</th></tr></thead>
          <tbody>
            {(journal.lines || []).map((l: any) => (
              <tr key={l.id}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{l.accountCode} · {l.accountName}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{l.narration}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{Number(l.debit) ? fmtMoney(l.debit) : ''}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{Number(l.credit) ? fmtMoney(l.credit) : ''}</td></tr>
            ))}
            <tr className="lg-fw-700"><td className="lg-fs-base lg-finance-workspace__journal-entry-cell" colSpan={2}>Total</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(journal.totalDebit)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(journal.totalCredit)}</td></tr>
          </tbody>
        </table>
        {/* THE WORKING BEHIND THE ENTRY. A journal is only as good as what
            justified it: the accrual schedule, the depreciation calculation, the
            reconciliation, the email approving an adjustment. Most of that is
            NOT a primary financial record and wants a shorter retention than the
            entry, which is why db/seed/0135 tells a records manager to give it a
            document type of its own rather than mapping the register once. */}
        <div className="lg-mt-4 lg-pt-4 lg-finance-workspace__journal-view-box">
          <FileDocuments register="gl_journal" recordId={journal.id} canEdit={canEdit} title="Documents behind this journal" />
        </div>
        {withdrawing && (
          <div className="lg-mt-4">
            <label className="lg-label" htmlFor={`${titleId}-why`}>Why is it being withdrawn?</label>
            <input id={`${titleId}-why`} className="lg-input" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="For example, keyed to the wrong period" />
            <div className="lg-flex lg-gap-3 lg-justify-end">
              <button className="lg-btn--ghost" onClick={() => { setWithdrawing(false); setWhy(''); }}>Keep it</button>
              <button className="lg-btn" disabled={busy} onClick={withdraw}>{busy ? 'Withdrawing…' : 'Withdraw journal'}</button>
            </div>
          </div>
        )}
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4">
          <button className="lg-btn--ghost" onClick={onClose}>Close</button>
          {canEdit && journal.approvalStatus === 'pending' && !withdrawing && <button className="lg-btn--ghost" onClick={() => setWithdrawing(true)}>Withdraw…</button>}
          {canEdit && journal.status === 'posted' && !journal.reversed && <button className="lg-btn lg-finance-workspace__journal-view-btn" disabled={busy} onClick={reverse}>{busy ? 'Reversing…' : 'Reverse journal'}</button>}
        </div>
      </div>
    </div>
  );
}

// ---- GL Enquiry -------------------------------------------------------------
function GLEnquiry() {
  const [accounts, setAccounts] = useState<any[]>([]);
  const [accId, setAccId] = useState('');
  const [data, setData] = useState<any>(null);
  /* Both swallowed. The account picker came up empty with no reason, and a
     failed enquiry drew nothing at all, on the screen that IS the audit trail
     behind every figure in the statements. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.finAccounts().then((a) => setAccounts(a.filter((x: any) => x.parentCode != null)))
      .catch((e: any) => setErr(`The chart of accounts could not be loaded, so no account can be chosen. ${e?.message || ''}`.trim()));
  }, []);
  useEffect(() => {
    if (!accId) { setData(null); setErr(null); return; }
    api.finAccountTx(accId).then((d) => { setData(d); setErr(null); }).catch((e: any) => { setData(null); setErr(e?.message || String(e)); });
  }, [accId]);
  return (
    <Panel title="General ledger enquiry" blurb="Trace every posting to an account, oldest to newest, with a running balance — the audit trail behind any figure on the trial balance or statements.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-mb-4">
        <label className="lg-label">Account</label>
        <select className="lg-input lg-finance-workspace__select-i7" value={accId} onChange={(e) => setAccId(e.target.value)}>
          <option value="">— choose account —</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
        </select>
      </div>
      {data && (
        <>
          <div className="lg-mb-2 lg-fs-base">Closing balance: <b>{fmtMoney(data.closingBalance)}</b> <span className="lg-text-muted">({data.account.normalSide})</span></div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Journal</th><th className="lg-th--last">Source</th><th className="lg-th--last">Detail</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Debit</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Credit</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Balance</th></tr></thead>
            <tbody>
              {data.transactions.map((t: any, i: number) => (
                <tr key={i}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{fmtDate(t.date)}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{t.journalNumber}</td><td className="lg-capitalize lg-fs-base lg-finance-workspace__journal-entry-cell">{t.source}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{t.narration}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{t.debit ? fmtMoney(t.debit) : ''}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{t.credit ? fmtMoney(t.credit) : ''}</td><td className="lg-fw-600 lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(t.balance)}</td></tr>
              ))}
              {!data.transactions.length && <tr><td colSpan={7} className="lg-empty">No transactions for this account.</td></tr>}
            </tbody>
          </table>
        </>
      )}
      <div className="lg-mt-6"><TrackingEnquiry /></div>
    </Panel>
  );
}

// ---- Trial Balance ----------------------------------------------------------
function TrialBalance() {
  const [d, setD] = useState<any>(null);
  /* Swallowed, a failed load drew a blank panel under a title promising the
     fundamental proof that the books balance. A blank proof is not a proof. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.finTrialBalance().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  return (
    <Panel title="Trial balance" blurb="Every account with a balance, shown as a debit or a credit. In a healthy ledger the two columns are equal — the fundamental proof the books balance.">
      {err && <div className="lg-err" role="alert">The trial balance could not be produced, so nothing here says whether the ledger balances. {err}</div>}
      {d && <>
        <div className="lg-mb-3">{badge(d.balanced)}</div>
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Code</th><th className="lg-th--last">Account</th><th className="lg-th--last">Type</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Debit</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Credit</th></tr></thead>
          <tbody>
            {d.accounts.map((a: any) => (
              <tr key={a.code}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{a.code}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{a.name}</td><td className="lg-capitalize lg-text-muted lg-fs-base lg-finance-workspace__journal-entry-cell">{a.accountType}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{a.debit ? fmtMoney(a.debit) : ''}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{a.credit ? fmtMoney(a.credit) : ''}</td></tr>
            ))}
            <tr className="lg-fw-800"><td className="lg-fs-base lg-finance-workspace__journal-entry-cell" colSpan={3}>Total</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(d.totalDebit)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(d.totalCredit)}</td></tr>
          </tbody>
        </table>
      </>}
    </Panel>
  );
}

// ---- Financial Statements ---------------------------------------------------
function Statements() {
  const [is, setIs] = useState<any>(null);
  const [bs, setBs] = useState<any>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [drill, setDrill] = useState<{ code: string; name: string } | null>(null);
  /* All three swallowed, so a failed load drew two empty statements with no
     explanation: the operating result and the balance sheet simply were not
     there, which reads as a council with nothing to report. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.finIncomeStatement().then(setIs).catch((e: any) => { setIs(null); setErr(e?.message || String(e)); });
    api.finBalanceSheet().then(setBs).catch((e: any) => { setBs(null); setErr(e?.message || String(e)); });
    // The account list only supplies the id behind a drill-down, so its failure
    // costs the drill-down and not the statements.
    api.finAccounts().then(setAccounts).catch(() => {});
  }, []);
  /* A clickable account line — opens the transactions behind that account.
     The click was on the <tr> alone, which no keyboard can reach (WCAG 2.1.1).
     The account name is now a real button carrying the same action, rather than
     role="button" on the row: a row with a button role stops being a row, and
     its cells lose the parent their own roles require. The row's mouse
     behaviour is unchanged. */
  const Acct = ({ x }: { x: any }) => (
    <tr className="lg-pointer" onClick={() => setDrill({ code: x.code, name: x.name })} title="Click to see the journals behind this account">
      <td className="lg-text-brand lg-fs-base lg-finance-workspace__journal-entry-cell">
        <button type="button" onClick={(e) => { e.stopPropagation(); setDrill({ code: x.code, name: x.name }); }}
          aria-label={`Show the journals behind ${x.code} ${x.name}`}
          className="lg-p-0 lg-pointer lg-text-left lg-finance-workspace__acct-btn">
          {/* The arrow says "this drills in" and is not marked aria-hidden,
              so it carries information: at var(--lg-blue-150) it measured 1.485:1. */}
          {x.code} · {x.name} <span className="lg-text-muted lg-fs-xs">↗</span>
        </button>
      </td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(x.amount)}</td>
    </tr>
  );
  const Row = ({ label, amount, bold }: { label: string; amount: number; bold?: boolean }) => (
    <tr className={`${((bold)) ? 'lg-finance-workspace__tr-i22--v1a' : ''}`}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{label}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(amount)}</td></tr>
  );
  return (
    <div className="lg-flex lg-gap-7 lg-wrap lg-items-start">
      {err && <div className="lg-err lg-w-full" role="alert">The statements could not be produced, so nothing below is the council's position. {err}</div>}
      <div className="lg-flex-1 lg-finance-workspace__div-i8">
        <div className="lg-fs-xl lg-fw-700 lg-text-brand lg-mb-1">Income statement</div>
        <div className="lg-hint lg-mb-3" >Income less expenses for the current year — the operating result. Click any account to see the journals behind it.</div>
        {is && <table className="lg-w-full lg-collapse"><tbody>
          <tr><td className="lg-fw-700 lg-fs-base lg-finance-workspace__statements-cell" colSpan={2}>Income</td></tr>
          {is.income.map((x: any) => <Acct key={x.code} x={x} />)}
          <Row label="Total income" amount={is.totalIncome} bold />
          <tr><td className="lg-fw-700 lg-pt-4 lg-fs-base lg-finance-workspace__statements-cell-2" colSpan={2}>Expenses</td></tr>
          {is.expenses.map((x: any) => <Acct key={x.code} x={x} />)}
          <Row label="Total expenses" amount={is.totalExpenses} bold />
          <tr className="lg-fw-800 lg-finance-workspace__statements-row"><td className={`lg-fs-base lg-finance-workspace__journal-entry-cell ${(is.netResult >= 0) ? 'lg-finance-workspace__td-i9--v1a' : 'lg-finance-workspace__td-i9--v1b'}`}>{is.netResult >= 0 ? 'Operating surplus' : 'Operating deficit'}</td><td className={`lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell ${(is.netResult >= 0) ? 'lg-finance-workspace__td-i10--v1a' : 'lg-finance-workspace__td-i10--v1b'}`}>{fmtMoney(is.netResult)}</td></tr>
        </tbody></table>}
      </div>
      <div className="lg-flex-1 lg-finance-workspace__div-i8">
        <div className="lg-fs-xl lg-fw-700 lg-text-brand lg-mb-1">Balance sheet {bs && badge(bs.balanced)}</div>
        <div className="lg-hint lg-mb-3" >What the council owns and owes, as at today. Click any account to see the journals behind it.</div>
        {bs && <table className="lg-w-full lg-collapse"><tbody>
          <tr><td className="lg-fw-700 lg-fs-base lg-finance-workspace__statements-cell-3" colSpan={2}>Assets</td></tr>
          {bs.assets.map((x: any) => <Acct key={x.code} x={x} />)}
          <Row label="Total assets" amount={bs.totalAssets} bold />
          <tr><td className="lg-fw-700 lg-text-danger lg-pt-4 lg-fs-base lg-finance-workspace__journal-entry-cell" colSpan={2}>Liabilities</td></tr>
          {bs.liabilities.map((x: any) => <Acct key={x.code} x={x} />)}
          <Row label="Total liabilities" amount={bs.totalLiabilities} bold />
          <tr><td className="lg-fw-700 lg-text-brand lg-pt-4 lg-fs-base lg-finance-workspace__journal-entry-cell" colSpan={2}>Equity</td></tr>
          {bs.equity.map((x: any) => <Acct key={x.code} x={x} />)}
          <Row label="Current-year result" amount={bs.netResult} />
          <Row label="Total equity" amount={bs.totalEquity} bold />
        </tbody></table>}
      </div>
      {drill && <AccountDrilldown code={drill.code} name={drill.name} accountId={accounts.find((a) => a.code === drill.code)?.id} onClose={() => setDrill(null)} />}
    </div>
  );
}
function AccountDrilldown({ code, name, accountId, onClose }: { code: string; name: string; accountId?: string; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (accountId) api.finAccountTx(accountId).then(setD).catch((e) => setError(e.message)); else setError('Account not found'); }, [accountId]);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-p-6 lg-finance-workspace__account-drilldown-scroll" onClick={(e) => e.stopPropagation()}>
        <div className="lg-flex lg-justify-between lg-items-baseline">
          <div><h2 id={titleId} className="lg-fw-700 lg-text-brand lg-fs-xl lg-m-0">{code} · {name}</h2><div className="lg-hint">Every posting to this account — click a journal source to trace it back.</div></div>
          {d && <div className="lg-text-right"><div className="lg-hint">Closing balance</div><div className="lg-fs-2xl lg-fw-800 lg-text-brand">{fmtMoney(d.closingBalance)}</div></div>}
        </div>
        {error && <div className="lg-err lg-mt-3" role="alert">{error}</div>}
        {d && (
          <table className="lg-w-full lg-collapse lg-mt-4">
            <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Journal</th><th className="lg-th--last">Source</th><th className="lg-th--last">Detail</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Debit</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Credit</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Balance</th></tr></thead>
            <tbody>
              {d.transactions.map((t: any, i: number) => (
                <tr key={i}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{fmtDate(t.date)}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{t.journalNumber}</td><td className="lg-capitalize lg-fs-base lg-finance-workspace__journal-entry-cell">{t.source}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{t.narration}</td>
                  <td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{Number(t.debit) ? fmtMoney(t.debit) : ''}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{Number(t.credit) ? fmtMoney(t.credit) : ''}</td><td className="lg-fw-600 lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(t.balance)}</td></tr>
              ))}
              {!d.transactions.length && <tr><td colSpan={7} className="lg-empty">No postings to this account.</td></tr>}
            </tbody>
          </table>
        )}
        <div className="lg-flex lg-justify-end lg-mt-4"><button className="lg-btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

// ---- Budget vs Actual -------------------------------------------------------
function BudgetVsActual() {
  /* Build 52 (Changes v15): the same logic as Budget Preparation: the year's
     budget version, its General Ledger periods, the parts of the account number
     switched on, subtotals and totals, and the same scope. */
  return (
    <Panel title="Budget vs actual" blurb="How income and expenses are tracking against the budget, year to date to the end of a period, with what is committed on open orders, what is left of the year's budget and the variance.">
      <BudgetActualView />
    </Panel>
  );
}

// ---- Ledger integrity -------------------------------------------------------
function LedgerIntegrity() {
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  /* Swallowed, a failed check drew a panel with no verdict at all, which on a
     health check reads as "nothing to report" rather than "not checked". */
  const [err, setErr] = useState<string | null>(null);
  const run = () => { setBusy(true); setErr(null); api.finIntegrity().then((d) => { setData(d); setErr(null); }).catch((e: any) => { setData(null); setErr(e?.message || String(e)); }).finally(() => setBusy(false)); };
  useEffect(() => { run(); }, []);
  return (
    <Panel title="Ledger integrity" blurb="Health checks over the whole general ledger — that it balances, every journal balances, nothing was posted into a closed period, control accounts weren't touched by manual journals, and there are no orphaned entries.">
      {err && <div className="lg-err" role="alert">The integrity checks could not be run, so nothing here says whether the ledger is healthy. {err}</div>}
      <div className="lg-flex lg-justify-between lg-items-center lg-mb-4">
        {data && <div className={`lg-fs-lg lg-fw-700 ${(data.healthy) ? 'lg-finance-workspace__div-i16--v1a' : 'lg-finance-workspace__div-i16--v1b'}`}>{data.healthy ? '✓ The ledger is healthy' : '✗ Issues found — see below'}</div>}
        <button className="lg-btn--ghost" disabled={busy} onClick={run}>{busy ? 'Checking…' : '↻ Re-run checks'}</button>
      </div>
      {(data?.checks || []).map((c: any) => (
        <div key={c.key} className="lg-mb-2 lg-finance-workspace__ledger-integrity-block lg-finance-workspace__div-i17" style={cssVars({ '--lg-finance-workspace-i17-border-left': cssPx(`4px solid ${c.ok ? 'var(--lg-green-700-2)' : 'var(--lg-danger)'}`) })}>
          <div className="lg-flex lg-justify-between">
            <div className="lg-fw-600">{c.ok ? '✓' : '✗'} {c.label}</div>
            <div className={`lg-fs-md ${(c.ok) ? 'lg-finance-workspace__div-i18--v1a' : 'lg-finance-workspace__div-i18--v1b'}`}>{c.detail}</div>
          </div>
          {!c.ok && c.rows?.length > 0 && (
            <div className="lg-mt-2 lg-fs-md lg-text-muted">
              {c.rows.slice(0, 10).map((x: any, i: number) => <div key={i}>· {x.journalNumber || x.code} {x.name || x.period || ''} {x.debit != null ? `(Dr ${fmtMoney(x.debit)} / Cr ${fmtMoney(x.credit)})` : ''}</div>)}
              {c.rows.length > 10 && <div>… and {c.rows.length - 10} more</div>}
            </div>
          )}
        </div>
      ))}
    </Panel>
  );
}

// ---- Fiscal Periods ---------------------------------------------------------
function FiscalPeriods({ canEdit }: { canEdit: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  /* All three swallowed, and the third was the dangerous one: opening or closing
     a period is the control that stops a reported month moving after the fact,
     and `catch { }` meant a refused change looked identical to one that worked. */
  const [err, setErr] = useState<string | null>(null);
  const load = (yid: string) => api.finPeriods(yid).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  useEffect(() => { api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) { setYearId(cur.id); load(cur.id); } }).catch((e: any) => setErr(`The financial years could not be loaded. ${e?.message || ''}`.trim())); }, []);
  /* Closing goes through the checklist and the module rules (WP03.05, WP03.06,
     WP03.14): the period opens in the panel below, which closes, rolls over
     and reopens it module by module. */
  const [working, setWorking] = useState<string | null>(null);
  return (
    <Panel title="Fiscal periods" blurb="The accounting periods within each year. Closing a period stops new postings landing in it — the control that keeps a reported month from moving after the fact.">
      <FinancialYearSetup canEdit={canEdit} onChanged={() => yearId && load(yearId)} />
      <div className="lg-mb-4">
        <label className="lg-label">Financial year</label>
        <select className="lg-input lg-finance-workspace__select-i12" value={yearId} onChange={(e) => { setYearId(e.target.value); load(e.target.value); }}>
          {years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}
        </select>
      </div>
      <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-th--last">Period</th><th className="lg-th--last">Name</th><th className="lg-th--last">From</th><th className="lg-th--last">To</th><th className="lg-th--last">Status</th>{canEdit && <th className="lg-th--last"></th>}</tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{p.periodNo}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{p.name}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{fmtDate(p.startDate)}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{fmtDate(p.endDate)}</td>
              <td className={`lg-capitalize lg-fs-base lg-finance-workspace__journal-entry-cell ${(p.status === 'open') ? 'lg-finance-workspace__td-i20--v1a' : 'lg-finance-workspace__td-i20--v1b'}`}>{p.status}</td>
              {canEdit && <td className="lg-fs-base lg-finance-workspace__journal-entry-cell"><button className="lg-btn--sm" onClick={() => setWorking(p.id)}>{p.status === 'open' ? 'Close' : 'Roll over or reopen'}</button></td>}
            </tr>
          ))}
        </tbody>
      </table>
      {working && <PeriodClose periodId={working} canEdit={canEdit} onDone={() => load(yearId)} />}
      <ModuleCloseRules canEdit={canEdit} />
    </Panel>
  );
}

// ---- Standing (recurring) journals ------------------------------------------
function StandingJournals({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  /* The register's OWN load failure, kept apart from `error` (which also carries
     the write and picker failures on this screen). A grid that is handed a
     catch-all says "the register could not be read" when what actually failed
     was a save. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.finStanding().then((r) => { setRows(r); setLoadErr(null); }).catch((e) => { setRows([]); setLoadErr(e.message); });
  useEffect(() => {
    load();
    api.finAccounts().then((a) => setAccounts(a.filter((x: any) => x.parentCode != null)))
      .catch((e: any) => setError(`The chart of accounts could not be loaded, so no account can be chosen on a standing journal. ${e?.message || ''}`.trim()));
  }, []);
  async function post(id: string) { try { const r = await api.finPostStanding(id); setFlash(`Posted ${r.journalNumber}.`); load(); } catch (e: any) { setError(e.message); } }
  async function runDue() { try { const r = await api.finRunDueStanding(); setFlash(`Posted ${r.posted} due standing journal${r.posted === 1 ? '' : 's'}.`); load(); } catch (e: any) { setError(e.message); } }
  return (
    <Panel title="Standing journals" blurb="Recurring journals — depreciation, accruals, internal recharges — set up once and posted each period. Post one on demand, or run every journal that's due in a single click.">
      {(error || loadErr) && <div className="lg-err" role="alert">{error || loadErr}</div>}
      {flashRegion}
      <DataGrid gridId="fin-standing" rows={rows} error={loadErr}
        columns={[
          { key: 'name', label: 'Name' },
          { key: 'frequency', label: 'Frequency', render: (s: any) => <span className="lg-capitalize">{s.frequency}</span> },
          { key: 'nextRunDate', label: 'Next run', render: (s: any) => fmtDate(s.nextRunDate) },
          { key: 'lastRunDate', label: 'Last run', render: (s: any) => s.lastRunDate ? fmtDate(s.lastRunDate) : 'never' },
          { key: 'isActive', label: 'Active', value: (s: any) => s.isActive ? 'Active' : '', render: (s: any) => s.isActive ? '✓' : '' },
        ]}
        onCreate={canEdit ? () => setEdit({ frequency: 'monthly', lines: [{ accountCode: '', debit: '', credit: '' }, { accountCode: '', debit: '', credit: '' }] }) : undefined} createLabel="New standing journal"
        toolbarExtra={canEdit ? <button className="lg-btn--ghost" onClick={runDue}>Run all due</button> : undefined}
        actions={canEdit ? [{ label: 'Post now', onClick: (s: any) => post(s.id) }, { label: 'Edit', onClick: (s: any) => setEdit({ ...s, lines: s.lines || [] }) }] : undefined}
        empty={emptyState('No standing journals yet.', 'A standing journal repeats on a schedule, such as a monthly accrual or an internal charge. Set it up once here and it posts itself each period.')} />
      {edit && <StandingEditor sj={edit} accounts={accounts} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); setFlash(m); load(); }} onError={setError} />}
    </Panel>
  );
}
function StandingEditor({ sj, accounts, onClose, onSaved, onError }: { sj: any; accounts: any[]; onClose: () => void; onSaved: (message: string) => void; onError: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...sj, lines: sj.lines?.length ? sj.lines : [{ accountCode: '', debit: '', credit: '' }, { accountCode: '', debit: '', credit: '' }] });
  const setLine = (i: number, patch: any) => setF((s: any) => ({ ...s, lines: s.lines.map((l: any, j: number) => j === i ? { ...l, ...patch } : l) }));
  const dr = f.lines.reduce((s: number, l: any) => s + (Number(l.debit) || 0), 0);
  const cr = f.lines.reduce((s: number, l: any) => s + (Number(l.credit) || 0), 0);
  const balanced = dr > 0 && Math.abs(dr - cr) < 0.005;
  // Same boolean as the chart of accounts: the save route treats anything that
  // is not exactly false as active, so the checkbox and the saved value are
  // read from one place.
  const active = f.isActive !== false;
  const nextRun = f.nextRunDate ? String(f.nextRunDate).slice(0, 10) : '';
  // A journal whose next run has already arrived is picked up by the next "Run
  // all due". Switching it off at this point cancels a posting the officer may
  // be expecting for the period that is already open, which is worth saying
  // before they save rather than leaving them to notice the gap at period end.
  const dueNow = !!nextRun && nextRun <= new Date().toISOString().slice(0, 10);
  // New lines only offer accounts that are still active, but a line that
  // already points at an account retired since is kept in its own list. Drop
  // it and the select would fall back to the blank option, and saving would
  // quietly take that leg of the journal with it.
  const lineAccounts = (code: string) => accounts.filter((a: { code: string; isActive?: boolean }) => a.isActive !== false || a.code === code);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  async function save() {
    try {
      await api.finSaveStanding({ ...f, isActive: active, lines: f.lines.map(codeLine).filter((l: any) => l.accountCode && (Number(l.debit) || Number(l.credit)))
        .map((l: any) => ({ accountCode: l.accountCode, costCentreCode: l.costCentreCode || undefined, projectCode: l.projectCode || undefined, subProjectCode: l.subProjectCode || undefined, debit: l.debit, credit: l.credit, narration: l.narration })) });
      onSaved(`${f.name} saved. ${active ? 'It stays in the "Run all due" sweep.' : 'It is switched off: "Run all due" will skip it, and the journals it has already posted are unchanged.'}`);
    } catch (e: any) { onError(e.message); }
  }
  return (
    <Drawer title={<>{sj.id ? 'Edit' : 'New'} standing journal</>} onClose={onClose}>
        {form.banner}
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-3">
          <div className="lg-flex-1 lg-finance-workspace__div-i21"><label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Monthly depreciation" /></div>
          <div><label className="lg-label">Frequency</label><select className="lg-input" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })}>{['monthly', 'quarterly', 'annual'].map((x) => <option key={x} value={x}>{x[0].toUpperCase() + x.slice(1)}</option>)}</select></div>
          <div><label className="lg-label">Next run</label><DateInput type="date" className="lg-input" value={nextRun} onChange={(e) => setF({ ...f, nextRunDate: e.target.value })} /></div>
        </div>
        {/* Switching the journal off is the only way to stop a standing journal
            that was set up in error, so the consequence is spelled out at the
            control: "Active" on its own does not tell an officer whether the
            journals it has already posted are about to disappear. */}
        <div className="lg-mb-3">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">
            <input type="checkbox" checked={active} aria-describedby="standing-active-help" onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active
          </label>
          <div id="standing-active-help" className="lg-hint">
            Clear this to stop the journal posting: "Run all due" skips it from the next period on. Nothing is deleted, and the journals it has already posted stay in the ledger. It can still be posted deliberately with "Post now".
          </div>
          {!active && dueNow && (
            <div className="lg-banner lg-mt-2 lg-mb-0 lg-finance-workspace__account-editor-panel-2" role="status">
              {/* `nextRun` stays ISO because the date input above and the
                  `dueNow` comparison both need it that way; only the sentence
                  is formatted, which used to read "due on 2026-09-26". */}
              Warning: this journal was due on {fmtDate(nextRun)} and has not been posted for that period. Switching it off means that posting will not happen. Post it now first if the period still needs it.
            </div>
          )}
        </div>
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Account (Cost Centre-Account-Project-Sub Project)</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Debit</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Credit</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {f.lines.map((l: any, i: number) => (
              <tr key={i}>
                <td className="lg-fs-base lg-finance-workspace__journal-entry-cell"><AccountCode4 compact={i > 0} required={false} label={`Standing journal line ${i + 1} account`} value={l.accountString || (l.accountCode ? `${l.costCentreCode || ''}-${l.accountCode}${l.projectCode ? `-${l.projectCode}` : ''}${l.subProjectCode ? `-${l.subProjectCode}` : ''}` : '')} onChange={(v) => setLine(i, { accountString: v })} /></td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell"><input className="lg-input lg-text-right lg-finance-workspace__journal-entry-input" value={l.debit} onChange={(e) => setLine(i, { debit: e.target.value, credit: '' })} placeholder="0.00" /></td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell"><input className="lg-input lg-text-right lg-finance-workspace__journal-entry-input" value={l.credit} onChange={(e) => setLine(i, { credit: e.target.value, debit: '' })} placeholder="0.00" /></td>
                <td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{f.lines.length > 2 && <button className="lg-btn--sm" aria-label={`Remove journal line ${i + 1}`} onClick={() => setF((s: any) => ({ ...s, lines: s.lines.filter((_: any, j: number) => j !== i) }))}><span aria-hidden="true">✕</span></button>}</td>
              </tr>
            ))}
            <tr><td className="lg-fs-base lg-finance-workspace__journal-entry-cell"><button data-edit-action="add-line" className="lg-btn--ghost" onClick={() => setF((s: any) => ({ ...s, lines: [...s.lines, { accountCode: '', debit: '', credit: '' }] }))}>+ Add line</button></td><td className="lg-fw-700 lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(dr)}</td><td className="lg-fw-700 lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(cr)}</td><td></td></tr>
          </tbody>
        </table>
        <div className="lg-flex lg-justify-between lg-items-center lg-mt-4">
          <div>{dr > 0 ? (balanced ? badge(true) : <span className="lg-text-danger lg-fs-md">Out of balance</span>) : <span className="lg-hint">Enter the lines.</span>}</div>
          {/* `!f.name` was half of what made this button dead, and it said so
              nowhere; the Name box above is `require()`d now and the button
              explains itself. The BALANCE half stays a disable: a journal that
              does not balance is not a missing field, it is arithmetic, and the
              line to the left of this already states it in full. */}
          <div className="lg-flex lg-items-center lg-gap-3">{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy: !balanced })} className="lg-btn">Save</button></div>
        </div>
      </Drawer>
  );
}

// ---- Batch import -----------------------------------------------------------
function BatchImport({ canEdit }: { canEdit: boolean }) {
  const [text, setText] = useState('reference,date,accountCode,debit,credit,narration\nB1,2025-09-01,5400,300,,Road materials\nB1,,1100,,300,\n');
  const [preview, setPreview] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  function parse() {
    const lines = text.trim().split('\n');
    const header = lines.shift()!.split(',').map((h) => h.trim());
    return lines.filter((l) => l.trim()).map((l) => { const c = l.split(','); const o: any = {}; header.forEach((h, i) => o[h] = (c[i] || '').trim()); return o; });
  }
  async function doPreview() { setError(null); try { setPreview(await api.finBatchImport(parse(), true)); } catch (e: any) { setError(e.message); } }
  async function commit() { setError(null); try { const r = await api.finBatchImport(parse(), false); setFlash(r.held ? `${r.held} journal${r.held === 1 ? ' is' : 's are'} waiting for approval as one request (${r.approvalReference}). They post when somebody other than you approves it.` : `Posted ${r.posted} journal${r.posted === 1 ? '' : 's'}.`); setPreview(null); } catch (e: any) { setError(e.message); } }
  return (
    <Panel title="Batch journal import" blurb="Paste or type many journals at once as CSV — grouped by a reference. Preview shows an edit list with each journal's balance; only a fully-balanced batch can be posted.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      <div className="lg-hint">Columns: reference, date, accountCode, debit, credit, narration. Lines with the same reference form one journal.</div>
      <textarea aria-label="Journals to import, one line per entry" className="lg-input lg-w-full lg-fs-md lg-mt-2 lg-finance-workspace__batch-import-textarea" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <button className="lg-btn--ghost" onClick={doPreview}>Preview edit list</button>
        {/* LEFT DEAD DELIBERATELY, and it is two of the recognised shapes: `preview` is
            the read-back — a batch must not be posted before the screen has read what is
            in it — and `allBalanced` is the same arithmetic as a single journal, reported
            line by line in the preview above. Neither is a field. */}
        {canEdit && <button className="lg-btn" title="Preview the edit list first, and every journal in it must balance before the batch can be posted." disabled={!preview?.allBalanced} onClick={commit}>Post batch</button>}
      </div>
      {preview && (
        <table className="lg-w-full lg-collapse lg-mt-4">
          <thead><tr><th className="lg-th--last">Reference</th><th className="lg-th--last">Narration</th><th className="lg-th--last">Lines</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Debit</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Credit</th><th className="lg-th--last">Balanced</th></tr></thead>
          <tbody>
            {preview.editList.map((e: any) => (
              <tr key={e.reference}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{e.reference}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{e.narration}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{e.lines}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(e.totalDebit)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(e.totalCredit)}</td><td className={`lg-fs-base lg-finance-workspace__journal-entry-cell ${(e.balanced) ? 'lg-finance-workspace__td-i23--v1a' : 'lg-finance-workspace__td-i23--v1b'}`}>{e.balanced ? '✓' : '✗ out of balance'}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

// ---- Commitments ------------------------------------------------------------
function Commitments({ canEdit }: { canEdit: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [add, setAdd] = useState(false);
  const [f, setF] = useState<any>({ accountCode: '', amount: '', description: '' });
  const [error, setError] = useState<string | null>(null);
  /* The register's OWN load failure, kept apart from `error` (which also carries
     the write and picker failures on this screen). A grid that is handed a
     catch-all says "the register could not be read" when what actually failed
     was a save. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.finCommitments().then((r) => { setRows(r); setLoadErr(null); }).catch((e) => { setRows([]); setLoadErr(e.message); });
  useEffect(() => {
    load();
    api.finAccounts().then((a) => setAccounts(a.filter((x: any) => x.accountType === 'expense' && x.parentCode != null)))
      .catch((e: any) => setError(`The expense accounts could not be loaded, so no account can be chosen on a commitment. ${e?.message || ''}`.trim()));
  }, []);
  async function save() { try { await api.finSaveCommitment({ accountCode: f.accountCode, amount: Number(f.amount), description: f.description }); setAdd(false); setF({ accountCode: '', amount: '', description: '' }); load(); } catch (e: any) { setError(e.message); } }
  async function setStatus(id: string, status: string) { try { await api.finSetCommitmentStatus(id, status); load(); } catch (e: any) { setError(e.message); } }
  return (
    <Panel title="Commitments" blurb="Purchase-order commitments reserve budget before the invoice arrives, so a manager sees what's truly left to spend (budget − actual − committed). Liquidate a commitment when its invoice is paid.">
      {(error || loadErr) && <div className="lg-err" role="alert">{error || loadErr}</div>}
      {canEdit && <div className="lg-mb-3"><button className="lg-btn" onClick={() => setAdd(true)}>New commitment</button></div>}
      {add && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-4 lg-p-3 lg-finance-workspace__commitments-panel">
          <div><label className="lg-label" htmlFor={form.id('accountCode')}>Account<RequiredMark /></label><select {...form.require('accountCode', 'Account', f.accountCode)} className="lg-input lg-finance-workspace__select-i3" value={f.accountCode} onChange={(e) => setF({ ...f, accountCode: e.target.value })}><option value="">— expense account —</option>{accounts.map((a) => <option key={a.id} value={a.code}>{a.code} · {a.name}</option>)}</select></div>
          <div><label className="lg-label" htmlFor={form.id('amount')}>Amount<RequiredMark /></label><input {...form.require('amount', 'Amount', Number(f.amount) ? f.amount : '')} className="lg-input lg-finance-workspace__commitments-input" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.00" /></div>
          <div className="lg-flex-1 lg-finance-workspace__div-i25"><label className="lg-label">Description</label><input className="lg-input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. Grader hire PO" /></div>
          <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
          <button {...form.saveButton(save)} className="lg-btn">Save</button>
          {form.whyDisabled}
        </div>
      )}
      <DataGrid gridId="fin-commitments" rows={rows} error={loadErr}
        columns={[
          { key: 'reference', label: 'Reference' },
          { key: 'account', label: 'Account', value: (cm: any) => `${cm.accountCode} ${cm.accountName}`, render: (cm: any) => `${cm.accountCode} · ${cm.accountName}` },
          { key: 'description', label: 'Description' },
          { key: 'amount', label: 'Amount', align: 'right' as const, render: (cm: any) => fmtMoney(cm.amount) },
          { key: 'committedDate', label: 'Date', render: (cm: any) => fmtDate(cm.committedDate) },
          { key: 'status', label: 'Status', render: (cm: any) => <span className="lg-capitalize lg-finance-workspace__span-i26" style={cssVars({ '--lg-finance-workspace-i26-color': cssPx(cm.status === 'open' ? 'var(--lg-orange-700-8)' : cm.status === 'liquidated' ? 'var(--lg-green-750)' : MUT) })}>{cm.status}</span> },
        ]}
        actions={canEdit ? [
          { label: 'Liquidate', onClick: (cm: any) => setStatus(cm.id, 'liquidated'), hide: (cm: any) => cm.status !== 'open' },
          { label: 'Cancel', onClick: (cm: any) => setStatus(cm.id, 'cancelled'), hide: (cm: any) => cm.status !== 'open' },
        ] : undefined}
        empty={emptyState('No commitments recorded.', 'A commitment is money promised but not yet spent, usually by a purchase order. They appear here as orders are raised, so the budget shows what is already spoken for.')} />
    </Panel>
  );
}

// ---- Year-End Close ---------------------------------------------------------
function YearEndClose({ canEdit }: { canEdit: boolean }) {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [is, setIs] = useState<any>(null);
  const [reserves, setReserves] = useState<any[]>([]);
  const [appr, setAppr] = useState<Record<string, string>>({});
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  /* All three swallowed, on the one irreversible action in the module. A missing
     reserve list silently drops appropriations from the close, and a missing
     income statement hides the result being closed. */
  useEffect(() => {
    api.rateYears().then((y) => { setYears(y); const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setYearId(cur.id); })
      .catch((e: any) => setError(`The financial years could not be loaded. ${e?.message || ''}`.trim()));
    api.finAccounts().then((a) => setReserves(a.filter((x: any) => x.accountType === 'equity' && x.code !== '3100' && x.parentCode != null)))
      .catch((e: any) => setError(`The reserve accounts could not be loaded, so no appropriation can be made as part of this close. Do not close the year until they load. ${e?.message || ''}`.trim()));
  }, []);
  useEffect(() => {
    if (!yearId) return;
    api.finIncomeStatement(yearId).then((r) => { setIs(r); })
      .catch((e: any) => { setIs(null); setError(`The result for this year could not be read, so the figure about to be closed is not shown. ${e?.message || ''}`.trim()); });
  }, [yearId]);
  const year = years.find((y) => y.id === yearId);
  const closed = year?.status === 'closed';
  async function close() {
    setError(null); setConfirm(false);
    try { const r = await api.finCloseYear(yearId, reserves.map((rv) => ({ accountCode: rv.code, amount: Number(appr[rv.code] || 0) })).filter((a) => a.amount > 0)); setResult(r); api.rateYears().then(setYears); } catch (e: any) { setError(e.message); }
  }
  return (
    <Panel title="Year-end close" blurb="At the end of the financial year, close the books: the operating result is rolled into accumulated surplus and the year is locked. You can appropriate part of the surplus into reserves at the same time.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {result && <div className="lg-banner lg-finance-workspace__journal-entry-panel" role="status">Closed {result.yearCode}: result {fmtMoney(result.netResult)} rolled to accumulated surplus (journal {result.closeJournal}{result.appropriationJournal ? `, appropriation ${result.appropriationJournal}` : ''}).</div>}
      <div className="lg-mb-4">
        <label className="lg-label">Financial year</label>
        <select className="lg-input lg-finance-workspace__select-i12" value={yearId} onChange={(e) => { setYearId(e.target.value); setResult(null); }}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.status === 'closed' ? ' (closed)' : ''}</option>)}</select>
      </div>
      {is && (
        <div className="lg-p-4 lg-mb-4 lg-finance-workspace__year-end-close-box">
          <div className="lg-flex lg-justify-between lg-finance-workspace__year-end-close-block"><span>Total income</span><b>{fmtMoney(is.totalIncome)}</b></div>
          <div className="lg-flex lg-justify-between lg-finance-workspace__year-end-close-block"><span>Total expenses</span><b>{fmtMoney(is.totalExpenses)}</b></div>
          <div className={`lg-flex lg-justify-between lg-fw-800 lg-finance-workspace__year-end-close-box-2 ${(is.netResult >= 0) ? 'lg-finance-workspace__div-i28--v1a' : 'lg-finance-workspace__div-i28--v1b'}`}><span>{is.netResult >= 0 ? 'Operating surplus' : 'Operating deficit'}</span><span>{fmtMoney(is.netResult)}</span></div>
        </div>
      )}
      {closed ? <div className="lg-banner" role="status">This year is closed.</div> : canEdit && (
        <>
          {reserves.length > 0 && (
            <div className="lg-mb-4">
              <div className="lg-label lg-mb-2" >Appropriate to reserves (optional)</div>
              {reserves.map((rv) => (
                <div key={rv.code} className="lg-flex lg-gap-3 lg-items-center lg-mb-2">
                  <span className="lg-fs-md lg-finance-workspace__span-i29">{rv.code} · {rv.name}</span>
                  {/* The reserve beside the box is its label and was tied to
                      nothing, so the naming pass in a11y.ts fell back to the
                      placeholder and every box on this screen was called
                      "0.00". The reserve's own words are the name now. */}
                  <input aria-label={`Appropriate to ${rv.code} · ${rv.name}`} className="lg-input lg-text-right lg-finance-workspace__year-end-close-input" value={appr[rv.code] || ''} onChange={(e) => setAppr({ ...appr, [rv.code]: e.target.value })} placeholder="0.00" />
                </div>
              ))}
            </div>
          )}
          {!confirm ? <button className="lg-btn" onClick={() => setConfirm(true)}>Close {year?.code}…</button> : (
            <div className="lg-flex lg-gap-3 lg-items-center">
              <span className="lg-text-danger lg-fs-base">This locks {year?.code} and posts the closing journal. Continue?</span>
              <button className="lg-btn--ghost" onClick={() => setConfirm(false)}>Cancel</button>
              <button className="lg-btn lg-finance-workspace__journal-view-btn" onClick={close}>Close the year</button>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

// ---- Reports ----------------------------------------------------------------
function Reports() {
  const items = [
    { kind: 'chart-of-accounts', label: 'Chart of Accounts', blurb: 'The full account list, grouped by type.' },
    { kind: 'trial-balance', label: 'Trial Balance', blurb: 'Every account balance as a debit or credit.' },
    { kind: 'general-ledger', label: 'General Ledger detail', blurb: 'Every posting by account with a running balance.' },
  ] as const;
  const [open, setOpen] = useState<{ kind: any; label: string } | null>(null);
  return (
    <Panel title="Standard reports" blurb="General-ledger reports. Each opens in a preview here — print, save as PDF, or export to Excel from the toolbar.">
      <div className="lg-flex lg-col lg-gap-3 lg-finance-workspace__reports-col">
        {items.map((it) => (
          <div key={it.kind} className="lg-flex lg-items-center lg-justify-between lg-finance-workspace__reports-box">
            <div><div className="lg-fw-700 lg-text-brand">{it.label}</div><div className="lg-hint">{it.blurb}</div></div>
            <button className="lg-btn" onClick={() => setOpen({ kind: it.kind, label: it.label })}>Open</button>
          </div>
        ))}
      </div>
      {open && <ReportViewer title={open.label} htmlUrl={api.finReportUrl(open.kind)} csvUrl={api.finReportCsvUrl(open.kind)} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

// ---- Income by function -----------------------------------------------------
function ByFunction() {
  const [d, setD] = useState<any>(null);
  const [report, setReport] = useState(false);
  /* Swallowed, this left "Loading…" on the screen for ever. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.finByFunction().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  return (
    <Panel title="Income & expenses by function" blurb="The council's result split by function (the NSW principal-activities view used for Special Schedule 2). Postings inherit a function from their account or category; rates and general-purpose income sit under 'Unassigned'.">
      {err && <div className="lg-err" role="alert">The by-function view could not be produced. {err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Function</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Income</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Expenses</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Net result</th></tr></thead>
          <tbody>
            {d.functions.map((f: any) => (
              <tr key={f.code}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{f.name}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(f.income)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(f.expenses)}</td><td className={`lg-fw-600 lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell ${(f.net >= 0) ? 'lg-finance-workspace__td-i30--v1a' : 'lg-finance-workspace__td-i30--v1b'}`}>{fmtMoney(f.net)}</td></tr>
            ))}
            {!d.functions.length && <tr><td colSpan={4} className="lg-empty">No income or expenses posted yet.</td></tr>}
          </tbody>
          <tfoot><tr className="lg-fw-800 lg-finance-workspace__by-function-row"><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Total</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(d.totals.income)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(d.totals.expenses)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(d.totals.net)}</td></tr></tfoot>
        </table>
      )}
      <div className="lg-mt-4 lg-flex lg-gap-3">
        <button className="lg-btn--ghost" onClick={() => setReport(true)}>Open printable report</button>
        <a href={api.finReportCsvUrl('by-function')} className="lg-btn--ghost lg-finance-workspace__by-function-link">Export to Excel</a>
      </div>
      {report && <ReportViewer title="Income & expenses by function" htmlUrl={api.finReportUrl('by-function')} csvUrl={api.finReportCsvUrl('by-function')} onClose={() => setReport(false)} />}
    </Panel>
  );
}

// ---- Cost centres -----------------------------------------------------------
function CostCentres({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* The register's OWN load failure, kept apart from `error` (which also carries
     the write and picker failures on this screen). A grid that is handed a
     catch-all says "the register could not be read" when what actually failed
     was a save. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.finCostCentres().then((r) => { setRows(r); setLoadErr(null); }).catch((e) => { setRows([]); setLoadErr(e.message); });
  useEffect(() => { load(); }, []);
  async function save() { try { await api.finSaveCostCentre(edit); setEdit(null); load(); } catch (e: any) { setError(e.message); } }
  async function del(id: string) { try { await api.finDeleteCostCentre(id); load(); } catch (e: any) { setError(e.message); } }
  return (
    <Panel title="Cost centres / functions" blurb="The first part of the account number (Cost Centre-Natural Account-Project-Sub Project), four digits. The standard NSW functions are provided and every Org Structure unit with a cost centre number has its own; link each to its unit under Budget Preparation, Responsibility.">
      {(error || loadErr) && <div className="lg-err" role="alert">{error || loadErr}</div>}
      <DataGrid gridId="fin-costcentres" rows={rows} error={loadErr}
        columns={[
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'kind', label: 'Kind', render: (r: any) => <span className="lg-capitalize">{String(r.kind).replace('_', ' ')}</span> },
          /* Build 50: the Org Structure unit whose managers prepare its budget, and the code it had before codes became numeric. */
          { key: 'orgUnit', label: 'Org Structure unit' },
          /* Build 58 (Changes v18): the unit's level in its own structure's level names. */
          { key: 'orgUnitLevel', label: 'Level' },
          { key: 'orgStructure', label: 'Structure', defaultHidden: true },
          { key: 'legacyCode', label: 'Previous code' },
        ]}
        onCreate={canEdit ? () => setEdit({ kind: 'function', isActive: true, sortOrder: 100 }) : undefined} createLabel="New cost centre"
        actions={canEdit ? [{ label: 'Edit', onClick: (r: any) => setEdit(r) }, { label: 'Delete', onClick: (r: any) => del(r.id) }] : undefined}
        onRowClick={canEdit ? (r: any) => setEdit(r) : undefined} empty={emptyState('No cost centres yet.', 'A cost centre is the part of the council a cost belongs to, which is how a manager sees their own budget. Add them before you start posting.')} />
      {edit && <CostCentreDialog value={edit} onChange={setEdit} onClose={() => setEdit(null)} onSave={save} />}
    </Panel>
  );
}

/* Lifted out of the screen above so it can hold `useDialog`: the hook has to
 * mount and unmount with the dialog, and a hook called from the screen would
 * have run for the whole life of the register. As a plain overlay this
 * announced nothing, left focus on the row behind it, let Tab walk into the
 * covered register and ignored Escape. */
function CostCentreDialog({ value, onChange, onClose, onSave }: { value: any; onChange: (v: any) => void; onClose: () => void; onSave: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const form = useDialogForm();
  return (
    <Drawer title={value.id ? 'Edit cost centre' : 'New cost centre'} onClose={onClose}>
        {form.banner}
        {form.requiredLegend}
        <div className="lg-flex lg-gap-3">
          <div><label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label><input {...form.require('code', 'Code', value.code)} className="lg-input lg-finance-workspace__journal-entry-input" value={value.code || ''} inputMode="numeric" placeholder="0001 to 9999" onChange={(e) => onChange({ ...value, code: e.target.value.replace(/[^0-9]/g, '').slice(0, 4) })} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', value.name)} className="lg-input" value={value.name || ''} onChange={(e) => onChange({ ...value, name: e.target.value })} /></div>
        </div>
        <div className="lg-mt-3"><label className="lg-label">Kind</label><select className="lg-input" value={value.kind || 'function'} onChange={(e) => onChange({ ...value, kind: e.target.value })}><option value="function">Function</option><option value="cost_centre">Cost centre</option></select></div>
        <div className="lg-flex lg-justify-end lg-items-center lg-gap-3 lg-mt-4">{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(onSave)} className="lg-btn">Save</button></div>
      </Drawer>
  );
}

// ---- BAS / GST worksheet ----------------------------------------------------
function BasWorksheet() {
  const today = new Date();
  const [from, setFrom] = useState(new Date(today.getFullYear(), today.getMonth() - 2, 1).toISOString().slice(0, 10));
  const [to, setTo] = useState(today.toISOString().slice(0, 10));
  const [d, setD] = useState<any>(null);
  const [w1, setW1] = useState('');
  const [w2, setW2] = useState('');
  const [held, setHeld] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const loadHeld = () => api.finWithholdingBalance().then((r) => setHeld(r.balance))
    .catch((e: any) => setError(`The PAYG withholding held could not be read, so the amount available to remit is not shown. ${e?.message || ''}`.trim()));
  const load = () => { api.finBas(from, to).then((b) => { setD(b); setW1(String(b.w1Wages || '')); setW2(String(b.w2Withheld || '')); }).catch((e) => setError(e.message)); loadHeld(); };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  async function savePayg() { setError(null); setFlash(null); try { await api.finSaveBasPeriod({ from, to, w1Wages: Number(w1 || 0), w2Withheld: Number(w2 || 0) }); setFlash('PAYG figures saved for this period.'); load(); } catch (e: any) { setError(e.message || String(e)); } }
  async function remit() { setError(null); setFlash(null); try { const r = await api.finRemitWithholding({}); setFlash(`Remitted ${fmtMoney(r.remitted)} of PAYG withholding to the ATO.`); loadHeld(); } catch (e: any) { setError(e.message || String(e)); } }
  const Row = ({ label, value, strong, grp }: any) => grp
    ? <tr><td colSpan={2} className="lg-fw-700 lg-text-brand lg-fs-base lg-finance-workspace__row-cell">{label}</td></tr>
    : <tr className={`${((strong)) ? 'lg-finance-workspace__tr-i24--v1a' : ''}`}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{label}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(value)}</td></tr>;
  return (
    <Panel title="BAS — Business Activity Statement" blurb="The full BAS: GST (G1, G10, G11, 1A, 1B) plus PAYG withholding (W1/W2 recorded for the period, W4 no-ABN withholding computed from supplier payments). Transcribe the labels straight onto the ATO form.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4 lg-wrap">
        <div><label className="lg-label">From</label><DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="lg-label">To</label><DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <button className="lg-btn" onClick={load}>Update</button>
        <a href={api.finBasReportUrl(from, to)} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-finance-workspace__by-function-link">Print BAS</a>
      </div>
      {d && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-items-start">
          <table className="lg-collapse lg-flex-1 lg-finance-workspace__table-i31">
            <thead><tr><th className="lg-th--last">Label</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Amount</th></tr></thead>
            <tbody>
              <Row grp label="GST" />
              <Row label="G1 · Total sales (incl. GST)" value={d.g1TotalSales} />
              <Row label="G10 · Capital purchases (incl. GST)" value={d.g10CapitalPurchases} />
              <Row label="G11 · Non-capital purchases (incl. GST)" value={d.g11NonCapitalPurchases} />
              <Row label="1A · GST on sales" value={d.gstOnSales} />
              <Row label="1B · GST on purchases (input credits)" value={d.gstOnPurchases} />
              <Row grp label="PAYG withholding" />
              <Row label="W1 · Salary, wages & other payments" value={d.w1Wages} />
              <Row label="W2 · Amounts withheld from W1" value={d.w2Withheld} />
              <Row label="W4 · Withheld — no ABN quoted (computed)" value={d.w4NoAbnWithheld} />
              <Row label={d.netToAto >= 0 ? 'Amount payable to the ATO (1A + W2 + W4 − 1B)' : 'Amount refundable from the ATO'} value={Math.abs(d.netToAto)} strong />
            </tbody>
          </table>
          <div className="lg-p-4 lg-finance-workspace__bas-worksheet-card">
            <div className="lg-fw-700 lg-text-brand lg-mb-2">Record PAYG (W1/W2)</div>
            <div className="lg-hint">Payroll runs in a separate system — enter the W1/W2 figures for this period.</div>
            <div className="lg-mt-3"><label className="lg-label">W1 · Wages</label><input type="number" className="lg-input" value={w1} onChange={(e) => setW1(e.target.value)} /></div>
            <div><label className="lg-label">W2 · Withheld</label><input type="number" className="lg-input" value={w2} onChange={(e) => setW2(e.target.value)} /></div>
            <button className="lg-btn lg-mt-2" onClick={savePayg}>Save PAYG</button>
            {held != null && held > 0.005 && (
              <div className="lg-mt-4 lg-pt-3 lg-finance-workspace__bas-worksheet-box">
                <div className="lg-hint">No-ABN withholding held (a/c 2210)</div>
                <div className="lg-fw-800 lg-text-danger lg-fs-xl">{fmtMoney(held)}</div>
                <button className="lg-btn--ghost lg-mt-2 lg-fs-md lg-finance-workspace__bas-worksheet-btn" onClick={remit}>Remit to ATO</button>
              </div>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

function Tpar() {
  const [year, setYear] = useState('');
  const [d, setD] = useState<any>(null);
  const [report, setReport] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.finTpar(year).then(setD).catch((e) => setError(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [year]);
  const cur = (() => { const dt = new Date(); const y = dt.getUTCFullYear(); const sy = dt.getUTCMonth() >= 6 ? y : y - 1; return sy; })();
  const years = []; for (let y = cur; y >= cur - 5; y--) years.push(`${y}/${String((y + 1) % 100).padStart(2, '0')}`);
  return (
    <Panel title="Taxable Payments Annual Report (TPAR)" blurb="Payments made to contractors during a financial year (payments basis), with the GST included and any no-ABN amount withheld — the annual report councils lodge with the ATO for relevant contractor payments.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4 lg-wrap">
        <div><label className="lg-label">Financial year</label><select className="lg-input lg-finance-workspace__year-end-close-input" value={year || (d?.financialYear ?? '')} onChange={(e) => setYear(e.target.value)}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></div>
        <button className="lg-btn" onClick={() => setReport(true)}>Open report (print / PDF)</button>
        <a href={api.finTparCsvUrl(year || d?.financialYear)} className="lg-btn--ghost lg-finance-workspace__by-function-link">Export to Excel</a>
      </div>
      {d && (
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Payee</th><th className="lg-th--last">ABN</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Gross paid</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">GST incl.</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Tax withheld</th></tr></thead>
          <tbody>
            {d.suppliers.map((s: any) => (
              <tr key={s.id}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{s.name}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{s.abn || <span className="lg-text-danger lg-fw-700">NO ABN</span>}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(s.grossPaid)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(s.gstIncluded)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{s.taxWithheld ? <span className="lg-text-danger lg-fw-600">{fmtMoney(s.taxWithheld)}</span> : '—'}</td></tr>
            ))}
            {!d.suppliers.length && <tr><td colSpan={5} className="lg-empty">No reportable contractor payments in this year.</td></tr>}
          </tbody>
          {d.suppliers.length > 0 && <tfoot><tr className="lg-fw-800 lg-finance-workspace__tpar-row"><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Total ({d.count} payees)</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell"></td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(d.totals.grossPaid)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(d.totals.gstIncluded)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(d.totals.taxWithheld)}</td></tr></tfoot>}
        </table>
      )}
      {report && <ReportViewer title={`TPAR — ${year || d?.financialYear || ''}`} htmlUrl={api.finTparReportUrl(year || d?.financialYear)} csvUrl={api.finTparCsvUrl(year || d?.financialYear)} onClose={() => setReport(false)} />}
    </Panel>
  );
}

// ---- Bank reconciliation ----------------------------------------------------
function BankReconciliation({ canEdit }: { canEdit: boolean }) {
  const [accounts, setAccounts] = useState<any[]>([]);
  const [recs, setRecs] = useState<any[]>([]);
  const [open, setOpen] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState<any | null>(null);
  /* The register's OWN load failure, kept apart from `error` (which also carries
     the write and picker failures on this screen). A grid that is handed a
     catch-all says "the register could not be read" when what actually failed
     was a save. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.finBankRecs().then((r) => { setRecs(r); setLoadErr(null); }).catch((e) => { setRecs([]); setLoadErr(e.message); });
  useEffect(() => {
    load();
    api.finBankAccounts().then(setAccounts)
      .catch((e: any) => setError(`The bank accounts could not be loaded, so none can be chosen on a new reconciliation. ${e?.message || ''}`.trim()));
  }, []);
  const openRec = (id: string) => api.finBankRec(id).then(setOpen).catch((e) => setError(e.message));
  async function create() { try { const r = await api.finCreateBankRec(creating); setCreating(null); load(); openRec(r.id); } catch (e: any) { setError(e.message); } }
  if (open) return <BankRecDetail rec={open} canEdit={canEdit} onReload={() => openRec(open.id)} onClose={() => { setOpen(null); load(); }} />;
  return (
    <Panel title="Bank reconciliation" blurb="Prove the general ledger's bank account agrees with the bank statement. Import the statement, match it to the ledger, and anything left unmatched is an unpresented item.">
      {(error || loadErr) && <div className="lg-err" role="alert">{error || loadErr}</div>}
      <DataGrid gridId="fin-bankrec" rows={recs} error={loadErr} onRowClick={(r) => openRec(r.id)}
        columns={[
          { key: 'account', label: 'Account', value: (r: any) => `${r.accountCode} ${r.accountName}`, render: (r: any) => `${r.accountCode} · ${r.accountName}` },
          { key: 'statementDate', label: 'Statement date', render: (r: any) => fmtDate(r.statementDate) },
          { key: 'statementBalance', label: 'Statement balance', align: 'right' as const, render: (r: any) => fmtMoney(r.statementBalance) },
          { key: 'status', label: 'Status', render: (r: any) => r.status === 'completed' ? <span className="lg-fw-700 lg-finance-workspace__bank-reconciliation-text">✓ Completed</span> : 'In progress' },
        ]}
        onCreate={canEdit ? () => setCreating({ accountCode: '1100', statementDate: new Date().toISOString().slice(0, 10), statementBalance: '' }) : undefined} createLabel="New reconciliation"
        actions={[{ label: 'Open', onClick: (r: any) => openRec(r.id) }]} empty={emptyState('No bank reconciliations yet.', 'A reconciliation matches the council\'s bank statement against the ledger and proves the two agree. Start one by importing a statement.')} />
      {creating && <NewReconciliationDialog value={creating} accounts={accounts} onChange={setCreating} onClose={() => setCreating(null)} onCreate={create} />}
    </Panel>
  );
}

/* Lifted out of the screen above so it can hold `useDialog`. See the note on
 * CostCentreDialog. */
function NewReconciliationDialog({ value, accounts, onChange, onClose, onCreate }: { value: any; accounts: any[]; onChange: (v: any) => void; onClose: () => void; onCreate: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  return (
    <Drawer title="New reconciliation" onClose={onClose}>
        <label className="lg-label">Bank account</label><select className="lg-input" value={value.accountCode} onChange={(e) => onChange({ ...value, accountCode: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.code}>{a.code} · {a.name}</option>)}</select>
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div><label className="lg-label">Statement date</label><DateInput type="date" className="lg-input" value={value.statementDate} onChange={(e) => onChange({ ...value, statementDate: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-label">Closing balance</label><input className="lg-input" value={value.statementBalance} onChange={(e) => onChange({ ...value, statementBalance: e.target.value })} placeholder="0.00" /></div>
        </div>
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" onClick={onCreate}>Create</button></div>
      </Drawer>
  );
}
function BankRecDetail({ rec, canEdit, onReload, onClose }: any) {
  const [error, setError] = useState<string | null>(null);
  const [paste, setPaste] = useState('');
  const { setFlash, flashRegion } = useFlash();
  async function importLines() {
    setError(null);
    // parse pasted CSV: date,description,amount  (amount +in / -out)
    const rows = paste.split('\n').map((ln) => ln.trim()).filter(Boolean).map((ln) => {
      const p = ln.split(/[\t,]/).map((x) => x.trim());
      return { txnDate: p[0], description: p[1] || '', amount: Number(p[2] || p[1]) };
    }).filter((r) => !isNaN(r.amount) && r.amount !== 0);
    if (!rows.length) { setError('Paste lines as: date, description, amount (deposits positive, withdrawals negative).'); return; }
    try { await api.finImportBankLines(rec.id, rows); setPaste(''); onReload(); } catch (e: any) { setError(e.message); }
  }
  async function auto() { try { const r = await api.finBankAutoMatch(rec.id); setFlash(`Matched ${r.matched} line${r.matched === 1 ? '' : 's'}.`); onReload(); } catch (e: any) { setError(e.message); } }
  async function match(lineId: string, entryId: string) { try { await api.finBankMatchLine(lineId, entryId); onReload(); } catch (e: any) { setError(e.message); } }
  async function unmatch(lineId: string) { try { await api.finBankUnmatchLine(lineId); onReload(); } catch (e: any) { setError(e.message); } }
  async function complete() { try { await api.finCompleteBankRec(rec.id); onClose(); } catch (e: any) { setError(e.message); } }
  const done = rec.status === 'completed';
  return (
    <Panel title={`Bank reconciliation · ${rec.accountCode} ${rec.accountName}`} blurb={`Statement dated ${fmtDate(rec.statementDate)} · closing balance ${fmtMoney(rec.statementBalance)}.`}>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {flashRegion}
      <div className="lg-flex lg-gap-4 lg-wrap lg-mb-4">
        {[['Ledger (book) balance', rec.bookBalance], ['Cleared balance', rec.clearedBalance], ['Outstanding (unpresented)', rec.outstanding], ['Difference', rec.difference]].map(([l, v]: any) => (
          <div key={l} className="lg-finance-workspace__bank-rec-detail-box lg-finance-workspace__div-i32">
            <div className="lg-fs-sm lg-text-muted lg-uppercase lg-fw-600 lg-finance-workspace__bank-rec-detail-text">{l}</div>
            <div className="lg-fs-xl lg-fw-800 lg-finance-workspace__div-i33" style={cssVars({ '--lg-finance-workspace-i33-color': cssPx(l === 'Difference' ? (Math.abs(v) < 0.01 ? 'var(--lg-green-750)' : 'var(--lg-danger-text)') : PURPLE) })}>{fmtMoney(v)}</div>
          </div>
        ))}
        <div className="lg-finance-workspace__bank-rec-detail-block">{rec.balanced ? badge(true) : <span className="lg-text-danger lg-fs-md lg-fw-600">Out by {fmtMoney(Math.abs(rec.difference))}</span>}</div>
      </div>
      {!done && canEdit && (
        <BankFilesPanel recId={rec.id} canEdit={canEdit} onLoaded={onReload} />
      )}
      {!done && canEdit && (
        <div className="lg-flex lg-gap-3 lg-mb-4 lg-wrap lg-items-start">
          <div className="lg-flex-1 lg-finance-workspace__div-i34">
            <label className="lg-label">Paste statement lines (date, description, amount — deposits +, withdrawals −)</label>
            <textarea className="lg-input lg-fs-sm lg-finance-workspace__bank-rec-detail-textarea" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'2026-06-30, EFT receipt, 250.00\n2026-06-30, Supplier payment, -110.00'} />
          </div>
          <div className="lg-flex lg-gap-2 lg-items-end lg-pt-5">
            <button className="lg-btn--ghost" onClick={importLines}>Import</button>
            <button className="lg-btn" onClick={auto}>Auto-match</button>
          </div>
        </div>
      )}
      <div className="lg-flex lg-gap-5 lg-wrap">
        <div className="lg-flex-1 lg-finance-workspace__div-i8">
          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-mb-2">Statement lines</div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Description</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Amount</th><th className="lg-th--last">Matched</th></tr></thead>
            <tbody>
              {(rec.lines || []).map((l: any) => (
                <tr key={l.id}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{fmtDate(l.txnDate)}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{l.description}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(l.amount)}</td>
                  <td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{l.isMatched ? <span className="lg-finance-workspace__bank-reconciliation-text">✓ {l.matchedJournal}{!done && canEdit && <button className="lg-btn--sm lg-ml-2" aria-label={`Unmatch ${l.description} from ${l.matchedJournal}`} onClick={() => unmatch(l.id)}><span aria-hidden="true">✕</span></button>}</span> : <UnmatchedPicker line={l} unmatched={rec.unmatched} onMatch={match} disabled={done || !canEdit} />}</td></tr>
              ))}
              {!(rec.lines || []).length && <tr><td colSpan={4} className="lg-empty">No statement lines imported.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="lg-flex-1 lg-finance-workspace__div-i34">
          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-mb-2">Unpresented ledger entries</div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Journal</th><th className="lg-th--last">Detail</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Amount</th></tr></thead>
            <tbody>
              {(rec.unmatched || []).map((e: any) => (
                <tr key={e.id}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{fmtDate(e.date)}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{e.journalNumber}</td><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{e.narration}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(e.signed)}</td></tr>
              ))}
              {!(rec.unmatched || []).length && <tr><td colSpan={4} className="lg-empty">Everything is presented.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div className="lg-flex lg-justify-between lg-mt-5">
        <button className="lg-btn--ghost" onClick={onClose}>← Back</button>
        {/* LEFT DEAD DELIBERATELY: a reconciliation that does not balance cannot be
            completed, and the difference is shown in figures on this screen. What is
            missing is a matched transaction, not a field. */}
        {!done && canEdit && <button className="lg-btn" title="The reconciliation does not balance yet, so match the outstanding transactions first." disabled={!rec.balanced} onClick={complete}>Complete reconciliation</button>}
        {done && <span className="lg-fw-700 lg-finance-workspace__bank-reconciliation-text">✓ Completed</span>}
      </div>
    </Panel>
  );
}
function UnmatchedPicker({ line, unmatched, onMatch, disabled }: any) {
  const cands = (unmatched || []).filter((e: any) => Math.abs(Number(e.signed) - Number(line.amount)) < 0.01);
  if (disabled) return <span className="lg-hint">—</span>;
  if (!cands.length) return <span className="lg-text-danger lg-fs-sm">no match</span>;
  return (
    <select aria-label="Match this line to a statement entry" className="lg-input lg-fs-sm lg-finance-workspace__select-i37" defaultValue="" onChange={(e) => e.target.value && onMatch(line.id, e.target.value)}>
      <option value="">Match…</option>
      {cands.map((e: any) => <option key={e.id} value={e.id}>{e.journalNumber} · {fmtMoney(e.signed)}</option>)}
    </select>
  );
}

// ---- Annual Financial Statements (GPFS) -------------------------------------
const SUBS: Array<{ key: string; label: string }> = [
  { key: 'income', label: 'Income Statement' },
  { key: 'position', label: 'Financial Position' },
  { key: 'cash', label: 'Cash Flows' },
  { key: 'equity', label: 'Changes in Equity' },
  { key: 'ss2', label: 'Special Schedule 2' },
  { key: 'ss7', label: 'Special Schedule 7' },
  { key: 'notes', label: 'Notes' },
  { key: 'ratios', label: 'Performance Ratios' },
];

function AnnualStatements() {
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState<string | undefined>(undefined);
  const [data, setData] = useState<any>(null);
  const [sub, setSub] = useState('income');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { api.stmtYears().then(setYears).catch((e: any) => setErr(`The financial years could not be loaded. ${e?.message || ''}`.trim())); }, []);
  useEffect(() => { setData(null); setErr(null); api.stmtAnnual(yearId).then(setData).catch((e) => setErr(String(e.message || e))); }, [yearId]);

  const cy = data?.year?.code || '';
  const pyc = data?.priorYear?.code || '—';
  const cmp = (arr: any[] | undefined, code: string) => arr?.find((x) => x.code === code)?.amount ?? 0;
  const cmpL = (arr: any[] | undefined, label: string) => arr?.find((x) => x.label === label)?.amount ?? 0;

  const Head = () => (<thead><tr><th className="lg-th--last"></th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">{cy}</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">{pyc}</th></tr></thead>);
  const Row = ({ label, cur, prior, bold, indent, tone }: { label: string; cur: number | null; prior: number | null; bold?: boolean; indent?: number; tone?: string }) => (
    <tr className={`${((bold)) ? 'lg-finance-workspace__tr-i27--v1a' : ''}`}>
      <td className="lg-fs-base lg-finance-workspace__row-cell-2 lg-finance-workspace__td-i38" style={cssVars({ '--lg-finance-workspace-i38-padding-left': cssPx(12 + (indent || 0) * 16), '--lg-finance-workspace-i38-color': cssPx(tone) })}>{label}</td>
      <td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell lg-finance-workspace__td-i39" style={cssVars({ '--lg-finance-workspace-i39-color': cssPx(tone) })}>{cur == null ? '' : fmtMoney(cur)}</td>
      <td className="lg-text-muted lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{prior == null ? '' : fmtMoney(prior)}</td>
    </tr>
  );

  return (
    <Panel title="Annual Financial Statements (GPFS)" blurb="The NSW general-purpose financial statements, prepared from the ledger with prior-year comparatives. Every statement reconciles to the general ledger.">
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4 lg-wrap">
        <label className="lg-fs-md lg-finance-workspace__annual-statements-label">Financial year&nbsp;
          <select className="lg-input lg-mb-0 lg-inline-block lg-finance-workspace__annual-statements-select" value={yearId ?? ''} onChange={(e) => setYearId(e.target.value || undefined)}>
            <option value="">Current ({years.find((y) => y.isCurrent)?.code || '…'})</option>
            {years.map((y) => <option key={y.id} value={y.id}>{y.label || y.code}{y.isCurrent ? ' (current)' : ''}</option>)}
          </select>
        </label>
        <a href={api.stmtAnnualPrintUrl(yearId)} target="_blank" rel="noreferrer" className="lg-btn lg-finance-workspace__by-function-link">Print full package ↗</a>
      </div>

      {err && <div className="lg-err" role="alert">{err}</div>}
      {!data ? <div className="lg-text-muted lg-p-5">Loading…</div> : (<>
        <div className="lg-flex lg-gap-1 lg-wrap lg-mb-4 lg-finance-workspace__annual-statements-box">
          {SUBS.map((s) => (
            <button key={s.key} onClick={() => setSub(s.key)} className={`lg-pointer lg-fs-md lg-finance-workspace__annual-statements-btn lg-finance-workspace__button-i40 ${(sub === s.key) ? 'lg-finance-workspace__button-i40--v1a' : 'lg-finance-workspace__button-i40--v1b'}`}>{s.label}</button>
          ))}
        </div>

        {sub === 'income' && (() => { const c = data.incomeStatement.current, p = data.incomeStatement.comparative; return (
          <table className="lg-w-full lg-collapse lg-finance-workspace__annual-statements-table"><Head /><tbody>
            <Row label="Income from continuing operations" cur={null} prior={null} bold />
            {c.income.map((r: any) => <Row key={r.code} label={r.name} cur={r.amount} prior={cmp(p?.income, r.code)} indent={1} />)}
            <Row label="Total income" cur={c.totalIncome} prior={p?.totalIncome ?? null} bold />
            <Row label="Expenses from continuing operations" cur={null} prior={null} bold />
            {c.expenses.map((r: any) => <Row key={r.code} label={r.name} cur={r.amount} prior={cmp(p?.expenses, r.code)} indent={1} />)}
            <Row label="Total expenses" cur={c.totalExpenses} prior={p?.totalExpenses ?? null} bold />
            <Row label={c.netResult >= 0 ? 'Net operating surplus' : 'Net operating deficit'} cur={c.netResult} prior={p?.netResult ?? null} bold tone={c.netResult >= 0 ? 'var(--lg-green-750)' : 'var(--lg-danger-text)'} />
          </tbody></table>
        ); })()}

        {sub === 'position' && (() => { const c = data.financialPosition.current, p = data.financialPosition.comparative; return (
          <table className="lg-w-full lg-collapse lg-finance-workspace__annual-statements-table"><Head /><tbody>
            <Row label="Assets" cur={null} prior={null} bold />
            {c.assets.map((r: any) => <Row key={r.code} label={r.name} cur={r.amount} prior={cmp(p?.assets, r.code)} indent={1} />)}
            <Row label="Total assets" cur={c.totalAssets} prior={p?.totalAssets ?? null} bold />
            <Row label="Liabilities" cur={null} prior={null} bold />
            {c.liabilities.map((r: any) => <Row key={r.code} label={r.name} cur={r.amount} prior={cmp(p?.liabilities, r.code)} indent={1} />)}
            <Row label="Total liabilities" cur={c.totalLiabilities} prior={p?.totalLiabilities ?? null} bold />
            <Row label="Net assets" cur={round(c.totalAssets - c.totalLiabilities)} prior={p ? round(p.totalAssets - p.totalLiabilities) : null} bold />
            <Row label="Equity" cur={null} prior={null} bold />
            {c.equity.map((r: any) => <Row key={r.code} label={r.name} cur={r.amount} prior={cmp(p?.equity, r.code)} indent={1} />)}
            <Row label="Current year surplus/(deficit)" cur={c.netResult} prior={p?.netResult ?? null} indent={1} />
            <Row label="Total equity" cur={c.totalEquity} prior={p?.totalEquity ?? null} bold />
            <tr><td colSpan={3} className="lg-finance-workspace__annual-statements-cell">{badge(c.balanced)} <span className="lg-fs-md lg-text-muted">Assets = Liabilities + Equity</span></td></tr>
          </tbody></table>
        ); })()}

        {sub === 'cash' && (() => { const c = data.cashFlow.current, p = data.cashFlow.comparative; return (
          <table className="lg-w-full lg-collapse lg-finance-workspace__annual-statements-table"><Head /><tbody>
            <Row label="Operating activities — Receipts" cur={null} prior={null} bold />
            {c.operating.receipts.map((l: any) => <Row key={l.label} label={l.label} cur={l.amount} prior={cmpL(p?.operating.receipts, l.label)} indent={1} />)}
            <Row label="Payments" cur={null} prior={null} bold />
            {c.operating.payments.map((l: any) => <Row key={l.label} label={l.label} cur={l.amount} prior={cmpL(p?.operating.payments, l.label)} indent={1} />)}
            <Row label="Net cash from operating activities" cur={c.operating.total} prior={p?.operating.total ?? null} bold />
            <Row label="Investing activities" cur={null} prior={null} bold />
            {c.investing.lines.map((l: any) => <Row key={l.label} label={l.label} cur={l.amount} prior={cmpL(p?.investing.lines, l.label)} indent={1} />)}
            <Row label="Net cash from investing activities" cur={c.investing.total} prior={p?.investing.total ?? null} bold />
            <Row label="Net cash from financing activities" cur={c.financing.total} prior={p?.financing.total ?? null} bold />
            <Row label="Net increase/(decrease) in cash held" cur={c.netCashFlow} prior={p?.netCashFlow ?? null} bold />
            <Row label="Cash & equivalents — beginning of year" cur={c.cashOpen} prior={p?.cashOpen ?? null} />
            <Row label="Cash & equivalents — end of year" cur={c.cashClose} prior={p?.cashClose ?? null} bold />
            <tr><td colSpan={3} className="lg-finance-workspace__annual-statements-cell">{badge(c.reconciles)} <span className="lg-fs-md lg-text-muted">Net cash flow ties to the movement in cash (direct method; cash = 1100 + 1150)</span></td></tr>
          </tbody></table>
        ); })()}

        {sub === 'equity' && (() => { const c = data.changesInEquity.current; const col = (o: any) => (<>
          <td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(o.accumulatedSurplus)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(o.revaluationReserve)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(o.otherReserves)}</td><td className="lg-fw-700 lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(o.total)}</td>
        </>); const R = (label: string, o: any, bold?: boolean) => (<tr className={`${((bold)) ? 'lg-finance-workspace__tr-i35--v1a' : ''}`}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{label}</td>{col(o)}</tr>); return (
          <table className="lg-w-full lg-collapse lg-finance-workspace__annual-statements-table">
            <thead><tr><th className="lg-th--last"></th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Accumulated Surplus</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Revaluation Reserve</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Other Reserves</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Total</th></tr></thead>
            <tbody>
              {R('Opening balance', c.opening)}
              {R('Net operating result for the year', c.netResult)}
              {R('Asset revaluation', c.revaluation)}
              {R('Transfers between funds', c.transfers)}
              {R('Closing balance', c.closing, true)}
              <tr><td colSpan={5} className="lg-finance-workspace__annual-statements-cell">{badge(c.tiesToPosition)} <span className="lg-fs-md lg-text-muted">Closing equity ties to the Statement of Financial Position ({fmtMoney(c.positionEquity)})</span></td></tr>
            </tbody>
          </table>
        ); })()}

        {sub === 'ss2' && (() => { const c = data.specialSchedule2.current; return (
          <table className="lg-w-full lg-collapse lg-finance-workspace__annual-statements-table">
            <thead><tr><th className="lg-th--last">Function</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Income</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Expenses</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Net</th></tr></thead>
            <tbody>
              {c.functions.map((f: any) => <tr key={f.code}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{f.name}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(f.income)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(f.expenses)}</td><td className={`lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell ${(f.net >= 0) ? 'lg-finance-workspace__td-i41--v1a' : 'lg-finance-workspace__td-i41--v1b'}`}>{fmtMoney(f.net)}</td></tr>)}
              <tr className="lg-fw-800 lg-finance-workspace__by-function-row"><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Total</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(c.totals.income)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(c.totals.expenses)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(c.totals.net)}</td></tr>
            </tbody>
          </table>
        ); })()}

        {sub === 'ss7' && (() => { const s = data.specialSchedule7; return (
          <table className="lg-w-full lg-collapse lg-finance-workspace__annual-statements-table">
            <thead><tr><th className="lg-th--last">Asset class</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">#</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Gross cost</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Carrying</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Replacement cost</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Avg condition</th></tr></thead>
            <tbody>
              {s.classes.map((cl: any) => <tr key={cl.classId}><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{cl.class}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{cl.assets}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(cl.cost)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(cl.carrying)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(cl.replacementCost)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{cl.avgCondition ?? '—'}</td></tr>)}
              <tr className="lg-fw-800 lg-finance-workspace__by-function-row"><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Total</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{s.totals.assets}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(s.totals.cost)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(s.totals.carrying)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(s.totals.replacementCost)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell"></td></tr>
            </tbody>
          </table>
        ); })()}

        {sub === 'notes' && (() => { const nn = data.notes; const NoteTable = ({ note }: { note: any }) => (
          <table className="lg-mb-5 lg-w-full lg-collapse lg-finance-workspace__annual-statements-table"><thead><tr><th className="lg-th--last">{note.title}</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">{cy}</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">{pyc}</th></tr></thead>
            <tbody>{note.lines.map((l: any) => <Row key={l.code} label={l.label} cur={l.current} prior={l.prior} />)}<Row label="Total" cur={note.total} prior={note.priorTotal} bold /></tbody></table>
        ); const ip = nn.ippe; return (
          <div>
            <NoteTable note={nn.cash} />
            <NoteTable note={nn.receivables} />
            <NoteTable note={nn.payables} />
            <table className="lg-mb-5 lg-w-full lg-collapse lg-finance-workspace__annual-statements-table"><thead><tr><th className="lg-th--last">{ip.title}</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Gross</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Accum. dep.</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Carrying</th></tr></thead>
              <tbody>
                <tr><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Opening balance</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.grossOpen)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.accumOpen)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.carryingOpen)}</td></tr>
                <tr><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Additions</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.additions)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell"></td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.additions)}</td></tr>
                <tr><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Revaluation</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.revaluation)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell"></td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.revaluation)}</td></tr>
                <tr><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Disposals</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(-ip.disposalsCost)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(-ip.accumOnDisposal)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(-(ip.disposalsCost - ip.accumOnDisposal))}</td></tr>
                <tr><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Depreciation for the year</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell"></td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.depreciation)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(-ip.depreciation)}</td></tr>
                <tr className="lg-fw-800 lg-finance-workspace__by-function-row"><td className="lg-fs-base lg-finance-workspace__journal-entry-cell">Closing balance</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.grossClose)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.accumClose)}</td><td className="lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmtMoney(ip.carryingClose)}</td></tr>
              </tbody></table>
            <NoteTable note={nn.reserves} />
          </div>
        ); })()}

        {sub === 'ratios' && (() => { const rs = data.performanceRatios?.ratios || []; const fmt = (r: any) => r.requiresData || r.value == null ? '—' : r.unit === '%' ? `${r.value.toFixed(1)}%` : r.unit === 'x' ? `${r.value.toFixed(2)}x` : r.unit === 'months' ? `${r.value.toFixed(1)} mths` : `${r.value}`;
          const Cat = ({ cat, title }: { cat: string; title: string }) => (
            <>
              <div className="lg-fw-700 lg-text-brand lg-finance-workspace__cat-block">{title}</div>
              <table className="lg-mb-4 lg-w-full lg-collapse lg-finance-workspace__cat-table">
                <thead><tr><th className="lg-th--last">Ratio</th><th className="lg-text-right lg-th--last lg-finance-workspace__journal-entry-head-cell">Value</th><th className="lg-th--last">Benchmark</th><th className="lg-text-center lg-th--last lg-finance-workspace__journal-entry-head-cell">Result</th></tr></thead>
                <tbody>
                  {rs.filter((r: any) => r.category === cat).map((r: any) => (
                    <tr key={r.code}>
                      <td className="lg-fs-base lg-finance-workspace__journal-entry-cell">{r.name}{r.note && <div className="lg-fs-xs lg-text-muted lg-mt-1">{r.note}</div>}</td>
                      <td className="lg-fw-700 lg-fs-base lg-text-right lg-tabular lg-finance-workspace__journal-entry-cell">{fmt(r)}</td>
                      <td className="lg-text-muted lg-fs-md lg-finance-workspace__cat-cell">{r.benchmark}</td>
                      <td className="lg-text-center lg-fs-base lg-finance-workspace__journal-entry-cell">{/* Whether a ratio meets its benchmark. Three of the twenty-nine colours
                            that were answering six questions: a fourth amber, a
                            third green and a second red. */}
                        {r.requiresData ? <StatusChip label="Needs data" tone="warning" /> : r.meets == null ? '—' : r.meets ? <StatusChip label="Meets" tone="good" /> : <StatusChip label="Review" tone="bad" />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          );
          return (<div><Cat cat="financial" title="Financial performance" /><Cat cat="infrastructure" title="Infrastructure (Special Schedule 7)" /><div className="lg-fs-sm lg-text-muted lg-finance-workspace__cat-table">Benchmarks are the NSW OLG performance-measurement targets. Ratios marked “Needs data” depend on information the system doesn’t yet capture (borrowings, a maintenance register, or a cost-to-satisfactory-standard estimate) and are shown rather than guessed.</div></div>);
        })()}
      </>)}
    </Panel>
  );
}


const round = (v: number) => Math.round(v * 100) / 100;

// Home landing reuses this module dashboard as a tab.
export { Dashboard as FinanceDashboard };
