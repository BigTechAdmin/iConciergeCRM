import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, cssVars, cssPx } from './ui';
import { Drawer } from './Drawer';
import { FileDocuments } from './FileDocuments';
import { useDialogForm, RequiredMark } from './Dialog';
import { DateInput } from './DateInput';
import { InterestHoldsPanel, PartExemptPanel, LinkedAssessmentsPanel, SplitAssessmentPanel } from './RatesExtras';
import './styles/screens/batch2.css';

const STATUS_COLOR: Record<string, string> = { active: 'var(--lg-green-750)', inactive: 'var(--lg-amber-750)', proposed: 'var(--lg-teal-800)', cancelled: 'var(--lg-danger-text)' };
const INST_STATUS: Record<string, [string, string]> = { paid: ['var(--lg-green-750)', 'Paid'], part: ['var(--lg-amber-750-3)', 'Part paid'], overdue: ['var(--lg-danger-text)', 'Overdue'], due: ['var(--lg-orange-700-2)', 'Due'] };
function instStatus(it: any) {
  const s = it.status || (it.isDue ? 'due' : 'due');
  const [color, label] = INST_STATUS[s] || INST_STATUS.due;
  return <span className="lg-fw-600 lg-assessment-view__span-i1" style={cssVars({ '--lg-assessment-view-i1-color': cssPx(color) })}>{label}</span>;
}

/** Rate assessment 360° view — property, ratepayer, owners and the full
 *  multi-year charge history grouped by financial year. */
export function AssessmentView({ id, onClose, onEdit, onChanged }: {
  id: string; onClose: () => void; onEdit: () => void; onChanged: () => void;
}) {
  const [a, setA] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [years, setYears] = useState<any[]>([]);
  const [raiseYear, setRaiseYear] = useState('');
  const [raised, setRaised] = useState<string | null>(null);
  const raiseForm = useDialogForm();
  const [customFields, setCustomFields] = useState<any[]>([]);
  const [editProps, setEditProps] = useState(false);
  const [propQuery, setPropQuery] = useState('');
  const [propResults, setPropResults] = useState<Array<{ id: string; propertyNumber: string; address: string }>>([]);
  const [settleDate, setSettleDate] = useState('');
  const apportForm = useDialogForm();
  const [apport, setApport] = useState<any>(null);

  const load = () => api.assessment(id).then(setA).catch((e) => setError(String(e.message || e)));
  useEffect(() => {
    /* Both swallowed. No rate years means the "raise charges" year picker is
       empty with nothing said, and no custom fields means anything this council
       holds on an assessment silently disappears from the view. */
    load();
    api.rateYears().then((ys: any[]) => { setYears(ys); const cur = ys.find((y) => y.isCurrent); if (cur) setRaiseYear((v) => v || cur.id); }).catch((e: any) => setError(`The rating years could not be loaded, so no year can be chosen to raise charges for. ${e?.message || String(e)}`.trim()));
    api.fields('rate_assessment').then(({ fields }) => setCustomFields(fields.filter((f: any) => f.isCustom && f.visible))).catch((e: any) => setError(`This council's own fields on an assessment could not be loaded, so anything held in them is not shown. ${e?.message || String(e)}`.trim()));
    /* eslint-disable-next-line */
  }, [id]);

  async function raise() {
    if (!raiseYear) return;
    setBusy(true);
    setRaised(null);
    try {
      const r: any = await api.raiseCharges(id, raiseYear);
      setRaised(r?.note || `${fmtMoney(r?.net ?? 0)} raised for ${r?.yearCode || 'the year'}. The balance is now ${fmtMoney(r?.balance ?? 0)}.`);
      await load(); onChanged();
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  async function printNotice() {
    try { const n = await api.noticeForAssessment(id, 'annual'); window.open(api.noticePrintUrl(n.id), '_blank'); }
    catch (e: any) { setError(e.message || String(e)); }
  }
  async function printInstalment(seq: number) {
    try { const n = await api.noticeForAssessment(id, 'instalment', seq); window.open(api.noticePrintUrl(n.id), '_blank'); }
    catch (e: any) { setError(e.message || String(e)); }
  }
  async function computeApportion() {
    if (!settleDate) return;
    setError(null);
    try { setApport(await api.apportionment(id, settleDate)); }
    catch (e: any) { setError(e.message || String(e)); setApport(null); }
  }
  async function searchProps(q: string) {
    setPropQuery(q);
    if (q.trim().length < 2) { setPropResults([]); return; }
    try { setPropResults(await api.rateAssessmentPropertySearch(q)); } catch { setPropResults([]); }
  }
  async function runProp(fn: () => Promise<any>) {
    setError(null);
    try { await fn(); await load(); onChanged(); setPropQuery(''); setPropResults([]); } catch (e: any) { setError(e.message || String(e)); }
  }

  if (!a) return <Drawer title="Assessment" width={820} onClose={onClose}><div className="lg-p-5">{error ? <div className="lg-err" role="alert">{error}</div> : 'Loading…'}</div></Drawer>;

  const currentYear = a.years.find((y: any) => y.isCurrent);
  return (
    <Drawer width={860} onClose={onClose}
      title={<span>Assessment {a.assessmentNumber}</span>}
      subtitle={<span className="lg-fs-md lg-ml-3 lg-assessment-view__opacity-085">{a.category || 'No category'}</span>}
      headerActions={<><button className="lg-btn--ghost lg-text-white lg-assessment-view__button-i2" onClick={printNotice}>Print notice</button><button className="lg-btn--ghost lg-assessment-view__button-i3" onClick={onEdit}>Edit</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}

        {/* Summary cards */}
        <div className="lg-grid lg-gap-3 lg-mb-5 lg-assessment-view__div-i4">
          <Card label="Status"><span className="lg-fw-700 lg-capitalize lg-assessment-view__span-i5" style={cssVars({ '--lg-assessment-view-i5-color': cssPx(STATUS_COLOR[a.status] || 'var(--lg-grey-800)') })}>{a.status}</span></Card>
          <Card label="Rateable value">{fmtMoney(a.rateableValue)}</Card>
          <Card label={currentYear ? `Current year (${currentYear.yearCode})` : 'Current balance'}>{fmtMoney(a.balance)}</Card>
          <Card label="Rating category">{a.category || '—'}{a.zone && <span className="lg-fs-sm lg-text-muted"> · {a.zone}</span>}</Card>
          {a.serviceCount > 1 && <Card label="Services">{a.serviceCount}</Card>}
        </div>

        {/* Properties on this assessment (a holding can carry several) */}
        <SectionHead>
          Properties on this assessment
          <button className="lg-btn--sm lg-ml-3 lg-fw-600" onClick={() => { setEditProps((v) => !v); setPropQuery(''); setPropResults([]); }}>{editProps ? 'Done' : 'Manage'}</button>
        </SectionHead>
        <div className="lg-mb-4 lg-assessment-view__card">
          {(a.properties || []).length === 0 && <div className="lg-p-3 lg-text-muted">No property linked.</div>}
          {(a.properties || []).map((p: any) => (
            <div key={p.propertyId} className="lg-assessment-view__box">
              <div className="lg-flex lg-items-center lg-gap-2">
                <span className="lg-fw-600">{p.address || '—'}</span>
                {p.isPrimary && <span className="lg-fs-xs lg-fw-700 lg-text-brand lg-assessment-view__card-2">PRIMARY</span>}
                <span className="lg-text-muted lg-fs-sm">#{p.propertyNumber}</span>
                {editProps && (
                  <span className="lg-ml-auto lg-flex lg-gap-2">
                    {!p.isPrimary && <button className="lg-btn--sm" onClick={() => runProp(() => api.setAssessmentPrimaryProperty(id, p.propertyId))}>Make primary</button>}
                    {!p.isPrimary && <button className="lg-btn--sm" onClick={() => runProp(() => api.unlinkAssessmentProperty(id, p.propertyId))}>Remove</button>}
                  </span>
                )}
              </div>
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                {p.titleDisplay ? <span>{p.titleDisplay} · </span> : null}
                Owners: {p.owners?.length ? p.owners.map((o: any) => `${o.name}${o.isPrimary ? ' ★' : ''}`).join(', ') : '—'}
                {p.landValue != null && Number(p.landValue) > 0 ? <span className="lg-text-muted"> · Land value {fmtMoney(p.landValue)}</span> : null}
              </div>
            </div>
          ))}
          {editProps && (
            <div className="lg-assessment-view__band">
              <input className="lg-input lg-mb-2" placeholder="Search a property to add (address / number)…" value={propQuery} onChange={(e) => searchProps(e.target.value)} />
              {propResults.map((r) => (
                <div key={r.id} className="lg-flex lg-items-center lg-gap-2 lg-pointer lg-assessment-view__box-2" onClick={() => runProp(() => api.linkAssessmentProperty(id, r.id))}>
                  <span className="lg-fw-600">{r.address}</span><span className="lg-text-muted lg-fs-sm">#{r.propertyNumber}</span>
                  <span className="lg-ml-auto lg-text-brand lg-fs-sm">+ Add</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Ratepayer + owners + rebate */}
        <SectionHead>Ratepayer &amp; owners</SectionHead>
        <div className="lg-assessment-view__panel">
          <Row k="Ratepayer" v={a.ratepayer ? `${a.ratepayer}${a.ratepayerNumber ? ` · ${a.ratepayerNumber}` : ''}` : <span className="lg-assessment-view__color-orange-700-2">Not set — edit to link a ratepayer</span>} />
          <Row k="All owners" v={a.owners?.length
            ? <span>{a.owners.map((o: any, i: number) => <span key={o.customerId}>{i > 0 ? ', ' : ''}{o.name}{o.isPrimary ? ' ★' : ''}{(a.properties || []).length > 1 && o.properties?.length ? <span className="lg-text-muted lg-fs-sm"> ({o.properties.length})</span> : null}</span>)}</span>
            : '—'} />
          <Row k="Rebate" v={a.rebateName
            ? <span className="lg-fw-600 lg-assessment-view__color-green-750">{a.rebateName}{a.rebateType ? <span className="lg-fw-400 lg-text-muted lg-capitalize"> · {String(a.rebateType).replace('_', ' ')}</span> : null}</span>
            : <span className="lg-text-muted">None — edit to grant a pensioner or special rebate</span>} />
          {a.effectiveDate && <Row k="Effective" v={fmtDate(a.effectiveDate)} />}
        </div>

        {/* Rates apportionment between vendor & purchaser as at settlement */}
        <SectionHead>Rates apportionment (settlement)</SectionHead>
        <div className="lg-assessment-view__panel">
          <div className="lg-fs-md lg-text-muted lg-mb-2">Split this year's rates &amp; charges between vendor and purchaser as at a settlement date (pro-rata by days). The vendor is liable up to the day before settlement; the purchaser from settlement to year end.</div>
          <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
            <div><label className="lg-label" htmlFor={apportForm.id('settleDate')}>Settlement date<RequiredMark /></label><DateInput {...apportForm.require('settleDate', 'Settlement date', settleDate)} type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-assessment-view__dateinput-wrap-i9" value={settleDate} onChange={(e) => { setSettleDate(e.target.value); setApport(null); }} /></div>
            <button {...apportForm.saveButton(computeApportion)} className="lg-btn">Apportion</button>
            {apportForm.whyDisabled}
            {apport && <button className="lg-btn--ghost" onClick={() => window.open(api.apportionmentPrintUrl(id, settleDate), '_blank')}>Statement</button>}
            {apport && <button className="lg-btn--ghost" onClick={() => window.open(api.settlementStatementUrl(id, settleDate), '_blank')}>Settlement statement</button>}
            {apport && <button className="lg-btn--ghost" onClick={() => window.open(api.settlementStatementUrl(id, settleDate, { pdf: true }), '_blank')}>Settlement statement (PDF)</button>}
          </div>
          {apportForm.banner}
          {apport && (
            <div className="lg-mt-3">
              <div className="lg-fs-md lg-text-muted lg-mb-2">Rating year {apport.year.code}: {apport.year.totalDays} days · vendor {apport.vendorDays} days · purchaser {apport.purchaserDays} days</div>
              <table className="lg-w-full lg-collapse lg-fs-base">
                <thead><tr>
                  <th className="lg-text-left lg-text-muted lg-fw-600 lg-assessment-view__cell">Charge</th>
                  <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Annual</th>
                  <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Vendor</th>
                  <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Purchaser</th>
                </tr></thead>
                <tbody>
                  {(apport.lines || []).map((l: any, i: number) => (
                    <tr key={i}><td className="lg-assessment-view__cell">{l.chargeName}</td><td className="lg-text-right lg-assessment-view__cell">{fmtMoney(l.annual)}</td><td className="lg-text-right lg-assessment-view__cell">{fmtMoney(l.vendor)}</td><td className="lg-text-right lg-assessment-view__cell">{fmtMoney(l.purchaser)}</td></tr>
                  ))}
                </tbody>
                <tfoot><tr className="lg-fw-800"><td className="lg-assessment-view__cell">Total</td><td className="lg-text-right lg-assessment-view__cell">{fmtMoney(apport.totals.annual)}</td><td className="lg-text-right lg-assessment-view__cell">{fmtMoney(apport.totals.vendor)}</td><td className="lg-text-right lg-assessment-view__cell">{fmtMoney(apport.totals.purchaser)}</td></tr></tfoot>
              </table>
              <div className="lg-fs-sm lg-text-muted lg-mt-2">{apport.note}</div>
            </div>
          )}
        </div>

        {/* Dated arrears carried forward */}
        {a.arrears?.length > 0 && (<>
          <SectionHead>Arrears carried forward</SectionHead>
          <div className="lg-mb-4 lg-assessment-view__card">
            <table className="lg-w-full lg-collapse lg-fs-base">
              <thead><tr>
                <th className="lg-text-left lg-text-muted lg-fw-600 lg-assessment-view__cell">Rating year</th>
                <th className="lg-text-left lg-text-muted lg-fw-600 lg-assessment-view__cell">Became payable</th>
                <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Amount</th>
              </tr></thead>
              <tbody>
                {a.arrears.map((ar: any, i: number) => (
                  <tr key={i}>
                    <td className="lg-assessment-view__cell">{ar.yearCode}</td>
                    <td className="lg-assessment-view__cell">{fmtDate(ar.dueDate)}</td>
                    <td className="lg-text-right lg-fw-600 lg-assessment-view__cell">{fmtMoney(ar.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>)}

        {/* Structured balance breakdown */}
        {a.balanceBreakdown?.buckets?.length > 0 && (<>
          <SectionHead>Balance breakdown</SectionHead>
          <div className="lg-mb-2 lg-assessment-view__card">
            <table className="lg-w-full lg-collapse lg-fs-base">
              <thead><tr>
                <th className="lg-text-left lg-text-muted lg-fw-600 lg-assessment-view__cell">Balance field</th>
                <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Raised</th>
                <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Outstanding</th>
              </tr></thead>
              <tbody>
                {a.balanceBreakdown.buckets.map((bk: any) => (
                  <tr key={bk.key}>
                    <td className="lg-assessment-view__cell">{bk.label}</td>
                    <td className="lg-text-right lg-text-muted lg-assessment-view__cell">{fmtMoney(bk.gross)}</td>
                    <td className="lg-text-right lg-fw-600 lg-assessment-view__cell">{fmtMoney(bk.outstanding)}</td>
                  </tr>
                ))}
                <tr className="lg-assessment-view__background-brand-wash">
                  <td className="lg-fw-700 lg-text-brand lg-assessment-view__cell" colSpan={2}>Total outstanding</td>
                  <td className="lg-text-right lg-fw-700 lg-text-brand lg-assessment-view__cell">{fmtMoney(a.balanceBreakdown.totalOutstanding)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="lg-hint lg-mb-4" >
            Payments are allocated in order: {a.balanceBreakdown.allocationOrder?.join(' → ')}.
            {a.balanceBreakdown.creditBalance > 0 && <> There is a credit balance of <b>{fmtMoney(a.balanceBreakdown.creditBalance)}</b>.</>}
          </div>
        </>)}

        {/* Active payment arrangement / direct debit */}
        {a.arrangement && (<>
          <SectionHead>Payment arrangement</SectionHead>
          <div className="lg-assessment-view__panel">
            <Row k="Type" v={a.arrangement.kind === 'direct_debit' ? `Direct debit${a.arrangement.bankAccountMasked ? ` · ${a.arrangement.bankBsb || ''} ${a.arrangement.bankAccountMasked}` : ''}` : 'Arrangement'} />
            <Row k="Schedule" v={<span>{fmtMoney(a.arrangement.amount)} <span className="lg-capitalize">{a.arrangement.frequency}</span></span>} />
            <Row k="Next due" v={<span className={`${((a.arrangement.status === 'defaulted')) ? 'lg-assessment-view__span-i10--v1a' : ''}`}>{fmtDate(a.arrangement.nextDueDate)}{a.arrangement.missedCount > 0 && ` · ${a.arrangement.missedCount} missed`}</span>} />
            <Row k="Paid to date" v={<span>{fmtMoney(a.arrangement.paidToDate)}{a.arrangement.targetAmount ? ` of ${fmtMoney(a.arrangement.targetAmount)}` : ''}</span>} />
            <Row k="Status" v={<span className={`lg-capitalize lg-fw-600 ${(a.arrangement.status === 'defaulted') ? 'lg-assessment-view__span-i6--v1a' : 'lg-assessment-view__span-i6--v1b'}`}>{a.arrangement.status}</span>} />
            {a.arrangement.reference && <Row k="Reference" v={a.arrangement.reference} />}
          </div>
        </>)}

        {/* Exemption / postponement / hardship status */}
        {(a.rateable === false || a.postponementValue != null || a.postponedTotal > 0 || a.hardship) && (<>
          <SectionHead>Statutory status</SectionHead>
          <div className="lg-assessment-view__panel">
            {a.rateable === false && <Row k="Rateability" v={<span className="lg-text-danger lg-fw-600">Exempt — s{a.exemptionSection || '555'} {a.exemptionScope === 'ordinary' ? '(ordinary rate only)' : '(fully exempt)'}{a.exemptionReason ? ` · ${a.exemptionReason}` : ''}</span>} />}
            {a.postponementValue != null && <Row k="Postponement" v={<span>Rates charged on attributable value {fmtMoney(a.postponementValue)} (of {fmtMoney(a.rateableValue)})</span>} />}
            {a.postponedTotal > 0 && <Row k="Postponed (deferred)" v={<span className="lg-fw-600">{fmtMoney(a.postponedTotal)}</span>} />}
            {a.hardship && <Row k="Hardship" v={<span className="lg-capitalize">{String(a.hardship.reliefType).replace('_', ' ')} · <span className="lg-fw-600 lg-assessment-view__span-i7" style={cssVars({ '--lg-assessment-view-i7-color': cssPx(a.hardship.status === 'approved' ? 'var(--lg-green-750)' : a.hardship.status === 'declined' ? 'var(--lg-danger-text)' : 'var(--lg-orange-700-2)') })}>{a.hardship.status}</span></span>} />}
          </div>
        </>)}

        {/* Configurable custom fields (incl. calculated) */}
        {customFields.length > 0 && (<>
          <SectionHead>Additional information</SectionHead>
          <div className="lg-assessment-view__panel">
            {customFields.map((f) => {
              const v = a.customData?.[f.code];
              /* A custom field a council adds itself can be a date, and it was
                 printed straight out of storage as 2026-09-26. */
              const shown = v == null || v === '' ? '—' : f.dataType === 'money' ? fmtMoney(v) : f.dataType === 'date' ? fmtDate(v) : String(v);
              return <Row key={f.code} k={f.formLabel} v={<span>{shown}{f.calculated && <span className="lg-ml-2 lg-fs-xs lg-text-brand">· calculated</span>}</span>} />;
            })}
          </div>
        </>)}

        {/* Raise / recalculate a year */}
        <SectionHead>Raise / recalculate a year</SectionHead>
        <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-assessment-view__panel">
          <select {...raiseForm.require('raiseYear', 'Financial year', raiseYear)} aria-label="The financial year to raise or recalculate" className="lg-input lg-mb-0 lg-assessment-view__max-width-220px" value={raiseYear} onChange={(e) => setRaiseYear(e.target.value)}>
            <option value="">Choose a financial year… *</option>
            {years.map((y) => {
              /* An earlier year cannot be raised here: its charges would sit on
                 the history and never reach the balance. Back-rating is
                 Supplementary Rates. */
              const cur = years.find((x) => x.isCurrent);
              const past = !!cur && !y.isCurrent && String(y.endDate).slice(0, 10) < String(cur.startDate).slice(0, 10);
              return <option key={y.id} value={y.id} disabled={past}>{y.code}{y.isCurrent ? ' (current)' : past ? ' (earlier year, use Supplementary Rates)' : ' (not yet current)'}</option>;
            })}
          </select>
          <button {...raiseForm.saveButton(raise, { busy })} className="lg-btn">{busy ? 'Raising…' : 'Raise charges'}</button>
          {raiseForm.whyDisabled}
          {raiseForm.banner}
          <span className="lg-hint">Applies the configured rates for that year to this assessment (safe to re-run). Only the current year's charges are on the balance; to charge for an earlier year, use Supplementary Rates.</span>
          {raised && <div className="lg-banner lg-assessment-view__flex-basis-100pc" role="status">{raised}</div>}
        </div>

        {/* Current-year instalment schedule */}
        {a.instalments?.length > 0 && (<>
          <SectionHead>Instalments <span className="lg-fw-400 lg-text-muted lg-fs-sm">{a.instalmentPlanName ? `· ${a.instalmentPlanName}` : ''}</span></SectionHead>
          <div className="lg-mb-4 lg-assessment-view__card">
            <table className="lg-w-full lg-collapse lg-fs-base">
              <thead><tr>
                <th className="lg-text-left lg-text-muted lg-fw-600 lg-assessment-view__cell">Instalment</th>
                <th className="lg-text-left lg-text-muted lg-fw-600 lg-assessment-view__cell">Due date</th>
                <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Amount</th>
                <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Paid</th>
                <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Outstanding</th>
                <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell">Status</th>
                <th className="lg-text-right lg-text-muted lg-fw-600 lg-assessment-view__cell"></th>
              </tr></thead>
              <tbody>
                {a.instalments.map((it: any) => (
                  <tr key={it.seq}>
                    <td className="lg-assessment-view__cell">#{it.seq}</td>
                    <td className="lg-assessment-view__cell">{fmtDate(it.dueDate)}</td>
                    <td className="lg-text-right lg-fw-600 lg-assessment-view__cell">{fmtMoney(it.amount)}</td>
                    <td className="lg-text-right lg-assessment-view__cell-2">{it.paid ? fmtMoney(it.paid) : '—'}</td>
                    <td className="lg-text-right lg-fw-600 lg-assessment-view__cell">{fmtMoney(it.outstanding ?? it.amount)}</td>
                    <td className="lg-text-right lg-assessment-view__cell">{instStatus(it)}</td>
                    <td className="lg-text-right lg-assessment-view__cell"><button className="lg-btn--ghost lg-fs-sm lg-assessment-view__padding-sp-1-sp-2" onClick={() => printInstalment(it.seq)}>Notice</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="lg-hint lg-mb-4 lg-assessment-view__margin-top-neg-8px">
            {a.instalmentSummary && <>Year levy <b>{fmtMoney(a.instalmentSummary.levy)}</b> · paid <b>{fmtMoney(a.instalmentSummary.paid)}</b> · outstanding <b>{fmtMoney(a.instalmentSummary.outstanding)}</b>{a.instalmentSummary.credit > 0 ? <> · credit {fmtMoney(a.instalmentSummary.credit)}</> : null}. </>}
            {a.nextInstalment && <>Next instalment {fmtMoney(a.nextInstalment.amountDueNow ?? a.nextInstalment.amount)} due {fmtDate(a.nextInstalment.dueDate)}.</>}
          </div>
        </>)}

        {/* Multi-year charge history */}
        <SectionHead>Rates history <span className="lg-fw-400 lg-text-muted lg-fs-sm">({a.years.length} year{a.years.length === 1 ? '' : 's'})</span></SectionHead>
        {a.years.length === 0 && <div className="lg-text-muted lg-assessment-view__panel">No charges raised yet. Use “Raise charges” above once a rating category and rate configuration are in place.</div>}
        {a.years.map((y: any) => (
          <div key={y.yearCode} className="lg-mb-3 lg-assessment-view__card">
            <div className={`lg-flex lg-justify-between lg-items-center lg-assessment-view__box-3 ${(y.isCurrent) ? 'lg-assessment-view__div-i8--v1a' : 'lg-assessment-view__div-i8--v1b'}`}>
              <span className="lg-fw-700 lg-text-brand">{y.yearCode}{y.isCurrent && <span className="lg-ml-2 lg-fs-xs lg-text-white lg-assessment-view__band-2">current</span>}<span className="lg-ml-2 lg-fs-xs lg-text-muted lg-capitalize">{y.yearStatus}</span></span>
              <span className="lg-fw-700">{fmtMoney(y.net ?? y.total)}{y.rebate > 0 && <span className="lg-fw-400 lg-fs-sm lg-text-muted lg-ml-2">net</span>}</span>
            </div>
            <table className="lg-w-full lg-collapse lg-fs-base">
              <tbody>
                {y.lines.map((l: any, i: number) => (
                  <tr key={i}>
                    <td className="lg-assessment-view__cell">{l.chargeName}{l.minimumApplied && <span className="lg-ml-2 lg-fs-xs lg-assessment-view__color-amber-750">(minimum applied)</span>}{l.capped && <span className="lg-ml-2 lg-fs-xs lg-text-brand" title={`Uncapped ${fmtMoney(l.uncappedAmount)} — pegged`}>(pegged{l.uncappedAmount != null ? ` from ${fmtMoney(l.uncappedAmount)}` : ''})</span>}{l.rebateAmount > 0 && <span className="lg-ml-2 lg-fs-xs lg-assessment-view__color-green-750">(rebate −{fmtMoney(l.rebateAmount)})</span>}</td>
                    <td className="lg-text-muted lg-assessment-view__cell-3">{l.valueUsed != null ? `${fmtMoney(l.valueUsed)} × ${Number(l.rateInDollar).toFixed(5)}` : l.serviceCount != null ? `${fmtMoney(l.amount / (l.serviceCount || 1))} × ${l.serviceCount} service${l.serviceCount === 1 ? '' : 's'}` : 'fixed charge'}</td>
                    <td className="lg-text-right lg-fw-600 lg-assessment-view__cell-4">{fmtMoney(l.amount)}</td>
                  </tr>
                ))}
                {y.rebate > 0 && (
                  <tr>
                    <td className="lg-fw-600 lg-assessment-view__cell-2" colSpan={2}>Rebate / concession</td>
                    <td className="lg-text-right lg-fw-600 lg-assessment-view__cell-5">−{fmtMoney(y.rebate)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ))}

        {/* THE ASSESSMENT'S FILE. "rates notices or any other module where
            documents/attachments might live" was the second half of the question
            this package answers, and a rates file is genuinely one: the notices,
            the objections, the hardship correspondence, the arrangement and every
            recovery step. They are raised on four different tables and they are
            one file.

            NO `canEdit` PROP, AND THAT IS THE FIX. This drawer is opened from six
            places — the assessments register, arrears, sale-of-land, supplementary,
            the property record — and only one of them holds a `rates.edit` flag to
            pass down. So it was written `canEdit={false}`, and a rate assessment
            could show documents and never receive one: "see, don't file", on the
            half of this work a records specialist named first.

            Threading the permission down six call paths would have put six copies
            of one rule in the UI, and the property screen's copy would have been
            `property.edit` — the wrong permission, drawing an upload control that
            answers 403. So the server answers instead: FileDocuments reads
            `file.canFile` off the record-file endpoint, which is `rates.edit`
            resolved out of the same map `POST /api/attachments` enforces. An
            officer who holds it gets the control; a viewer sees the whole file and
            nothing to press. */}
        {/* The Lockhart demonstration (12 November). */}
        <SectionHead>Interest holds</SectionHead>
        <InterestHoldsPanel assessmentId={id} onChanged={() => { load(); onChanged(); }} />
        <SectionHead>Linked assessments</SectionHead>
        <LinkedAssessmentsPanel assessmentId={id} assessmentNumber={a.assessmentNumber} onChanged={() => { load(); onChanged(); }} />
        <SectionHead>Part of the land exempt</SectionHead>
        <PartExemptPanel assessmentId={id} onChanged={() => { load(); onChanged(); }} />
        <SectionHead>Split this assessment</SectionHead>
        <SplitAssessmentPanel assessmentId={id} onChanged={() => { load(); onChanged(); }} />

        <SectionHead>Documents</SectionHead>
        <FileDocuments register="rate_assessment" recordId={id} title="Documents on this assessment" />
      </div>
    </Drawer>
  );
}

function Card({ label, children }: { label: string; children: any }) {
  return <div className="lg-assessment-view__card-card">
    <div className="lg-fs-xs lg-uppercase lg-text-muted lg-fw-700 lg-assessment-view__letter-spacing-04px">{label}</div>
    <div className="lg-fs-lg lg-mt-1">{children}</div>
  </div>;
}
function SectionHead({ children }: { children: any }) {
  return <div className="lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-assessment-view__section-head-box">{children}</div>;
}
function Row({ k, v }: { k: string; v: any }) {
  return <div className="lg-flex lg-assessment-view__row-box">
    <div className="lg-text-muted lg-fs-md lg-assessment-view__width-120px">{k}</div>
    <div className="lg-flex-1 lg-fs-base">{v}</div>
  </div>;
}
