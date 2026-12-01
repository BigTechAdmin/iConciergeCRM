import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { BrandService } from '../brand/brand.service';
import { printTheme, printButton } from '../common/print-theme';
import { toStateCode } from '../public-holidays/holiday-rules';
import { RatesService } from './rates.service';

import { round2 } from '../common/money';
/* =============================================================================
 * SETTLEMENT STATEMENTS WORDED FOR THE COUNCIL'S STATE (M06 WP01.17; 0367)
 *
 * One statement for a settlement agent, laid out for the council's state:
 *
 *   WA   a response to orders and requisitions: the property and its
 *        valuation, this year's rates and charges including the emergency
 *        services levy, the account, instalments, rates deferred by a
 *        pensioner (which fall due on sale), the apportionment, orders not
 *        complied with, and a new valuation still being processed;
 *   NSW  a settlement statement beside the section 603 certificate: the
 *        property, this year's charges, the account, the apportionment and
 *        orders.
 *
 * The layout follows platform.council.jurisdiction and can be asked for
 * explicitly (?layout=WA). The paragraphs come from settlement_wording, which
 * the council confirms; while any paragraph is unconfirmed the printout says
 * the wording is a draft.
 *
 * PRIVACY. Orders are listed by number, type, Act and what they require; the
 * person an order was given to is not named. The owner on the rate record is
 * named, as a settlement agent's requisition expects.
 * ========================================================================== */
const LAYOUTS = ['WA', 'NSW'];

@Injectable()
export class SettlementStatementService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService, private readonly brand: BrandService) {}

  private async layoutFor(council: string, asked?: string) {
    if (asked) { const a = String(asked).toUpperCase(); if (!LAYOUTS.includes(a)) throw new BadRequestException('The layout is WA or NSW.'); return a; }
    const j = (await this.tenant.query<any>(council, `SELECT jurisdiction FROM platform.council LIMIT 1`))[0]?.jurisdiction;
    return toStateCode(j) === 'WA' ? 'WA' : 'NSW';
  }

  async wording(council: string, layout?: string) {
    const j = await this.layoutFor(council, layout);
    const rows = await this.tenant.query<any>(council,
      `SELECT id, section_key AS "sectionKey", heading, body, confirmed, confirmed_at AS "confirmedAt" FROM property.settlement_wording WHERE jurisdiction=$1 ORDER BY sort_order`, [j]);
    return { layout: j, sections: rows };
  }

  async saveWording(council: string, user: string | null, dto: any) {
    if (!dto.id) throw new BadRequestException('Choose the paragraph.');
    const heading = String(dto.heading || '').trim(), body = String(dto.body || '').trim();
    if (!heading || !body) throw new BadRequestException('A paragraph needs a heading and its wording.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.settlement_wording SET heading=$2, body=$3, confirmed=$4, confirmed_by=CASE WHEN $4 THEN $5::uuid END, confirmed_at=CASE WHEN $4 THEN now() END, updated_at=now() WHERE id=$1 RETURNING id`,
        [dto.id, heading, body, dto.confirmed === true, user]);
      if (!r.rowCount) throw new NotFoundException('There is no such paragraph.');
      return { id: dto.id, confirmed: dto.confirmed === true };
    });
  }

  async statement(council: string, assessmentId: string, q: { settlementDate?: string; layout?: string; reference?: string }) {
    const layout = await this.layoutFor(council, q.layout);
    const ap = await this.rates.apportionment(council, assessmentId, q.settlementDate);
    const a = await this.rates.getAssessment(council, assessmentId);
    const [prop] = await this.tenant.query<any>(council,
      `SELECT p.id, p.property_number AS "propertyNumber", p.landgate_valuation_number AS "valuationNumber", p.title_display AS "legalDescription",
              v.annual_value AS grv, v.land_value AS uv, v.effective_date AS "valuationDate"
         FROM property.rate_assessment ra JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN LATERAL (SELECT annual_value, land_value, effective_date FROM property.valuation WHERE property_id=p.id AND is_current ORDER BY effective_date DESC NULLS LAST LIMIT 1) v ON true
        WHERE ra.id=$1`, [assessmentId]);
    const cyLines = (((a.years || []).find((y: any) => y.isCurrent) || {}).lines || []).map((l: any) => ({ charge: l.chargeName, kind: l.chargeKind, amount: round2(l.amount), rebate: round2(l.rebateAmount || 0), net: round2(Number(l.amount || 0) - Number(l.rebateAmount || 0)) }));
    const [fy] = await this.tenant.query<any>(council, `SELECT interest_rate_percent AS rate FROM property.financial_year WHERE is_current LIMIT 1`);
    const inst = await this.rates.instalmentPosition(council, assessmentId);
    const deferred = round2(Number((await this.tenant.query<any>(council, `SELECT COALESCE(sum(amount),0) AS v FROM property.rate_deferment WHERE assessment_id=$1`, [assessmentId]))[0]?.v || 0));
    const orders = prop ? await this.tenant.query<any>(council,
      `SELECT o.order_number AS "orderNumber", ot.name AS type, o.act, o.provision, o.requires_what AS "requires", o.stage
         FROM property.regulatory_order o JOIN property.order_type ot ON ot.id=o.order_type_id
        WHERE o.property_id=$1 AND o.stage IN ('intention','given') AND o.complied_at IS NULL AND COALESCE(o.compliance,'pending') NOT IN ('complied')
        ORDER BY o.order_number`, [prop.id]) : [];
    const actName: Record<string, string> = layout === 'WA'
      ? { lg_act: 'Local Government Act 1995', epa_act: 'Planning and Development Act 2005', other: 'Other' }
      : { lg_act: 'Local Government Act 1993', epa_act: 'Environmental Planning and Assessment Act 1979', other: 'Other' };
    for (const o of orders) o.act = actName[o.act] || o.act;
    const pendingValuation = prop ? Number((await this.tenant.query<any>(council,
      `SELECT count(*) AS n FROM property.valuation_roll_line l JOIN property.valuation_roll_import i ON i.id=l.import_id AND i.status='staged' WHERE l.property_id=$1 AND l.match_status IN ('changed','first')`, [prop.id]))[0]?.n || 0) > 0 : false;
    const wording = await this.wording(council, layout);
    const buckets = (a.balanceBreakdown?.buckets || []).map((b: any) => ({ label: b.label, outstanding: round2(b.outstanding) }));
    return {
      layout, reference: q.reference || null, issuedOn: new Date().toISOString().slice(0, 10),
      assessmentNumber: a.assessmentNumber, address: a.address, owner: a.ratepayer || null, category: a.category || null,
      property: prop ? { propertyNumber: prop.propertyNumber, valuationNumber: prop.valuationNumber, legalDescription: prop.legalDescription, grv: prop.grv == null ? null : Number(prop.grv), uv: prop.uv == null ? null : Number(prop.uv), valuationDate: prop.valuationDate } : null,
      currentYear: { lines: cyLines, esl: round2(cyLines.filter((l: any) => l.kind === 'esl').reduce((t: number, l: any) => t + l.net, 0)), total: round2(cyLines.reduce((t: number, l: any) => t + l.net, 0)) },
      account: { buckets, balance: round2(Number(a.balance || 0)) },
      interestRatePercent: fy?.rate == null ? null : Number(fy.rate),
      instalments: (inst.instalments || []).filter((i: any) => i.outstanding > 0).map((i: any) => ({ seq: i.seq, dueDate: i.dueDate, outstanding: i.outstanding })),
      deferred,
      payableAtSettlement: round2(Math.max(0, Number(a.balance || 0)) + (layout === 'WA' ? deferred : 0)),
      apportionment: { settlementDate: ap.settlementDate, year: ap.year, vendorDays: ap.vendorDays, purchaserDays: ap.purchaserDays, lines: ap.lines, totals: ap.totals },
      orders, pendingValuation,
      wording: wording.sections, draft: wording.sections.some((s: any) => !s.confirmed),
    };
  }

  async statementHtml(council: string, assessmentId: string, q: { settlementDate?: string; layout?: string; reference?: string }) {
    const s = await this.statement(council, assessmentId, q);
    const T = printTheme(await this.brand.tokens(council));
    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'Council';
    const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[m]);
    const money = (v: any) => `$${Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const dmy = (v: any) => { if (!v) return ''; const d = new Date(String(v).slice(0, 10) + 'T00:00:00Z'); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`; };
    const para = (key: string) => { const w = s.wording.find((x: any) => x.sectionKey === key); return w ? `<h2>${esc(w.heading)}</h2><p>${esc(w.body)}</p>` : ''; };
    const wa = s.layout === 'WA';
    const title = wa ? 'Response to orders and requisitions' : 'Settlement statement';
    const charges = s.currentYear.lines.map((l: any) => `<tr><td>${esc(l.charge)}</td><td class="r">${money(l.amount)}</td><td class="r">${l.rebate ? money(l.rebate) : ''}</td><td class="r">${money(l.net)}</td></tr>`).join('');
    const account = s.account.buckets.map((b: any) => `<tr><td>${esc(b.label)}</td><td class="r">${money(b.outstanding)}</td></tr>`).join('');
    const apRows = s.apportionment.lines.map((l: any) => `<tr><td>${esc(l.chargeName)}</td><td class="r">${money(l.annual)}</td><td class="r">${money(l.vendor)}</td><td class="r">${money(l.purchaser)}</td></tr>`).join('');
    const orders = s.orders.length
      ? `<table><thead><tr><th>Order</th><th>Type</th><th>Act and provision</th><th>Requires</th><th>Stage</th></tr></thead><tbody>${s.orders.map((o: any) => `<tr><td>${esc(o.orderNumber)}</td><td>${esc(o.type)}</td><td>${esc(o.act)}${o.provision ? `, ${esc(o.provision)}` : ''}</td><td>${esc(o.requires || '')}</td><td>${o.stage === 'intention' ? 'Notice of intention' : 'Order given'}</td></tr>`).join('')}</tbody></table>`
      : '<p>No orders or notices that have not been complied with are recorded against the land.</p>';
    const inst = s.instalments.length ? `<p>Instalments still to be paid this year: ${s.instalments.map((i: any) => `instalment ${i.seq} due ${dmy(i.dueDate)}, ${money(i.outstanding)}`).join('; ')}.</p>` : '';
    const p = s.property;
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} ${esc(s.assessmentNumber)}</title>
<style>
  body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:780px;margin:22px auto;padding:0 24px;font-size:13.5px;line-height:1.5}
  h1{font-size:18px;color:${T.brand};margin:0 0 2px} h2{font-size:14px;color:${T.brand};margin:16px 0 4px}
  .sub{color:#666;font-size:12.5px;margin-bottom:12px} .draft{border:2px solid #b45309;color:#b45309;padding:6px 10px;border-radius:6px;margin:8px 0;font-weight:600}
  .box{border:1px solid ${T.edge};border-radius:8px;padding:10px 14px;margin:8px 0;background:${T.wash}}
  table{border-collapse:collapse;width:100%;margin:8px 0;font-size:13px} th,td{padding:6px 9px;border-bottom:1px solid #eee;text-align:left}
  th{background:${T.chip};color:${T.brand};font-size:11.5px;text-transform:uppercase;letter-spacing:.4px} td.r,th.r{text-align:right;font-variant-numeric:tabular-nums}
  tfoot td{font-weight:800;border-top:2px solid ${T.brand}} .total{font-size:15px;font-weight:800}
  @media print{body{margin:0}.noprint{display:none}}
</style></head><body>
  <h1>${esc(councilName)}: ${esc(title)}</h1>
  <div class="sub">Issued ${dmy(s.issuedOn)}${s.reference ? `. Your reference ${esc(s.reference)}` : ''}</div>
  ${s.draft ? '<div class="draft">Draft wording: the council has not yet confirmed the paragraphs on this statement.</div>' : ''}
  ${para('intro')}
  <div class="box">
    <b>Assessment ${esc(s.assessmentNumber)}</b>, ${esc(s.address || '')}<br>
    ${s.owner ? `Owner on the rate record: ${esc(s.owner)}<br>` : ''}
    ${p?.legalDescription ? `Land: ${esc(p.legalDescription)}<br>` : ''}
    ${wa && p?.valuationNumber ? `Landgate valuation number ${esc(p.valuationNumber)}<br>` : ''}
    ${p && (p.grv != null || p.uv != null) ? `${wa ? (p.grv != null ? `Gross rental value ${money(p.grv)}` : `Unimproved value ${money(p.uv)}`) : `Land value ${money(p.uv ?? p.grv)}`}${p.valuationDate ? `, effective ${dmy(p.valuationDate)}` : ''}<br>` : ''}
    ${s.category ? `Rating category: ${esc(s.category)}` : ''}
  </div>
  ${para('rates')}
  <table><thead><tr><th>This year's rates and charges</th><th class="r">Levied</th><th class="r">Rebate</th><th class="r">Net</th></tr></thead>
    <tbody>${charges || '<tr><td colspan="4">Nothing has been levied this year.</td></tr>'}</tbody>
    <tfoot><tr><td>Total</td><td></td><td></td><td class="r">${money(s.currentYear.total)}</td></tr></tfoot></table>
  ${wa ? para('esl') + `<p>Emergency services levy this year: ${money(s.currentYear.esl)}.</p>` : ''}
  <table><thead><tr><th>The account</th><th class="r">Outstanding</th></tr></thead><tbody>${account || '<tr><td colspan="2">Nothing outstanding.</td></tr>'}</tbody>
    <tfoot><tr><td>${s.account.balance < 0 ? 'In credit' : 'Owing on the account'}</td><td class="r">${money(Math.abs(s.account.balance))}</td></tr></tfoot></table>
  ${inst}
  ${wa ? para('deferred') + `<p>Rates deferred on the land: ${money(s.deferred)}.</p>` : ''}
  ${para('interest')}
  ${s.interestRatePercent != null ? `<p>The rate set for this year is ${s.interestRatePercent} per cent a year.</p>` : ''}
  <p class="total">Payable to the council at settlement: ${money(s.payableAtSettlement)}${wa && s.deferred ? ', including deferred rates' : ''}.</p>
  ${para('apportionment')}
  <p>Settlement ${dmy(s.apportionment.settlementDate)}: the vendor ${s.apportionment.vendorDays} days, the purchaser ${s.apportionment.purchaserDays} days of the ${s.apportionment.year.totalDays}-day rating year.</p>
  <table><thead><tr><th>Charge</th><th class="r">Annual</th><th class="r">Vendor</th><th class="r">Purchaser</th></tr></thead><tbody>${apRows}</tbody>
    <tfoot><tr><td>Total</td><td class="r">${money(s.apportionment.totals.annual)}</td><td class="r">${money(s.apportionment.totals.vendor)}</td><td class="r">${money(s.apportionment.totals.purchaser)}</td></tr></tfoot></table>
  ${para('orders')}
  ${orders}
  ${wa && s.pendingValuation ? '<p>A new valuation of the land is being processed. An interim rate may be raised from the date of valuation.</p>' : ''}
  ${para('validity')}
  ${printButton(T)}
</body></html>`;
  }
}
