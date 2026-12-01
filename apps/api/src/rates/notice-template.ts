/* =============================================================================
 * THE COUNCIL'S WORDING ON THE RATE NOTICE (12 November).
 *
 * The parts a council may word for itself: the banner across the top, a message
 * on the front, the heading and the sections of the back page, and a footer.
 * The figures are never part of it. Text is plain, with **bold**, blank lines
 * between paragraphs, and merge fields in double braces.
 * ===========================================================================*/
export type NoticeTemplate = {
  banner?: string; frontMessage?: string; backTitle?: string;
  backSections?: Array<{ heading: string; body: string }>; footer?: string;
};

export const NOTICE_MERGE_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'councilName', label: 'Council name' }, { key: 'ratepayerName', label: 'Ratepayer name' },
  { key: 'assessmentNumber', label: 'Assessment number' }, { key: 'propertyAddress', label: 'Property address' },
  { key: 'totalDue', label: 'Total amount due' }, { key: 'dueDate', label: 'Due date' },
  { key: 'financialYear', label: 'Rating year' }, { key: 'yearStart', label: 'Rating year start' }, { key: 'yearEnd', label: 'Rating year end' },
  { key: 'interestRate', label: 'Interest rate (% a year)' }, { key: 'phone', label: 'Council phone' }, { key: 'website', label: 'Council website' },
];

/** The shipped wording, as a starting point for the editor. */
export const DEFAULT_NOTICE_TEMPLATE: Required<NoticeTemplate> = {
  banner: 'RATE NOTICE FOR {{yearStart}} TO {{yearEnd}}',
  frontMessage: '',
  backTitle: 'Important information',
  backSections: [
    { heading: 'Payment options', body: '**Full payment**: pay your rate account in full by the due date; interest is payable on all overdue amounts.\n\n**Instalments**: pay by quarterly instalments as shown on the front of this notice, or pay more than one instalment at a time. If you choose instalments we send separate notices for the 2nd, 3rd and 4th instalments at least 30 days before each payment date.' },
    { heading: 'Financial hardship', body: 'If you are experiencing financial hardship, please contact us on {{phone}} to request a review of your account.' },
    { heading: 'Penalty for late payment', body: 'The due date on this notice applies to current charges only. All arrears, previous instalments, interest, legal charges and bank fees are due and payable immediately. Interest on overdue rates and charges is charged daily at {{interestRate}}% a year.' },
    { heading: 'Rebate for eligible pensioners', body: 'Ratepayers who hold a Pensioner concession card on the date of service of a rate notice are eligible for a rebate on their rates and domestic waste management charges. Application forms are available on request.' },
    { heading: 'Rateable value', body: 'The land values used for rating are supplied by the Valuer General. Objections to a land value must be made to the Valuer General. Whether or not an objection is pending, the rates must be paid by the due date.' },
    { heading: 'Categorisation of land', body: '**Declaration of Rating Category (s520 LGA 1993)**: the rating category of your land is shown on this notice. If this category changes, you must notify us within 30 days.\n\n**Application for change of category (s525 LGA 1993)**: you can ask us at any time to review the category your land is in.' },
  ],
  footer: '',
};

/** Escape, apply **bold**, paragraphs and merge fields. */
export function renderNoticeText(text: string, merge: Record<string, string>, paragraphs = true): string {
  const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[m]);
  let s = esc(text);
  s = s.replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (_m, k) => esc(merge[k] ?? ''));
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  if (!paragraphs) return s.replace(/\n/g, '<br>');
  return s.split(/\n\s*\n/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}

/** Only the parts this template knows, trimmed to sensible sizes. */
export function cleanNoticeTemplate(b: any): NoticeTemplate {
  const str = (v: any, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
  const out: NoticeTemplate = {};
  if (str(b?.banner, 200).trim()) out.banner = str(b.banner, 200);
  if (str(b?.frontMessage, 3000).trim()) out.frontMessage = str(b.frontMessage, 3000);
  if (str(b?.backTitle, 120).trim()) out.backTitle = str(b.backTitle, 120);
  if (Array.isArray(b?.backSections)) {
    const secs = b.backSections.slice(0, 30).map((x: any) => ({ heading: str(x?.heading, 160), body: str(x?.body, 6000) })).filter((x: any) => x.heading.trim() || x.body.trim());
    if (secs.length) out.backSections = secs;
  }
  if (str(b?.footer, 2000).trim()) out.footer = str(b.footer, 2000);
  return out;
}
