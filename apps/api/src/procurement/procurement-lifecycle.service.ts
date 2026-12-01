import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { ApService } from '../ap/ap.service';
import { ProcurementService } from './procurement.service';
import { escPrint } from '../common/print-theme';

import { round2 } from '../common/money';
/* =============================================================================
 * THE PROCUREMENT LIFECYCLE (M09; migration 0382)
 *
 *   quote bands      what the purchasing policy asks for at each value
 *   RFQs             items, criteria and weights, suppliers invited by hand or
 *                    from a panel and emailed the request, responses priced
 *                    and scored, the evaluation ranked, and the winner turned
 *                    straight into a purchase order (WP05.12, WP05.13, WP05.30)
 *   panels           pre-qualified suppliers by service type (WP05.29)
 *   contract KPIs    a contract's own measures and their results (WP05.26)
 *   reports          retrospective orders, order to invoice variance, orders
 *                    with their invoices, open orders capital or operating,
 *                    goods received not invoiced, orders and invoices by job
 *                    or RFT, conflict of interest declarations (WP05.14,
 *                    WP05.17, WP05.18, WP05.19, WP05.27, WP05.28)
 *   claims           an approved expense claim paid through AP (WP05.22)
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const fyStart = () => { const n = new Date(); return `${n.getUTCMonth() >= 6 ? n.getUTCFullYear() : n.getUTCFullYear() - 1}-07-01`; };
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class ProcurementLifecycleService {
  constructor(private readonly tenant: TenantService, private readonly email: EmailService, private readonly ap: ApService, private readonly proc: ProcurementService) {}

  /* ---- Quote bands ------------------------------------------------------------- */
  bands(council: string) {
    return this.tenant.query(council, `SELECT id, from_value AS "fromValue", min_quotes AS "minQuotes", written, tender, description FROM property.procurement_quote_band ORDER BY from_value`);
  }
  async saveBands(council: string, user: string | null, dto: any) {
    const bands: any[] = Array.isArray(dto.bands) ? dto.bands : [];
    if (!bands.length || !bands.some((b) => Number(b.fromValue) === 0)) throw new BadRequestException('The bands start at $0.');
    for (const b of bands) if (!(Number(b.fromValue) >= 0) || !(Number(b.minQuotes) >= 0) || !String(b.description || '').trim()) throw new BadRequestException('Each band needs a starting value, a number of quotes and a description.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.procurement_quote_band`);
      for (const b of bands) await c.query(`INSERT INTO property.procurement_quote_band (from_value, min_quotes, written, tender, description) VALUES ($1,$2,$3,$4,$5)`, [round2(b.fromValue), Number(b.minQuotes), b.written !== false, !!b.tender, String(b.description).trim()]);
    });
    return this.bands(council);
  }
  async bandFor(council: string, value: number) {
    const [b] = await this.tenant.query<any>(council, `SELECT from_value AS "fromValue", min_quotes AS "minQuotes", written, tender, description FROM property.procurement_quote_band WHERE from_value <= $1 ORDER BY from_value DESC LIMIT 1`, [round2(value)]);
    return b || null;
  }

  /* ---- Panels -------------------------------------------------------------------- */
  panels(council: string) {
    return this.tenant.query(council,
      `SELECT p.id, p.name, p.service_type AS "serviceType", p.starts_on AS "startsOn", p.ends_on AS "endsOn", p.reference, p.is_active AS "isActive",
              COALESCE((SELECT json_agg(json_build_object('creditorId', c.id, 'name', c.name) ORDER BY c.name) FROM property.procurement_panel_member m JOIN property.ap_creditor c ON c.id=m.creditor_id WHERE m.panel_id=p.id), '[]') AS members
         FROM property.procurement_panel p ORDER BY p.service_type, p.name`);
  }
  async savePanel(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim(), type = String(dto.serviceType || '').trim();
    if (!name || !type) throw new BadRequestException('A panel needs a name and the service type it covers.');
    if (dto.startsOn && dto.endsOn && dto.endsOn < dto.startsOn) throw new BadRequestException('A panel ends after it starts.');
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [name, type, dto.startsOn || null, dto.endsOn || null, dto.reference || null, dto.isActive !== false];
      const id = dto.id
        ? (await c.query(`UPDATE property.procurement_panel SET name=$2, service_type=$3, starts_on=$4, ends_on=$5, reference=$6, is_active=$7 WHERE id=$1 RETURNING id`, [dto.id, ...vals])).rows[0]?.id
        : (await c.query(`INSERT INTO property.procurement_panel (name, service_type, starts_on, ends_on, reference, is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, vals)).rows[0].id;
      if (!id) throw new NotFoundException('There is no such panel.');
      if (Array.isArray(dto.memberIds)) {
        await c.query(`DELETE FROM property.procurement_panel_member WHERE panel_id=$1`, [id]);
        for (const m of dto.memberIds) await c.query(`INSERT INTO property.procurement_panel_member (panel_id, creditor_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, m]);
      }
      return { id };
    });
  }

  /* ---- RFQs ---------------------------------------------------------------------- */
  async rfq(council: string, id: string) {
    const [t] = await this.tenant.query<any>(council,
      `SELECT t.id, t.tender_number AS "tenderNumber", t.title, t.method, t.status, t.estimated_value AS "estimatedValue", t.close_date AS "closeDate", t.lines, t.criteria,
              t.panel_id AS "panelId", t.po_id AS "poId", t.job_id AS "jobId", t.min_quotes AS "minQuotes", po.po_number AS "poNumber"
         FROM property.procurement_tender t LEFT JOIN property.purchase_order po ON po.id=t.po_id WHERE t.id=$1`, [id]);
    if (!t) throw new NotFoundException('There is no such request.');
    t.invites = await this.tenant.query(council, `SELECT i.creditor_id AS "creditorId", c.name, i.email, i.sent_at AS "sentAt" FROM property.procurement_tender_invite i JOIN property.ap_creditor c ON c.id=i.creditor_id WHERE i.tender_id=$1 ORDER BY c.name`, [id]);
    t.band = await this.bandFor(council, Number(t.estimatedValue));
    return t;
  }

  async saveRfqDetail(council: string, user: string | null, id: string, dto: any) {
    const lines = (Array.isArray(dto.lines) ? dto.lines : []).filter((l: any) => String(l.description || '').trim()).map((l: any) => ({
      description: String(l.description).trim(), quantity: Number(l.quantity || 1), unit: l.unit || null, accountCode: l.accountCode || null, jobId: l.jobId || null, taxable: l.taxable !== false }));
    const criteria = (Array.isArray(dto.criteria) ? dto.criteria : []).filter((k: any) => String(k.name || '').trim()).map((k: any) => ({ name: String(k.name).trim(), weight: Number(k.weight) }));
    if (criteria.some((k: any) => !(k.weight > 0))) throw new BadRequestException('Each criterion has a weight above nothing.');
    if (criteria.length && Math.abs(criteria.reduce((t: number, k: any) => t + k.weight, 0) - 100) > 0.01) throw new BadRequestException('The criteria weights add up to 100.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.procurement_tender SET lines=$2, criteria=$3, panel_id=$4, job_id=$5, updated_at=now() WHERE id=$1 AND status NOT IN ('awarded','cancelled') RETURNING id`,
        [id, JSON.stringify(lines), JSON.stringify(criteria), dto.panelId || null, dto.jobId || null]);
      if (!r.rowCount) throw new BadRequestException('An awarded or cancelled request cannot be changed.');
      return { id, lines: lines.length, criteria: criteria.length };
    });
  }

  /** Invite suppliers, by hand or every current member of a panel, and email
   *  each the request. A supplier with no email address is invited and listed
   *  so the officer can send it another way. */
  async invite(council: string, user: string | null, id: string, dto: any) {
    const t = await this.rfq(council, id);
    if (['awarded', 'cancelled'].includes(t.status)) throw new BadRequestException('This request is closed.');
    let ids: string[] = Array.isArray(dto.creditorIds) ? dto.creditorIds : [];
    if (dto.panelId) {
      const [p] = await this.tenant.query<any>(council, `SELECT id, name, ends_on::text AS ends FROM property.procurement_panel WHERE id=$1 AND is_active`, [dto.panelId]);
      if (!p) throw new BadRequestException('That panel is not in use.');
      if (p.ends && p.ends < today()) throw new BadRequestException(`The ${p.name} panel ended on ${p.ends}.`);
      ids = [...ids, ...(await this.tenant.query<any>(council, `SELECT creditor_id FROM property.procurement_panel_member WHERE panel_id=$1`, [dto.panelId])).map((r) => r.creditor_id)];
    }
    ids = [...new Set(ids)];
    if (!ids.length) throw new BadRequestException('Choose the suppliers to invite, or a panel.');
    const sent: string[] = []; const noEmail: string[] = [];
    const html = this.rfqHtml(t, await this.councilName(council));
    for (const cid of ids) {
      const [cr] = await this.tenant.query<any>(council, `SELECT id, name, email, status FROM property.ap_creditor WHERE id=$1`, [cid]);
      if (!cr || cr.status !== 'active') continue;
      await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.procurement_tender_invite (tender_id, creditor_id, email, invited_by) VALUES ($1,$2,$3,$4) ON CONFLICT (tender_id, creditor_id) DO UPDATE SET email=EXCLUDED.email`, [id, cid, cr.email || null, user]));
      if (cr.email && dto.send !== false) {
        await this.email.sendQueued(council, { to: cr.email, subject: `Request for quote ${t.tenderNumber}: ${t.title}`, html }, { userId: user, logComms: false, dedupeKey: `rfq:${id}:${cid}` });
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.procurement_tender_invite SET sent_at=now() WHERE tender_id=$1 AND creditor_id=$2`, [id, cid]));
        sent.push(cr.name);
      } else noEmail.push(cr.name);
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.procurement_tender SET status=CASE WHEN status='draft' THEN 'invited' ELSE status END, updated_at=now() WHERE id=$1`, [id]));
    return { invited: sent.length + noEmail.length, emailed: sent, noEmail };
  }

  private async councilName(council: string) { return (await this.tenant.query<any>(council, `SELECT name FROM platform.council ORDER BY created_at LIMIT 1`))[0]?.name || 'The council'; }
  rfqHtml(t: any, councilName: string) {
    const rows = (t.lines || []).map((l: any, i: number) => `<tr><td>${i + 1}</td><td>${escPrint(l.description)}</td><td style="text-align:right">${l.quantity}</td><td>${escPrint(l.unit || '')}</td><td></td></tr>`).join('');
    const crit = (t.criteria || []).map((k: any) => `<li>${escPrint(k.name)}: ${k.weight}%</li>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Request for quote ${escPrint(t.tenderNumber)}</title><style>body{font-family:Arial,sans-serif;font-size:13px;margin:28px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px}</style></head><body>
      <h1 style="font-size:18px">Request for quote ${escPrint(t.tenderNumber)}</h1><p>${escPrint(councilName)} invites your quote for: <b>${escPrint(t.title)}</b>.</p>
      ${t.closeDate ? `<p>Quotes close on ${escPrint(String(t.closeDate).slice(0, 10))}.</p>` : ''}
      <table><thead><tr><th>#</th><th>Item</th><th>Quantity</th><th>Unit</th><th>Your price (excluding GST)</th></tr></thead><tbody>${rows}</tbody></table>
      ${crit ? `<p>Quotes will be evaluated on:</p><ul>${crit}</ul>` : ''}<p>Please reply to this email with your quote.</p></body></html>`;
  }

  /** A response priced per item and scored against each criterion (0 to 10);
   *  the weighted score is out of 100. */
  async scoreResponse(council: string, user: string | null, responseId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT r.*, t.criteria, t.lines, t.status FROM property.procurement_tender_response r JOIN property.procurement_tender t ON t.id=r.tender_id WHERE r.id=$1`, [responseId])).rows[0];
      if (!r) throw new NotFoundException('There is no such response.');
      if (r.status === 'awarded') throw new BadRequestException('The request has been awarded.');
      const criteria: any[] = r.criteria || [];
      const scores: Record<string, number> = {};
      for (const k of criteria) {
        const v = Number(dto.scores?.[k.name]);
        if (dto.scores?.[k.name] == null || !(v >= 0 && v <= 10)) throw new BadRequestException(`Score "${k.name}" from 0 to 10.`);
        scores[k.name] = v;
      }
      const weighted = criteria.length ? round2(criteria.reduce((t, k) => t + scores[k.name] * k.weight / 10, 0)) : null;
      let linePrices: any[] = r.line_prices || [];
      let amount = Number(r.amount);
      if (Array.isArray(dto.linePrices)) {
        if (dto.linePrices.length !== (r.lines || []).length) throw new BadRequestException('Give a price for each item asked for.');
        linePrices = dto.linePrices.map((p: any) => round2(p));
        amount = round2((r.lines || []).reduce((t: number, l: any, i: number) => t + Number(l.quantity) * linePrices[i], 0));
      }
      await c.query(`UPDATE property.procurement_tender_response SET scores=$2, weighted_score=$3, line_prices=$4, amount=$5, conforming=$6 WHERE id=$1`, [responseId, JSON.stringify(scores), weighted, JSON.stringify(linePrices), amount, dto.conforming !== false]);
      return { id: responseId, weightedScore: weighted, amount };
    });
  }

  async evaluation(council: string, id: string) {
    const t = await this.rfq(council, id);
    const rs = await this.tenant.query<any>(council,
      `SELECT r.id, r.supplier_name AS supplier, r.creditor_id AS "creditorId", r.amount, r.weighted_score AS "weightedScore", r.scores, r.conforming, r.is_recommended AS "isRecommended"
         FROM property.procurement_tender_response r WHERE r.tender_id=$1`, [id]);
    const ranked = [...rs].sort((a, b) => (b.conforming ? 1 : 0) - (a.conforming ? 1 : 0) || Number(b.weightedScore ?? -1) - Number(a.weightedScore ?? -1) || Number(a.amount) - Number(b.amount)).map((r, i) => ({ ...r, rank: i + 1 }));
    const need = t.band ? (t.band.tender ? null : Number(t.band.minQuotes)) : null;
    const conformingCount = rs.filter((r) => r.conforming).length;
    return {
      ...t, responses: ranked,
      policy: t.band ? { band: t.band.description, quotesRequired: need, quotesReceived: conformingCount, tenderRequired: !!t.band.tender && t.method === 'quote',
        meets: t.band.tender ? t.method !== 'quote' : conformingCount >= (need || 0) } : null,
    };
  }

  /** Turn the chosen quote into a draft purchase order with the RFQ's items at
   *  the quoted prices, mark the request awarded and record the order on it. */
  async toPurchaseOrder(council: string, user: string | null, id: string, dto: any) {
    const ev = await this.evaluation(council, id);
    if (ev.status === 'awarded') throw new BadRequestException('This request has already been awarded.');
    const resp = ev.responses.find((r: any) => r.id === dto.responseId);
    if (!resp) throw new BadRequestException('Choose the quote to accept.');
    if (!resp.creditorId) throw new BadRequestException('The accepted quote must be from a supplier on the creditor register.');
    if (ev.policy && !ev.policy.meets && !String(dto.overrideReason || '').trim()) throw new BadRequestException(`The purchasing policy asks for ${ev.policy.tenderRequired ? 'a public tender' : `${ev.policy.quotesRequired} conforming quotes`} at this value (${ev.policy.band}); ${ev.policy.quotesReceived} received. Give the reason to proceed.`);
    const [r] = await this.tenant.query<any>(council, `SELECT line_prices, amount FROM property.procurement_tender_response WHERE id=$1`, [resp.id]);
    const items: any[] = ev.lines || [];
    let lines: any[];
    if (items.length && Array.isArray(r.line_prices) && r.line_prices.length === items.length) lines = items.map((l: any, i: number) => ({ description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: r.line_prices[i], accountCode: l.accountCode, jobId: l.jobId || ev.jobId, taxable: l.taxable }));
    else lines = [{ description: ev.title, quantity: 1, unitPrice: Number(r.amount), accountCode: items[0]?.accountCode, jobId: ev.jobId, taxable: true }];
    return this.tenant.withUser(council, user, async (c) => {
      const po: any = await this.proc.createPoTx(c, user, { creditorId: resp.creditorId, lines, notes: `From ${ev.tenderNumber} ${ev.title}${dto.overrideReason ? `. Policy exception: ${dto.overrideReason}` : ''}`, tenderId: id,
        coiDeclared: dto.coiDeclared, coiHasConflict: dto.coiHasConflict, coiDetails: dto.coiDetails });
      await c.query(`UPDATE property.procurement_tender SET status='awarded', awarded_creditor_id=$2, awarded_value=$3, po_id=$4, compliant=$5, updated_at=now() WHERE id=$1`, [id, resp.creditorId, Number(r.amount), po.id, !ev.policy || ev.policy.meets]);
      await c.query(`UPDATE property.procurement_tender_response SET is_recommended=(id=$1) WHERE tender_id=$2`, [resp.id, id]);
      return { poId: po.id, poNumber: po.poNumber, total: po.total, compliant: !ev.policy || ev.policy.meets };
    });
  }

  /* ---- Contract KPIs --------------------------------------------------------------- */
  async kpis(council: string, contractId: string) {
    const kpis = await this.tenant.query<any>(council, `SELECT id, name, target, unit, higher_is_better AS "higherIsBetter", weight, is_active AS "isActive" FROM property.contract_kpi WHERE contract_id=$1 ORDER BY name`, [contractId]);
    const results = await this.tenant.query<any>(council, `SELECT r.kpi_id AS "kpiId", r.period, r.actual, r.met, r.note FROM property.contract_kpi_result r JOIN property.contract_kpi k ON k.id=r.kpi_id WHERE k.contract_id=$1 ORDER BY r.period`, [contractId]);
    const periods = [...new Set(results.map((r) => r.period))];
    const byPeriod = periods.map((p) => {
      const rs = results.filter((r) => r.period === p);
      const w = rs.reduce((t, r) => t + Number(kpis.find((k) => k.id === r.kpiId)?.weight || 0), 0);
      const metW = rs.filter((r) => r.met).reduce((t, r) => t + Number(kpis.find((k) => k.id === r.kpiId)?.weight || 0), 0);
      return { period: p, measured: rs.length, met: rs.filter((r) => r.met).length, score: w ? round2(metW / w * 100) : null };
    });
    return { kpis, results, byPeriod };
  }
  async saveKpi(council: string, user: string | null, contractId: string, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name || dto.target == null || dto.target === '') throw new BadRequestException('A KPI needs a name and a target.');
    return this.tenant.withUser(council, user, async (c) => {
      const k = (await c.query(`SELECT 1 FROM property.procurement_contract WHERE id=$1`, [contractId])).rows[0];
      if (!k) throw new NotFoundException('There is no such contract.');
      const vals = [name, Number(dto.target), dto.unit || null, dto.higherIsBetter !== false, Number(dto.weight || 1), dto.isActive !== false];
      const id = dto.id
        ? (await c.query(`UPDATE property.contract_kpi SET name=$3, target=$4, unit=$5, higher_is_better=$6, weight=$7, is_active=$8 WHERE id=$1 AND contract_id=$2 RETURNING id`, [dto.id, contractId, ...vals])).rows[0]?.id
        : (await c.query(`INSERT INTO property.contract_kpi (contract_id, name, target, unit, higher_is_better, weight, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [contractId, ...vals])).rows[0].id;
      return { id };
    });
  }
  async recordKpi(council: string, user: string | null, kpiId: string, dto: any) {
    const period = String(dto.period || '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$/.test(period)) throw new BadRequestException('The period is a month (2026-10) or a quarter (2026-Q2).');
    if (dto.actual == null || dto.actual === '' || !isFinite(Number(dto.actual))) throw new BadRequestException('Give the result.');
    return this.tenant.withUser(council, user, async (c) => {
      const k = (await c.query(`SELECT target, higher_is_better FROM property.contract_kpi WHERE id=$1`, [kpiId])).rows[0];
      if (!k) throw new NotFoundException('There is no such KPI.');
      const actual = Number(dto.actual);
      const met = k.higher_is_better ? actual >= Number(k.target) : actual <= Number(k.target);
      await c.query(`INSERT INTO property.contract_kpi_result (kpi_id, period, actual, met, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (kpi_id, period) DO UPDATE SET actual=EXCLUDED.actual, met=EXCLUDED.met, note=EXCLUDED.note, recorded_by=EXCLUDED.recorded_by, recorded_at=now()`, [kpiId, period, actual, met, dto.note || null, user]);
      return { kpiId, period, met };
    });
  }

  /* ---- Reports ---------------------------------------------------------------------- */
  async retrospective(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : fyStart(), to = D.test(q.to || '') ? q.to : today();
    const rows = await this.tenant.query<any>(council,
      `SELECT po.po_number AS "poNumber", po.order_date AS "orderDate", c.name AS supplier, i.bill_number AS "billNumber", i.supplier_ref AS "supplierRef", i.invoice_date AS "invoiceDate",
              (po.order_date - i.invoice_date) AS "daysBefore", i.total, u.display_name AS "raisedBy"
         FROM property.ap_invoice i
         JOIN property.purchase_order po ON po.id = i.purchase_order_id OR po.id IN (SELECT l.purchase_order_id FROM property.ap_invoice_line l WHERE l.invoice_id=i.id)
         JOIN property.ap_creditor c ON c.id=po.creditor_id LEFT JOIN platform.app_user u ON u.id=po.created_by
        WHERE i.status NOT IN ('cancelled','declined') AND i.invoice_date < po.order_date AND po.order_date BETWEEN $1::date AND $2::date
        GROUP BY po.id, c.name, i.id, u.display_name ORDER BY po.order_date`, [from, to]);
    return { from, to, rows, count: rows.length, value: round2(rows.reduce((t, r) => t + Number(r.total), 0)) };
  }

  async variance(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : fyStart(), to = D.test(q.to || '') ? q.to : today();
    const tol = Number(q.minPercent ?? 0);
    const rows = await this.tenant.query<any>(council,
      `WITH inv AS (SELECT COALESCE(l.purchase_order_id, i.purchase_order_id) AS po_id, sum(l.amount) AS invoiced
                      FROM property.ap_invoice i JOIN property.ap_invoice_line l ON l.invoice_id=i.id
                     WHERE i.status NOT IN ('cancelled','declined') GROUP BY 1)
       SELECT po.po_number AS "poNumber", c.name AS supplier, po.status, po.subtotal AS ordered,
              COALESCE((SELECT sum(quantity_received * unit_price) FROM property.purchase_order_line WHERE po_id=po.id),0) AS received,
              COALESCE(inv.invoiced,0) AS invoiced
         FROM property.purchase_order po JOIN property.ap_creditor c ON c.id=po.creditor_id LEFT JOIN inv ON inv.po_id=po.id
        WHERE po.order_date BETWEEN $1::date AND $2::date AND po.status NOT IN ('draft','cancelled') ORDER BY po.po_number`, [from, to]);
    const out = rows.map((r) => {
      const ordered = round2(r.ordered), invoiced = round2(r.invoiced), received = round2(r.received);
      const variance = round2(invoiced - ordered);
      return { ...r, ordered, received, invoiced, variance, variancePercent: ordered ? round2(variance / ordered * 100) : null, priceVariance: round2(invoiced - received) };
    }).filter((r) => Math.abs(r.variancePercent ?? 0) >= tol);
    return { from, to, rows: out };
  }

  async ordersWithInvoices(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : fyStart(), to = D.test(q.to || '') ? q.to : today();
    return { from, to, rows: await this.tenant.query(council,
      `SELECT po.po_number AS "poNumber", po.order_date AS "orderDate", po.status, po.total AS "orderTotal", c.creditor_number AS "creditorNumber", c.name AS supplier, c.abn,
              COALESCE((SELECT json_agg(json_build_object('billNumber', i.bill_number, 'supplierRef', i.supplier_ref, 'invoiceDate', i.invoice_date, 'total', i.total, 'status', i.status) ORDER BY i.invoice_date)
                          FROM property.ap_invoice i WHERE i.status NOT IN ('cancelled','declined') AND (i.purchase_order_id=po.id OR EXISTS (SELECT 1 FROM property.ap_invoice_line l WHERE l.invoice_id=i.id AND l.purchase_order_id=po.id))), '[]') AS invoices
         FROM property.purchase_order po JOIN property.ap_creditor c ON c.id=po.creditor_id
        WHERE po.order_date BETWEEN $1::date AND $2::date ORDER BY po.po_number`, [from, to]) };
  }

  async openOrders(council: string, q: any) {
    const kind = ['capital', 'operating'].includes(q.kind) ? q.kind : null;
    const rows = await this.tenant.query<any>(council,
      `SELECT po.po_number AS "poNumber", po.order_date AS "orderDate", c.name AS supplier, po.status, l.description, a.code AS account, a.account_type AS "accountType",
              CASE WHEN a.account_type='asset' OR ja.account_type='asset' THEN 'capital' ELSE 'operating' END AS kind,
              (l.quantity - l.quantity_invoiced) * l.unit_price AS outstanding
         FROM property.purchase_order po JOIN property.purchase_order_line l ON l.po_id=po.id JOIN property.ap_creditor c ON c.id=po.creditor_id
         LEFT JOIN property.gl_account a ON a.id=l.account_id LEFT JOIN property.job j ON j.id=l.job_id LEFT JOIN property.gl_account ja ON ja.id=j.account_id
        WHERE po.status IN ('approved','sent','part_received','received','part_invoiced') AND l.quantity - l.quantity_invoiced > 0.0001
        ORDER BY po.po_number, l.line_no`);
    const out = rows.filter((r) => !kind || r.kind === kind).map((r) => ({ ...r, outstanding: round2(r.outstanding) }));
    return { kind: kind || 'all', rows: out, total: round2(out.reduce((t, r) => t + r.outstanding, 0)), capital: round2(rows.filter((r) => r.kind === 'capital').reduce((t, r) => t + Number(r.outstanding), 0)), operating: round2(rows.filter((r) => r.kind === 'operating').reduce((t, r) => t + Number(r.outstanding), 0)) };
  }

  /** Goods received not invoiced, by order line, against the open commitments
   *  the ledger holds for the same orders. Receipting does not post an accrual,
   *  so the reconciliation shows the received value still inside the open
   *  commitment and anything received beyond what was committed. */
  async grni(council: string, q: any) {
    const asAt = D.test(q.asAt || '') ? q.asAt : today();
    const rows = await this.tenant.query<any>(council,
      `SELECT po.po_number AS "poNumber", c.name AS supplier, l.description, a.code AS account,
              l.quantity_received AS received, l.quantity_invoiced AS invoiced, l.unit_price AS "unitPrice",
              (l.quantity_received - l.quantity_invoiced) * l.unit_price AS grni,
              COALESCE(cm.amount, 0) AS "openCommitment",
              (SELECT max(g.received_date) FROM property.goods_receipt g JOIN property.goods_receipt_line gl ON gl.grn_id=g.id WHERE gl.po_line_id=l.id) AS "lastReceived"
         FROM property.purchase_order_line l JOIN property.purchase_order po ON po.id=l.po_id JOIN property.ap_creditor c ON c.id=po.creditor_id
         LEFT JOIN property.gl_account a ON a.id=l.account_id LEFT JOIN property.gl_commitment cm ON cm.id=l.commitment_id AND cm.status='open'
        WHERE l.quantity_received - l.quantity_invoiced > 0.0001 AND po.status NOT IN ('cancelled')
        ORDER BY po.po_number, l.line_no`);
    const out = rows.map((r) => ({ ...r, grni: round2(r.grni), openCommitment: round2(r.openCommitment), uncommitted: round2(Math.max(0, Number(r.grni) - Number(r.openCommitment))) }));
    const [gl] = await this.tenant.query<any>(council, `SELECT COALESCE(sum(amount),0) AS v FROM property.gl_commitment WHERE status='open'`);
    return { asAt, rows: out, totalGrni: round2(out.reduce((t, r) => t + r.grni, 0)), commitmentsOnLines: round2(out.reduce((t, r) => t + r.openCommitment, 0)), uncommitted: round2(out.reduce((t, r) => t + r.uncommitted, 0)), allOpenCommitments: round2(gl?.v) };
  }

  async byProject(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : fyStart(), to = D.test(q.to || '') ? q.to : today();
    const jobs = await this.tenant.query<any>(council,
      `SELECT j.job_number AS "jobNumber", j.name AS job,
              COALESCE((SELECT sum(l.line_total) FROM property.purchase_order_line l JOIN property.purchase_order po ON po.id=l.po_id WHERE l.job_id=j.id AND po.status NOT IN ('draft','cancelled') AND po.order_date BETWEEN $1::date AND $2::date),0) AS ordered,
              COALESCE((SELECT sum(l.amount) FROM property.ap_invoice_line l JOIN property.ap_invoice i ON i.id=l.invoice_id WHERE l.job_id=j.id AND i.status NOT IN ('cancelled','declined') AND i.invoice_date BETWEEN $1::date AND $2::date),0) AS invoiced,
              COALESCE((SELECT sum(l.amount * (1 - i.balance / NULLIF(i.total,0))) FROM property.ap_invoice_line l JOIN property.ap_invoice i ON i.id=l.invoice_id WHERE l.job_id=j.id AND i.status NOT IN ('cancelled','declined') AND i.invoice_date BETWEEN $1::date AND $2::date),0) AS paid
         FROM property.job j ORDER BY j.job_number`, [from, to]);
    const rfts = await this.tenant.query<any>(council,
      `SELECT t.tender_number AS "tenderNumber", t.title, t.method, t.status,
              COALESCE((SELECT sum(po.total) FROM property.purchase_order po WHERE (po.tender_id=t.id OR po.contract_id=t.contract_id) AND po.status NOT IN ('draft','cancelled') AND po.order_date BETWEEN $1::date AND $2::date),0) AS ordered,
              COALESCE((SELECT sum(i.total) FROM property.ap_invoice i WHERE i.status NOT IN ('cancelled','declined') AND i.invoice_date BETWEEN $1::date AND $2::date AND (i.contract_id=t.contract_id OR i.purchase_order_id IN (SELECT id FROM property.purchase_order WHERE tender_id=t.id))),0) AS invoiced,
              COALESCE((SELECT sum(i.total - i.balance) FROM property.ap_invoice i WHERE i.status NOT IN ('cancelled','declined') AND i.invoice_date BETWEEN $1::date AND $2::date AND (i.contract_id=t.contract_id OR i.purchase_order_id IN (SELECT id FROM property.purchase_order WHERE tender_id=t.id))),0) AS paid
         FROM property.procurement_tender t ORDER BY t.tender_number`, [from, to]);
    const nz = (r: any) => Number(r.ordered) || Number(r.invoiced) || Number(r.paid);
    const fix = (r: any) => ({ ...r, ordered: round2(r.ordered), invoiced: round2(r.invoiced), paid: round2(r.paid) });
    return { from, to, jobs: jobs.filter(nz).map(fix), rfts: rfts.filter(nz).map(fix) };
  }

  coiRegister(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : fyStart(), to = D.test(q.to || '') ? q.to : today();
    return this.tenant.query(council,
      `SELECT po.po_number AS "poNumber", po.order_date AS "orderDate", c.name AS supplier, po.total, po.coi_declared AS declared, po.coi_has_conflict AS "hasConflict", po.coi_details AS details,
              u.display_name AS "declaredBy", po.coi_declared_at AS "declaredAt"
         FROM property.purchase_order po JOIN property.ap_creditor c ON c.id=po.creditor_id LEFT JOIN platform.app_user u ON u.id=po.coi_declared_by
        WHERE po.order_date BETWEEN $1::date AND $2::date ORDER BY po.coi_has_conflict DESC NULLS LAST, po.order_date`, [from, to]);
  }

  /* ---- Expense claims to AP (WP05.22) --------------------------------------------- */
  claimsToPay(council: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.reference, e.first_name || ' ' || e.last_name AS employee, (s.data->>'amount')::numeric AS amount, s.data->>'detail' AS detail, s.updated_at AS "approvedAt",
              i.bill_number AS "billNumber"
         FROM property.hr_form_submission s JOIN property.hr_form_type t ON t.id=s.form_type_id AND t.code='reimbursement'
         LEFT JOIN property.employee e ON e.id=s.employee_id LEFT JOIN property.ap_invoice i ON i.hr_submission_id=s.id
        WHERE s.status='approved' ORDER BY (i.id IS NULL) DESC, s.updated_at DESC LIMIT 200`);
  }
  async reimburseClaim(council: string, user: string | null, submissionId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`SELECT s.*, t.code FROM property.hr_form_submission s LEFT JOIN property.hr_form_type t ON t.id=s.form_type_id WHERE s.id=$1 FOR UPDATE OF s`, [submissionId])).rows[0];
      if (!s) throw new NotFoundException('There is no such claim.');
      if (s.code !== 'reimbursement') throw new BadRequestException('Only an expense reimbursement claim is paid through accounts payable.');
      if (s.status !== 'approved') throw new BadRequestException('The claim has to be approved before it is paid.');
      const already = (await c.query(`SELECT bill_number FROM property.ap_invoice WHERE hr_submission_id=$1`, [submissionId])).rows[0];
      if (already) throw new BadRequestException(`This claim has already been passed to accounts payable as bill ${already.bill_number}.`);
      const amount = round2(s.data?.amount);
      if (!(amount > 0)) throw new BadRequestException('The claim has no amount.');
      const e = (await c.query(`SELECT id, first_name, last_name, email, bank_bsb, bank_account_number, bank_account_name FROM property.employee WHERE id=$1`, [s.employee_id])).rows[0];
      if (!e) throw new BadRequestException('The claim is not linked to an employee.');
      let cred = (await c.query(`SELECT id FROM property.ap_creditor WHERE employee_id=$1 AND creditor_type='staff' AND status='active' LIMIT 1`, [e.id])).rows[0];
      if (!cred) {
        const num = (await c.query(`SELECT meta.next_sequence_value('AP_CREDITOR_NUMBER') AS n`)).rows[0].n;
        cred = (await c.query(`INSERT INTO property.ap_creditor (creditor_number, name, email, terms_days, payment_method, bank_bsb, bank_account, bank_account_name, creditor_type, employee_id, tpar_reportable)
                               VALUES ($1,$2,$3,7,'eft',$4,$5,$6,'staff',$7,false) RETURNING id`,
          [num, `${e.first_name} ${e.last_name}`, e.email || null, e.bank_bsb || null, e.bank_account_number || null, e.bank_account_name || `${e.first_name} ${e.last_name}`, e.id])).rows[0];
      }
      const bill: any = await this.ap.createInvoiceTx(c, user, { creditorId: cred.id, supplierRef: s.reference, invoiceDate: today(), description: `Expense claim ${s.reference}: ${String(s.data?.detail || '').slice(0, 120)}`,
        lines: [{ description: String(s.data?.detail || 'Reimbursement').slice(0, 200), amount, taxable: dto.taxable === true, expenseAccountCode: dto.accountCode || undefined }] });
      await c.query(`UPDATE property.ap_invoice SET hr_submission_id=$2 WHERE id=$1`, [bill.id, submissionId]);
      return { billNumber: bill.billNumber, total: bill.total, creditorId: cred.id };
    });
  }
}
