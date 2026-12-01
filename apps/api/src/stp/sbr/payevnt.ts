/* =============================================================================
 * STP PHASE 2 PAY EVENT MESSAGES: PAYEVNT.0004 2020 (payer) and
 * PAYEVNTEMP.0004 2020 (payee), as XML.
 *
 * Built from the ATO's published PAYEVNT.0004 2020 package (the Business
 * Implementation Guide and message structure tables on sbr.gov.au). The
 * element names follow those tables; the final word on them is the package's
 * schemas, which BTC runs against in the ATO's External Vendor Test
 * Environment (EVTE) as part of conformance. Everything a name can be wrong
 * about is in this one file, so a correction found in EVTE is made here once.
 *
 * Rules carried out here, from the guide:
 *  - Submit carries the payer's period totals and at least one payee; Update
 *    carries payee year-to-date figures only and never payer totals.
 *  - Pay/Update Date: the payday for a submit; the as-at date for an update in
 *    the current year; 30 June of that year for a prior year update.
 *  - Run Date/Time Stamp in UTC, ccyy-mm-ddThh:mm:ssZ, never later than the
 *    Pay/Update Date for a submit.
 *  - A full file replacement reuses the original Submission Id.
 *  - The Final Event Indicator rides on a submit or an update.
 *  - The declaration is made by the payer's nominated person before sending.
 * ========================================================================== */
export const NS_PAYEVNT = 'http://www.sbr.gov.au/ato/payevnt';
export const NS_PAYEVNTEMP = 'http://www.sbr.gov.au/ato/payevntemp';

export const xmlEscape = (v: any) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const amt = (n: any) => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);

/** An element with text, or with children; empty values are left out, as the
 *  message structure tables ask for optional elements with no value. */
function el(name: string, content: string | number | boolean | null | undefined | string[]): string {
  if (content == null || content === '') return '';
  if (Array.isArray(content)) { const inner = content.join(''); return inner ? `<tns:${name}>${inner}</tns:${name}>` : ''; }
  return `<tns:${name}>${xmlEscape(content)}</tns:${name}>`;
}

export type PayerInput = {
  bmsId: string; abn: string; branch: string; name: string;
  contactName?: string | null; contactEmail?: string | null; contactPhone?: string | null;
  payUpdateDate: string; runTimestamp: string; submissionId: string; payeeCount: number;
  action: 'submit' | 'update'; fullFileReplacement: boolean;
  periodPayg?: number; periodGross?: number;
  declarantName: string; declarationDate: string;
};

export type PayeeInput = {
  payrollId: string; previousPayrollId?: string | null; tfn: string;
  familyName: string; givenName: string; otherGivenName?: string | null;
  dateOfBirth: string;
  address: { line1: string; line2?: string | null; suburb: string; state: string; postcode: string; country: string };
  email?: string | null; phone?: string | null;
  startDate?: string | null; endDate?: string | null; cessationType?: string | null;
  employmentBasis: string; taxTreatmentCode: string;
  periodStart: string; periodEnd: string; final: boolean;
  incomeType: string;
  ytd: { payg: number; grossResidual: number; overtime: number; allowances: number; paidLeave: number; super: number };
};

/** The payer record (parent). */
export function buildPayer(p: PayerInput): string {
  const totals = p.action === 'submit'
    ? el('IncomeTaxAndRemuneration', [el('PayAsYouGoWithholdingTaxWithheldA', amt(p.periodPayg)), el('TotalGrossPaymentsWithholdingA', amt(p.periodGross))])
    : '';
  return `<tns:PAYEVNT xmlns:tns="${NS_PAYEVNT}">` + el('Rp', [
    el('SoftwareInformationBusinessManagementSystemId', p.bmsId),
    el('AustralianBusinessNumberId', p.abn.replace(/\s/g, '')),
    el('OrganisationDetailsOrganisationBranchC', p.branch),
    el('OrganisationName', [el('DetailsOrganisationalNameT', p.name), el('PersonUnstructuredNameFullNameT', p.contactName)]),
    el('ElectronicContact', [el('ElectronicMailAddressT', p.contactEmail), el('TelephoneMinimalN', (p.contactPhone || '').replace(/\D/g, ''))]),
    el('Payroll', [
      el('PaymentRecordTransactionD', p.payUpdateDate),
      el('InteractionRecordCt', p.payeeCount),
      el('MessageTimestampGenerationDt', p.runTimestamp),
      el('InteractionTransactionId', p.submissionId),
      el('AmendmentI', p.fullFileReplacement ? 'true' : 'false'),
      totals,
    ]),
    el('Declaration', [el('SignatoryIdentifierT', p.declarantName), el('SignatureD', p.declarationDate), el('StatementAcceptedI', 'true')]),
  ]) + `</tns:PAYEVNT>`;
}

/** One payee record (child). */
export function buildPayee(e: PayeeInput, tfnOverride?: string): string {
  const [y, m, d] = e.dateOfBirth.split('-');
  return `<tns:PAYEVNTEMP xmlns:tns="${NS_PAYEVNTEMP}">` + el('Payee', [
    el('Identifiers', [
      el('TaxFileNumberId', tfnOverride ?? e.tfn),
      el('EmploymentPayrollNumberId', e.payrollId),
      el('PreviousPayrollIDEmploymentPayrollNumberId', e.previousPayrollId),
    ]),
    el('PersonNameDetails', [el('FamilyNameT', e.familyName), el('GivenNameT', e.givenName), el('OtherGivenNameT', e.otherGivenName)]),
    el('PersonDemographicDetails', [el('BirthDm', d), el('BirthM', m), el('BirthY', y)]),
    el('AddressDetails', [el('Line1T', e.address.line1), el('Line2T', e.address.line2), el('LocalityNameT', e.address.suburb), el('StateOrTerritoryC', e.address.state), el('PostcodeT', e.address.postcode), el('CountryC', e.address.country || 'au')]),
    el('ElectronicContact', [el('ElectronicMailAddressT', e.email), el('TelephoneMinimalN', (e.phone || '').replace(/\D/g, ''))]),
    el('EmployerConditions', [el('EmploymentStartD', e.startDate), el('EmploymentEndD', e.endDate), el('PaymentBasisC', e.employmentBasis), el('CessationTypeC', e.cessationType), el('TaxTreatmentC', e.taxTreatmentCode)]),
    el('RemunerationIncomeTaxPayAsYouGoWithholding', [
      el('PayrollPeriod', [el('StartD', e.periodStart), el('EndD', e.periodEnd), el('RemunerationPayrollEventFinalI', e.final ? 'true' : 'false')]),
      el('IndividualNonBusiness', [
        el('IncomeStreamTypeC', e.incomeType),
        el('AddressDetailsCountryC', e.address.country || 'au'),
        el('PayAsYouGoWithholdingTaxWithheldA', amt(e.ytd.payg)),
        el('GrossA', amt(e.ytd.grossResidual)),
        e.ytd.paidLeave ? el('PaidLeaveCollection', [el('TypeC', 'O'), el('PaymentA', amt(e.ytd.paidLeave))]) : '',
        e.ytd.allowances ? el('AllowanceCollection', [el('TypeC', 'OD'), el('OtherAllowanceTypeDe', 'Award allowances'), el('EmploymentAllowancesA', amt(e.ytd.allowances))]) : '',
        e.ytd.overtime ? el('OvertimePaymentA', amt(e.ytd.overtime)) : '',
      ]),
      el('SuperannuationContribution', [el('EntitlementTypeC', 'L'), el('EmployerContributionsYearToDateA', amt(e.ytd.super))]),
    ]),
  ]) + `</tns:PAYEVNTEMP>`;
}

/** A TFN as it may be shown or stored: the last three digits only. */
export const maskTfn = (t: string) => { const s = String(t || '').replace(/\D/g, ''); return s.length >= 3 ? `XXXXXX${s.slice(-3)}` : 'XXXXXXXXX'; };

/** The ATO's TFN check digit test (weights 1,4,3,7,5,8,6,9,10, modulus 11). */
export function validTfn(v: string): boolean {
  const s = String(v || '').replace(/\D/g, '');
  if (s.length !== 9) return false;
  const w = [1, 4, 3, 7, 5, 8, 6, 9, 10];
  return s.split('').reduce((t, ch, i) => t + Number(ch) * w[i], 0) % 11 === 0;
}
