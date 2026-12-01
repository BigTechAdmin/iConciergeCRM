import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { RatesService } from '../rates/rates.service';
import { ArService } from '../ar/ar.service';
import { FinanceService } from '../finance/finance.service';
import { secrets, SECRET } from '../identity/secret-store';
import { parseSettlement, SettlementItem } from './settlement-parsers';

type Channel = 'bpay' | 'auspost' | 'payble' | 'bpoint' | 'centrelink';

/**
 * PAYMENT SETTLEMENTS (WP17.03, WP17.04, WP17.13; migration 0333).
 *
 * BPAY and Australia Post Billpay arrive as files from the bank. Payble
 * arrives as a signed webhook, one payment at a time, with no file step at
 * all. All three end the same way: each payment is one row in
 * payment_settlement_item, keyed by the channel's own receipt reference, and
 * posted to the rates assessment its customer reference names.
 *
 *   - A file is previewed before it is loaded, showing what was read from
 *     each line and which assessment each payment will reach.
 *   - The same file cannot be loaded twice, and the same receipt cannot be
 *     posted twice, from a second file or a second webhook delivery.
 *   - A payment whose reference matches no assessment is kept as unmatched,
 *     for an officer to apply, never dropped.
 *   - A reversal is posted as the opposite of the payment.
 *
 * A customer reference matches an assessment number with the punctuation
 * taken off, and failing that with its last digit taken off, because a BPAY
 * CRN is usually the assessment number with a check digit added.
 */
@Injectable()
export class SettlementsService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService, private readonly ar: ArService, private readonly finance: FinanceService) {}

  private norm(v: string) { return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  private async match(c: PoolClient | null, council: string, ref: string): Promise<{ id: string; number: string } | null> {
    const key = this.norm(ref);
    if (!key) return null;
    const q = `SELECT id::text, assessment_number AS number FROM property.rate_assessment
                WHERE upper(regexp_replace(assessment_number, '[^A-Za-z0-9]', '', 'g')) = $1 ORDER BY is_active DESC LIMIT 1`;
    const run = async (k: string) => c ? (await c.query(q, [k])).rows[0] : (await this.tenant.query<any>(council, q, [k]))[0];
    return (await run(key)) || (key.length > 2 ? await run(key.slice(0, -1)) : null) || null;
  }

  private async seen(council: string, channel: Channel, refs: string[]): Promise<Set<string>> {
    if (!refs.length) return new Set();
    const rows = await this.tenant.query<any>(council,
      `SELECT receipt_ref FROM property.payment_settlement_item WHERE channel=$1 AND receipt_ref = ANY($2::text[])`, [channel, refs]);
    return new Set(rows.map((r: any) => r.receipt_ref));
  }

  private checkChannel(ch: string): asserts ch is 'bpay' | 'auspost' | 'bpoint' | 'centrelink' {
    if (!['bpay', 'auspost', 'bpoint', 'centrelink'].includes(ch)) throw new BadRequestException('The channel is bpay, auspost, bpoint or centrelink.');
  }

  /** A reference that is no assessment may be a debtor's invoice or the debtor
   *  number (M08 WP07.04): the payment is then receipted to that debtor. */
  private async matchDebtor(c: PoolClient | null, council: string, ref: string): Promise<{ debtorId: string; invoiceId: string | null; label: string } | null> {
    const key = this.norm(ref);
    if (!key) return null;
    const qi = `SELECT i.id::text AS invoice_id, i.debtor_id::text AS debtor_id, i.invoice_number AS label FROM property.ar_invoice i WHERE upper(regexp_replace(i.invoice_number, '[^A-Za-z0-9]', '', 'g')) = $1 AND i.status <> 'cancelled' LIMIT 1`;
    const qd = `SELECT NULL::text AS invoice_id, d.id::text AS debtor_id, d.debtor_number AS label FROM property.ar_debtor d WHERE upper(regexp_replace(d.debtor_number, '[^A-Za-z0-9]', '', 'g')) = $1 LIMIT 1`;
    const run = async (q: string) => c ? (await c.query(q, [key])).rows[0] : (await this.tenant.query<any>(council, q, [key]))[0];
    const r = (await run(qi)) || (await run(qd));
    return r ? { debtorId: r.debtor_id, invoiceId: r.invoice_id, label: r.label } : null;
  }

  async preview(council: string, channel: string, body: any) {
    this.checkChannel(channel);
    const content = String(body?.content || '');
    if (!content.trim()) throw new BadRequestException('Paste or upload the settlement file.');
    const p = parseSettlement(channel, content);
    const hash = createHash('sha256').update(content).digest('hex');
    const loaded = (await this.tenant.query<any>(council,
      `SELECT imported_at FROM property.payment_settlement_file WHERE channel=$1 AND file_hash=$2`, [channel, hash]))[0];
    const dup = await this.seen(council, channel, p.items.map((i) => i.receiptRef));
    const rows: any[] = [];
    for (const it of p.items) {
      const a = dup.has(it.receiptRef) ? null : await this.match(null, council, it.customerRef);
      const d = !a && !dup.has(it.receiptRef) && it.kind === 'payment' ? await this.matchDebtor(null, council, it.customerRef) : null;
      rows.push({ ...it, assessmentNumber: a?.number || null, debtor: d?.label || null, outcome: dup.has(it.receiptRef) ? 'already posted' : a ? (it.kind === 'reversal' ? 'reverse' : 'post') : d ? 'post to debtor' : 'unmatched' });
    }
    const total = Math.round(p.items.reduce((t, i) => t + (i.kind === 'reversal' ? -i.amount : i.amount), 0) * 100) / 100;
    return {
      format: p.format, alreadyLoaded: loaded ? loaded.imported_at : null, items: rows, errors: p.errors, total,
      trailer: p.trailer || null,
      trailerAgrees: p.trailer?.count == null ? null : p.trailer.count === p.items.length,
    };
  }

  async load(council: string, user: string | null, channel: string, body: any) {
    this.checkChannel(channel);
    const content = String(body?.content || '');
    if (!content.trim()) throw new BadRequestException('Paste or upload the settlement file.');
    const p = parseSettlement(channel, content);
    if (!p.items.length) throw new BadRequestException(p.errors.length ? `Nothing could be read from the file: ${p.errors[0].message}` : 'The file has no payments in it.');
    const hash = createHash('sha256').update(content).digest('hex');
    return this.tenant.withUser(council, user, async (c) => {
      const loaded = (await c.query(`SELECT imported_at FROM property.payment_settlement_file WHERE channel=$1 AND file_hash=$2`, [channel, hash])).rows[0];
      if (loaded) throw new BadRequestException(`This exact file was loaded on ${new Date(loaded.imported_at).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}. Nothing has been posted again.`);
      const total = Math.round(p.items.reduce((t, i) => t + (i.kind === 'reversal' ? -i.amount : i.amount), 0) * 100) / 100;
      const fileId = (await c.query(
        `INSERT INTO property.payment_settlement_file (channel, file_name, file_hash, records, total, imported_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [channel, body?.fileName || null, hash, p.items.length, total, user])).rows[0].id;
      let applied = 0, unmatched = 0, duplicates = 0, failed = 0;
      const failures: Array<{ receiptRef: string; message: string }> = [];
      for (const it of p.items) {
        /* Each line in its own savepoint (WP07.04): one that cannot be posted is
           marked failed with the reason, and the rest of the file still posts. */
        await c.query('SAVEPOINT settle_line');
        try {
          const r = await this.postOne(c, council, user, channel, it, fileId);
          await c.query('RELEASE SAVEPOINT settle_line');
          if (r === 'applied') applied++; else if (r === 'unmatched') unmatched++; else duplicates++;
        } catch (e: any) {
          await c.query('ROLLBACK TO SAVEPOINT settle_line');
          const msg = String(e?.message || e).slice(0, 500);
          await c.query(`INSERT INTO property.payment_settlement_item (file_id, channel, receipt_ref, customer_ref, amount, paid_on, kind, status, message) VALUES ($1,$2,$3,$4,$5,$6,$7,'failed',$8) ON CONFLICT (channel, receipt_ref) DO NOTHING`,
            [fileId, channel, it.receiptRef, it.customerRef, it.amount, it.paidOn, it.kind, msg]);
          failed++; failures.push({ receiptRef: it.receiptRef, message: msg });
        }
      }
      await c.query(`UPDATE property.payment_settlement_file SET applied=$2, unmatched=$3, duplicates=$4 WHERE id=$1`, [fileId, applied, unmatched, duplicates]);
      return { fileId, format: p.format, records: p.items.length, applied, unmatched, duplicates, failed, failures, errors: p.errors, total };
    });
  }

  /** One payment, idempotent on the channel's receipt reference. */
  private async postOne(c: PoolClient, council: string, user: string | null, channel: Channel, it: Omit<SettlementItem, 'line'>, fileId: string | null): Promise<'applied' | 'unmatched' | 'duplicate'> {
    const ins = (await c.query(
      `INSERT INTO property.payment_settlement_item (file_id, channel, receipt_ref, customer_ref, amount, paid_on, kind, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'unmatched') ON CONFLICT (channel, receipt_ref) DO NOTHING RETURNING id`,
      [fileId, channel, it.receiptRef, it.customerRef, it.amount, it.paidOn, it.kind])).rows[0];
    if (!ins) return 'duplicate';
    const a = await this.match(c, council, it.customerRef);
    if (!a) {
      const d = it.kind === 'payment' ? await this.matchDebtor(c, council, it.customerRef) : null;
      if (!d) return 'unmatched';
      const jr = await this.finance.postSubledgerJournal(c, user, { date: it.paidOn, narration: `${channel.toUpperCase()} payment ${it.receiptRef}`, source: 'ar', lines: [
        { accountCode: '1100', debit: it.amount, credit: 0, narration: `${channel} ${it.receiptRef}` },
        { accountCode: '1210', debit: 0, credit: it.amount, narration: `${channel} ${it.receiptRef}` },
      ] });
      const rc = await this.ar.recordReceiptInTxn(c, user, { debtorId: d.debtorId, amount: it.amount, glJournalId: jr.id, reference: it.receiptRef, method: channel, invoiceId: d.invoiceId || undefined, date: it.paidOn });
      await c.query(`UPDATE property.payment_settlement_item SET status='applied', debtor_id=$2, ar_transaction_id=$3 WHERE id=$1`, [ins.id, d.debtorId, rc.id]);
      return 'applied';
    }
    const t = await this.rates.postSettlement(c, user, { assessmentId: a.id, amount: it.amount, method: channel, reference: it.receiptRef, date: it.paidOn, reversal: it.kind === 'reversal' });
    await c.query(`UPDATE property.payment_settlement_item SET status='applied', assessment_id=$2, transaction_id=$3 WHERE id=$1`, [ins.id, a.id, t]);
    return 'applied';
  }

  files(council: string) {
    return this.tenant.query(council,
      `SELECT f.id, f.channel, f.file_name AS "fileName", f.records, f.total::float AS total, f.applied, f.unmatched, f.duplicates,
              f.imported_at AS "importedAt", u.display_name AS "importedBy"
         FROM property.payment_settlement_file f LEFT JOIN platform.app_user u ON u.id = f.imported_by
        ORDER BY f.imported_at DESC LIMIT 200`);
  }

  unmatched(council: string) {
    return this.tenant.query(council,
      `SELECT i.id, i.channel, i.receipt_ref AS "receiptRef", i.customer_ref AS "customerRef", i.amount::float AS amount,
              i.paid_on AS "paidOn", i.kind, i.received_at AS "receivedAt", f.file_name AS "fileName"
         FROM property.payment_settlement_item i LEFT JOIN property.payment_settlement_file f ON f.id = i.file_id
        WHERE i.status = 'unmatched' ORDER BY i.received_at LIMIT 1000`);
  }

  /** An officer applies an unmatched payment to the assessment it was for. */
  async apply(council: string, user: string | null, id: string, body: any) {
    const number = String(body?.assessmentNumber || '').trim();
    if (!number) throw new BadRequestException('Say which assessment this payment was for.');
    return this.tenant.withUser(council, user, async (c) => {
      const it = (await c.query(`SELECT * FROM property.payment_settlement_item WHERE id::text=$1 FOR UPDATE`, [id])).rows[0];
      if (!it) throw new NotFoundException('Payment not found');
      if (it.status !== 'unmatched') throw new BadRequestException('That payment has already been applied.');
      const a = (await c.query(`SELECT id::text FROM property.rate_assessment WHERE upper(regexp_replace(assessment_number, '[^A-Za-z0-9]', '', 'g')) = $1`, [this.norm(number)])).rows[0];
      if (!a) throw new BadRequestException(`There is no assessment ${number}.`);
      const t = await this.rates.postSettlement(c, user, { assessmentId: a.id, amount: Number(it.amount), method: it.channel, reference: it.receipt_ref, date: it.paid_on instanceof Date ? it.paid_on.toISOString().slice(0, 10) : String(it.paid_on).slice(0, 10), reversal: it.kind === 'reversal' });
      await c.query(`UPDATE property.payment_settlement_item SET status='resolved', assessment_id=$2, transaction_id=$3, resolved_at=now(), resolved_by=$4 WHERE id=$1`, [it.id, a.id, t, user]);
      return { ok: true };
    });
  }

  // ---- Payble ----------------------------------------------------------------

  async paybleConfig(council: string) {
    const r = (await this.tenant.query<any>(council, `SELECT enabled, webhook_secret IS NOT NULL AND webhook_secret <> '' AS "hasSecret", updated_at AS "updatedAt",
                                                             field_map AS "fieldMap", amount_unit AS "amountUnit", signature_header AS "signatureHeader", signature_scheme AS "signatureScheme"
                                                        FROM property.payble_config WHERE id=1`))[0];
    return r || { enabled: false, hasSecret: false };
  }

  async savePaybleConfig(council: string, user: string | null, body: any) {
    await this.tenant.withUser(council, user, async (c) => {
      if (body?.webhookSecret !== undefined) {
        const v = String(body.webhookSecret || '');
        if (v && v.length < 16) throw new BadRequestException('The webhook secret is at least 16 characters, as Payble provides it.');
        const sealed = v ? await secrets.seal(this.tenant, council, SECRET.paybleWebhookSecret(council), v) : null;
        await c.query(`UPDATE property.payble_config SET webhook_secret=$1, updated_at=now(), updated_by=$2 WHERE id=1`, [sealed, user]);
      }
      if (body?.enabled !== undefined) await c.query(`UPDATE property.payble_config SET enabled=$1, updated_at=now(), updated_by=$2 WHERE id=1`, [body.enabled === true, user]);
      if (body?.fieldMap !== undefined) {
        const keys = ['id', 'reference', 'amount', 'paidAt', 'type'];
        const fm = body.fieldMap || {};
        for (const k of keys.slice(0, 4)) if (!/^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/.test(String(fm[k] || ''))) throw new BadRequestException(`Give the name of Payble's field for ${k}, for example payment.id.`);
        if (fm.type && !/^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/.test(String(fm.type))) throw new BadRequestException('The field for the payment type is a name such as type or event.');
        await c.query(`UPDATE property.payble_config SET field_map=$1, updated_at=now(), updated_by=$2 WHERE id=1`, [JSON.stringify(Object.fromEntries(keys.map((k) => [k, fm[k] || (k === 'type' ? 'type' : '')]))), user]);
      }
      if (body?.amountUnit !== undefined) { if (!['dollars', 'cents'].includes(body.amountUnit)) throw new BadRequestException('Payble sends amounts in dollars or in cents.'); await c.query(`UPDATE property.payble_config SET amount_unit=$1 WHERE id=1`, [body.amountUnit]); }
      if (body?.signatureHeader !== undefined) { const h = String(body.signatureHeader || '').toLowerCase().trim(); if (!/^x-[a-z0-9-]{3,60}$/.test(h)) throw new BadRequestException('The signature header is a name such as X-Payble-Signature.'); await c.query(`UPDATE property.payble_config SET signature_header=$1 WHERE id=1`, [h]); }
      if (body?.signatureScheme !== undefined) { if (!['timestamped', 'hex_body', 'base64_body'].includes(body.signatureScheme)) throw new BadRequestException('The signature is timestamped (t=…,v1=…), or an HMAC of the body in hex or base64.'); await c.query(`UPDATE property.payble_config SET signature_scheme=$1 WHERE id=1`, [body.signatureScheme]); }
    });
    return this.paybleConfig(council);
  }

  /**
   * THE PAYBLE WEBHOOK. Payble posts each payment as it is made. The body is
   * signed with the council's webhook secret: the header X-Payble-Signature
   * carries "t=<unix seconds>,v1=<hex HMAC-SHA256 of '<t>.<raw body>'>". A
   * missing or wrong signature, or one more than five minutes old, is refused
   * before anything is read. The payment is then posted exactly as a file
   * line would be, keyed by Payble's payment id, so a delivery Payble repeats
   * is recognised and not posted twice.
   *
   * Expected body: { id, reference, amount, paidAt, type? } where reference
   * is the assessment number (or CRN), amount is in dollars, and type is
   * "payment" or "refund". The field names are confirmed against the
   * council's Payble account before go-live.
   */
  async paybleWebhook(council: string, raw: Buffer | undefined, body: any, headers: Record<string, any> = {}) {
    const cfg = (await this.tenant.query<any>(council, `SELECT enabled, webhook_secret, field_map, amount_unit, signature_header, signature_scheme FROM property.payble_config WHERE id=1`))[0];
    if (!cfg?.enabled || !cfg.webhook_secret) throw new ForbiddenException('Payble is not switched on for this council.');
    const secret = await secrets.read(this.tenant, council, SECRET.paybleWebhookSecret(council), cfg.webhook_secret);
    const signature = String(headers[String(cfg.signature_header || 'x-payble-signature').toLowerCase()] || '');
    const payload = raw && raw.length ? raw.toString('utf8') : JSON.stringify(body || {});
    let got: Buffer; let want: Buffer;
    if ((cfg.signature_scheme || 'timestamped') === 'timestamped') {
      const parts = Object.fromEntries(signature.split(',').map((kv) => kv.trim().split('=')).filter((x) => x.length === 2));
      const t = Number(parts.t); const v1 = String(parts.v1 || '');
      if (!t || !/^[0-9a-f]{64}$/i.test(v1)) throw new UnauthorizedException('Missing or malformed signature header.');
      if (Math.abs(Date.now() / 1000 - t) > 300) throw new UnauthorizedException('The signature is more than five minutes old.');
      want = createHmac('sha256', String(secret)).update(`${t}.${payload}`).digest(); got = Buffer.from(v1, 'hex');
    } else {
      if (!signature) throw new UnauthorizedException('Missing signature header.');
      want = createHmac('sha256', String(secret)).update(payload).digest();
      got = cfg.signature_scheme === 'hex_body' ? Buffer.from(signature.replace(/^sha256=/i, ''), 'hex') : Buffer.from(signature.replace(/^sha256=/i, ''), 'base64');
    }
    if (got.length !== want.length || !timingSafeEqual(got, want)) throw new UnauthorizedException('The signature does not match.');
    const fm = cfg.field_map || {};
    const pick = (path: string) => String(path || '').split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), body);
    const id = String(pick(fm.id || 'id') ?? '').trim(); const ref = String(pick(fm.reference || 'reference') ?? '').trim();
    const rawAmount = Number(pick(fm.amount || 'amount'));
    const amount = cfg.amount_unit === 'cents' ? Math.round(rawAmount) / 100 : rawAmount;
    const paidOn = String(pick(fm.paidAt || 'paidAt') ?? '').slice(0, 10);
    if (!id || !ref || !(amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) throw new BadRequestException(`A payment needs ${fm.id || 'id'}, ${fm.reference || 'reference'}, a positive ${fm.amount || 'amount'} and ${fm.paidAt || 'paidAt'}.`);
    const kind = /refund|revers/i.test(String(pick(fm.type || 'type') ?? '')) ? 'reversal' : 'payment';
    const outcome = await this.tenant.withUser(council, null, (c) => this.postOne(c, council, null, 'payble', { receiptRef: id, customerRef: ref, amount, paidOn, kind }, null));
    return { received: true, outcome };
  }

  /**
   * THE BALANCE PAYBLE SHOWS (WP17.03). For an integration client holding
   * integration.balances: the balance and next instalment of one assessment,
   * by assessment number or CRN. Nothing about the ratepayer.
   */
  async balance(council: string, ref: string) {
    const a = await this.match(null, council, ref);
    if (!a) throw new NotFoundException('No assessment has that reference.');
    return (await this.tenant.query<any>(council,
      `SELECT ra.assessment_number AS "assessmentNumber", ra.balance::float AS balance,
              (SELECT json_build_object('dueDate', i.due_date, 'amount', i.amount::float) FROM property.assessment_instalment i
                WHERE i.assessment_id = ra.id AND i.due_date >= current_date ORDER BY i.due_date LIMIT 1) AS "nextInstalment"
         FROM property.rate_assessment ra WHERE ra.id=$1`, [a.id]))[0];
  }
}
