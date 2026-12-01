import { PaymentSettlements } from './PaymentSettlements';
import { NumberFormatsPanel } from './Build46';
import { RecoverySchedulePanel } from './RecoverySchedule';
import { WaRebatesPanel } from './WaRebates';
import { RatingScenariosPanel } from './RatingScenarios';
import { EslPanel, InstalmentChargesPanel } from './EslPanel';
import { ValuationRollPanel } from './ValuationRoll';
import { LandChargesPanel } from './LandCharges';
import { RatesReportLibrary } from './RatesReportLibrary';
import { SettlementWordingPanel } from './SettlementWording';
import { SmallBalancesPanel } from './SmallBalances';
import { RecoveryLettersPanel } from './RecoveryLetters';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { RatesScreen } from './RatesScreen';
import { LevyRun, Arrears, RatesReporting, InterestRun, GeneralLedger } from './RatesFunctions';
import {
  WriteOffs, Classifications, Disputes, Supplementary, PaymentMethods, Arrangements, Modelling,
  Section721, EOFY, NoticeDispatch, BpayImport, VgImport, ImportExport, S603Certs,
} from './RatesFunctions2';
import { Receipting, DirectDebitRun, SubsidyClaim, DebtRecovery } from './RatesFunctions3';
import { Exemptions, Postponements, RefundsCredits, Hardship, StatutoryStatement, AssessmentSync } from './RatesFunctions4';
import { RatingReviews } from './PropertyHubScreens';
import { RatingCategoryApps, RebateApplications } from './CouncilForms';
import type { MenuAction } from './App';

export const RATES_TABS: Array<{ key: string; label: string }> = [
  { key: 'assessments', label: 'Assessments' },
  { key: 'levy', label: 'Levy Run' },
  { key: 'receipting', label: 'Receipting' },
  { key: 'interest', label: 'Interest Run' },
  { key: 'ddrun', label: 'Direct Debit Run' },
  { key: 'recovery', label: 'Debt Recovery' },
  { key: 'refunds', label: 'Refunds & Credits' },
  { key: 'hardship', label: 'Hardship & Remission' },
  /* Applications from owners in the app (24). */
  { key: 'classreq', label: 'Rating Classification Requests' },
  { key: 'rebateapps', label: 'Rebate Applications' },
  { key: 'subsidy', label: 'Subsidy Claim' },
  { key: 'exemptions', label: 'Exemptions' },
  { key: 'postponements', label: 'Postponed Rates' },
  { key: 'sync', label: 'Assessment Sync' },
  { key: 'statement', label: 'Rating Statement' },
  { key: 'classifications', label: 'Classifications' },
  { key: 'importexport', label: 'Import / Export' },
  { key: 'arrears', label: 'Arrears' },
  { key: 's603', label: 'S603 Certs' },
  { key: 'writeoffs', label: 'Write-Offs' },
  { key: 'disputes', label: 'Disputes' },
  { key: 'reviews', label: 'Rating Reviews' },
  { key: 'supplementary', label: 'Supplementary' },
  { key: 'modelling', label: 'Modelling' },
  { key: 'paymentmethods', label: 'Payment Methods' },
  { key: 'arrangements', label: 'Payment Arrangements' },
  { key: 'eofy', label: 'EOFY Process' },
  { key: 'gl', label: 'General Ledger' },
  { key: 's721', label: 'Section 721' },
  { key: 'bpay', label: 'BPAY Import' },
  { key: 'settlements', label: 'Payment Settlements' },
  { key: 'vg', label: 'VG Import' },
  { key: 'notices', label: 'Notice Dispatch' },
  { key: 'reporting', label: 'Reporting' },
  { key: 'numberformats', label: 'Number Formats' },
];

/* WHERE EACH RATES ROW SITS IN THE MENU (11 November, Changes for Claude v1).
   The rows themselves stay in RATES_TABS above; this only groups them. A tab
   left out of this map is drawn in the everyday group, so a new screen is never
   lost from the menu. The two certificate screens are drawn under Certificates. */
export const RATES_GROUP_ORDER: Array<[string, string]> = [
  ['daily', 'Day to day and enquiries'],
  ['debt', 'Debt recovery and disputes'],
  ['valuations', 'Valuations'],
  /* The rates certificates, back under Rates with a heading of their own
     (11 November, second request). They are also listed under the Certificates
     menu, with every other certificate type. */
  ['certs', 'Certificates'],
  ['periodic', 'Monthly, quarterly and annual processing'],
  ['config', 'Configuration and maintenance'],
];
export const RATES_GROUP: Record<string, string> = {
  assessments: 'daily', receipting: 'daily', refunds: 'daily', hardship: 'daily', exemptions: 'daily', classreq: 'daily', rebateapps: 'daily',
  postponements: 'daily', statement: 'daily', reporting: 'daily',
  recovery: 'debt', arrears: 'debt', arrangements: 'debt', writeoffs: 'debt', disputes: 'debt', reviews: 'debt',
  vg: 'valuations', supplementary: 'valuations', modelling: 'valuations',
  levy: 'periodic', interest: 'periodic', ddrun: 'periodic', bpay: 'periodic', settlements: 'periodic',
  notices: 'periodic', subsidy: 'periodic', eofy: 'periodic', gl: 'periodic', sync: 'periodic',
  classifications: 'config', paymentmethods: 'config', importexport: 'config', numberformats: 'config',
  s603: 'certs', s721: 'certs',
};
export const RATES_ELSEWHERE = new Set(['s603', 's721']);

/**
 * Rates module host — renders the function selected from the left-hand menu.
 *
 * ---- Why this takes a `can` function ---------------------------------------
 * Rates was the one module the shell handed NO permission information at all:
 * App only checked `rates.view` to decide whether the section appeared, and
 * RatesWorkspace took no permission prop, so every one of these thirty screens
 * rendered with its action buttons live for anybody who could read the module.
 * The API is far more granular than that — rates.levy, rates.receipt,
 * rates.writeoff, rates.refund, rates.hardship, rates.gl and rates.config are
 * each enforced on the routes that matter (see RatesController) — so a Read Only
 * officer got a Run Levy button that answered 403, and an officer with
 * "Read & add/edit" got a Post to GL button that did the same.
 *
 * `can` is App's permission test, passed straight through. Each function below
 * is handed exactly the permission its own endpoints require, and the components
 * hide their action controls and explain which permission is missing. The
 * server check is still what protects the data; this stops the UI lying about
 * what the person can do.
 */
export function RatesWorkspace({ tab = 'assessments', action, onCount, can = () => true }: { tab?: string; action?: MenuAction | null; onCount?: (c: { assessments: number; arrears: number }) => void; can?: (perm: string) => boolean }) {
  const label = RATES_TABS.find((t) => t.key === tab)?.label || 'Rates';
  // Named once, so the mapping between a screen and the permission its API
  // enforces is readable in one place instead of scattered through the JSX.
  const canEdit = can('rates.edit');
  const canLevy = can('rates.levy');
  const canReceipt = can('rates.receipt');
  const canWriteoff = can('rates.writeoff');
  const canRefund = can('rates.refund');
  const canHardship = can('rates.hardship');
  const canGl = can('rates.gl');
  const canConfig = can('rates.config');
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Rates', label)} />
      <div className={`${(tab === 'assessments') ? 'lg-rates-workspace__div-i1--v1a' : 'lg-rates-workspace__div-i1--v1b'}`}>
        {tab === 'assessments' && <RatesScreen embedded action={action} canEdit={canEdit} onCountChange={(n) => onCount?.({ assessments: n, arrears: -1 })} />}
        {tab === 'levy' && <><LevyRun canRun={canLevy} /><InstalmentChargesPanel canRun={canLevy} /><EslPanel canConfig={canConfig} canRemit={canReceipt} /></>}
        {tab === 'receipting' && <Receipting canRun={canReceipt} />}
        {tab === 'interest' && <InterestRun canRun={canEdit} />}
        {tab === 'ddrun' && <DirectDebitRun canRun={canReceipt} />}
        {tab === 'recovery' && <><DebtRecovery canRun={canWriteoff} /><RecoverySchedulePanel canRun={canWriteoff} canConfig={canConfig} /><RecoveryLettersPanel canConfig={canConfig} /></>}
        {tab === 'refunds' && <RefundsCredits canRun={canRefund} canApprove={canRefund && can('finance.edit')} />}
        {tab === 'classreq' && <RatingCategoryApps canEdit={canEdit} canConfig={canConfig} />}
        {tab === 'rebateapps' && <RebateApplications canEdit={canEdit} canConfig={canConfig} canDecide={canHardship} />}
        {tab === 'hardship' && <Hardship canRun={canHardship} initialCustomer={action?.kind === 'hardship' && action.id ? { customerId: action.id, label: action.name || 'Selected customer' } : undefined} />}
        {tab === 'subsidy' && <><SubsidyClaim /><WaRebatesPanel canConfig={canConfig} /></>}
        {tab === 'exemptions' && <Exemptions canRun={canConfig} />}
        {tab === 'postponements' && <Postponements canRun={canConfig} />}
        {tab === 'sync' && <AssessmentSync canRun={canConfig} />}
        {tab === 'statement' && <StatutoryStatement />}
        {tab === 'classifications' && <Classifications canEdit={canEdit} />}
        {tab === 'numberformats' && <NumberFormatsPanel canEdit={can('rates.config')} />}
        {tab === 'importexport' && <ImportExport />}
        {tab === 'arrears' && <Arrears />}
        {tab === 's603' && <><S603Certs /><SettlementWordingPanel canConfig={canConfig} /></>}
        {tab === 'writeoffs' && <><WriteOffs canRun={canWriteoff} /><SmallBalancesPanel canWriteoff={canWriteoff} canGl={canGl} /></>}
        {tab === 'disputes' && <Disputes canEdit={canEdit} />}
        {tab === 'reviews' && <RatingReviews canEdit={canEdit} canConfig={canConfig} />}
        {tab === 'supplementary' && <><Supplementary canEdit={canEdit} /><LandChargesPanel canEdit={canEdit} canConfig={canConfig} canReverse={canWriteoff} /></>}
        {tab === 'modelling' && <><Modelling canEdit={canEdit} /><RatingScenariosPanel canEdit={canEdit} canConfig={canConfig} /></>}
        {tab === 'paymentmethods' && <PaymentMethods canEdit={canEdit} />}
        {tab === 'arrangements' && <Arrangements canRun={canReceipt} />}
        {tab === 'eofy' && <EOFY canRun={canLevy} />}
        {tab === 'gl' && <GeneralLedger canPost={canGl} />}
        {tab === 's721' && <Section721 />}
        {tab === 'bpay' && <BpayImport canRun={canReceipt} />}
        {tab === 'settlements' && <PaymentSettlements canRun={canReceipt} canConfig={canConfig} />}
        {tab === 'vg' && <><VgImport canEdit={canEdit} /><ValuationRollPanel canStage={canEdit} canApply={canConfig} /></>}
        {tab === 'notices' && <NoticeDispatch canEdit={canEdit} />}
        {tab === 'reporting' && <><RatesReporting /><RatesReportLibrary canConfig={canConfig} /></>}
      </div>
    </div>
  );
}
