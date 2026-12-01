import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { TenantService } from '../database/tenant.service';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { secrets, SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';

/* =============================================================================
 * EFTPOS THROUGH LINKLY CLOUD (BR-23; migration 0436)
 *
 * Pairing: the council's Linkly Cloud login and the code on the PIN pad are
 * sent once to Linkly's pairing endpoint; the secret that comes back is sealed
 * against the terminal row. The login password is used for that one call and
 * never stored.
 *
 * A payment: a session id (a fresh UUID, Linkly's key for the transaction) is
 * stored first, then the purchase is posted synchronously and the cashier's
 * screen polls this server for the outcome. If the post is lost (a timeout, a
 * dropped connection, a 5xx), the transaction is recovered by asking Linkly
 * for that session id every two seconds for up to three minutes, as Linkly's
 * guide says: a 200 is the answer, a 404 means it never reached the terminal
 * (nothing was charged), and anything else after three minutes is recorded as
 * UNKNOWN for the cashier to check on the PIN pad's own record, never guessed.
 *
 * Linkly's postback (async) mode needs a public HTTPS address on the council's
 * server, so it is deliberately not used: nothing here is exposed to the
 * internet.
 * ========================================================================== */
const DEFAULTS = {
  sandbox: { auth: 'https://auth.sandbox.cloud.pceftpos.com/v1', rest: 'https://rest.pos.sandbox.cloud.pceftpos.com/v1/sessions' },
  production: { auth: 'https://auth.cloud.pceftpos.com/v1', rest: 'https://rest.pos.cloud.pceftpos.com/v1/sessions' },
};
/** LGERP's POS vendor id: constant for the product, as Linkly asks. */
export const LGERP_POS_VENDOR_ID = '4f1c2b7e-9a3d-4e6b-8c21-5d7a0e9b3f64';
const POS_NAME = 'LGERP';
const TERMINAL_SECRET = (council: string, id: string): SecretRef => ({ council, table: 'property.eftpos_terminal', column: 'secret', rowKey: id });
if (!SECRET_SLOTS.some((s) => s.key === 'eftpos.terminalSecret')) {
  SECRET_SLOTS.push({
    key: 'eftpos.terminalSecret', label: 'Linkly PIN pad pairing secret', table: 'property.eftpos_terminal', column: 'secret',
    async select(c) { const r = await c.query(`SELECT id::text AS "rowKey", secret AS value FROM property.eftpos_terminal WHERE secret IS NOT NULL AND secret <> ''`); return r.rows; },
    async update(c, rowKey, value) { await c.query(`UPDATE property.eftpos_terminal SET secret=$2 WHERE id=$1::uuid`, [rowKey, value]); },
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const maskPan = (p: any) => { const s = String(p || ''); if (!s) return null; const d = s.replace(/[^0-9]/g, ''); return d.length > 4 ? `....${d.slice(-4)}` : s.replace(/\d(?=\d{4})/g, '.'); };

@Injectable()
export class LinklyService {
  private readonly log = new Logger('Linkly');
  private tokens = new Map<string, { token: string; expiresAt: number }>();
  /** Shortens the recovery window in the test suite; never set in production. */
  private recoverMs = Number(process.env.LINKLY_RECOVERY_MS || 180_000);

  constructor(private readonly tenant: TenantService) {}

  private async cfg(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.eftpos_settings WHERE id=1`);
    const d = DEFAULTS[(s?.environment as 'sandbox' | 'production') || 'sandbox'];
    return { enabled: !!s?.enabled, environment: s?.environment || 'sandbox', auth: s?.auth_base || d.auth, rest: s?.rest_base || d.rest, posId: s?.pos_id };
  }

  async settings(council: string) {
    const c = await this.cfg(council);
    const terminals = await this.tenant.query<any>(council,
      `SELECT t.id, t.name, t.location_id AS "locationId", l.name AS location, t.paired_at AS "pairedAt", t.is_active AS "isActive", (t.secret IS NOT NULL) AS paired
         FROM property.eftpos_terminal t LEFT JOIN property.cashier_location l ON l.id=t.location_id ORDER BY t.name`);
    return { enabled: c.enabled, environment: c.environment, authBase: c.auth, restBase: c.rest, terminals };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const sets: string[] = []; const vals: any[] = [];
    const put = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    if (dto.environment !== undefined) { if (!['sandbox', 'production'].includes(dto.environment)) throw new BadRequestException('The environment is Linkly\'s sandbox or production.'); put('environment', dto.environment); }
    for (const [k, col] of [['authBase', 'auth_base'], ['restBase', 'rest_base']] as const) {
      if (dto[k] === undefined) continue;
      const v = String(dto[k] || '').trim();
      if (v) await assertConfiguredUrl(v, 'Linkly', { requireHttps: true, when: 'saving' });
      put(col, v || null);
    }
    if (dto.enabled !== undefined) put('enabled', !!dto.enabled);
    if (sets.length) { put('updated_by', user); await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.eftpos_settings SET ${sets.join(', ')}, updated_at=now() WHERE id=1`, vals)); }
    return this.settings(council);
  }

  /** Pair a PIN pad: the login and the code on the PIN pad, once. */
  async pair(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('Give the PIN pad a name, such as "Front counter 1".');
    if (!dto.username || !dto.password || !dto.pairCode) throw new BadRequestException('Give the Linkly Cloud username and password and the pairing code the PIN pad shows.');
    const c = await this.cfg(council);
    const url = await assertConfiguredUrl(`${c.auth}/pairing/cloudpos`, 'Linkly', { requireHttps: true, when: 'sending' });
    const r = await fetchWithTimeout(url.toString(), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ username: String(dto.username), password: String(dto.password), pairCode: String(dto.pairCode) }), timeoutMs: 20_000 })
      .catch((e: any) => { throw new BadRequestException(`Linkly could not be reached: ${e?.message || e}`); });
    const body: any = await r.json().catch(() => ({}));
    if (!r.ok || !body?.secret) throw new BadRequestException(r.status === 401 || r.status === 403 ? 'Linkly refused the username, password or pairing code.' : `Linkly did not pair the PIN pad (HTTP ${r.status}).`);
    const id = await this.tenant.withUser(council, user, async (cx) => {
      const row = (await cx.query(`INSERT INTO property.eftpos_terminal (name, location_id, paired_at, paired_by) VALUES ($1,$2,now(),$3)
                                   ON CONFLICT (name) DO UPDATE SET location_id=EXCLUDED.location_id, paired_at=now(), paired_by=EXCLUDED.paired_by, is_active=true RETURNING id`, [name, dto.locationId || null, user])).rows[0];
      return row.id as string;
    });
    const sealed = await secrets.seal(this.tenant, council, TERMINAL_SECRET(council, id), String(body.secret));
    await this.tenant.withUser(council, user, (cx) => cx.query(`UPDATE property.eftpos_terminal SET secret=$2 WHERE id=$1`, [id, sealed]));
    this.tokens.delete(`${council}|${id}`);
    return { id, name, paired: true };
  }

  private async token(council: string, terminalId: string, force = false) {
    const k = `${council}|${terminalId}`;
    const cached = this.tokens.get(k);
    if (!force && cached && cached.expiresAt - Date.now() > 5 * 60_000) return cached.token;
    const [t] = await this.tenant.query<any>(council, `SELECT secret FROM property.eftpos_terminal WHERE id=$1 AND is_active`, [terminalId]);
    if (!t?.secret) throw new BadRequestException('That PIN pad is not paired.');
    const secret = await secrets.readOrNull(this.tenant, council, TERMINAL_SECRET(council, terminalId), t.secret);
    if (!secret) throw new BadRequestException('The PIN pad\'s pairing could not be read on this server. Pair it again.');
    const c = await this.cfg(council);
    const url = await assertConfiguredUrl(`${c.auth}/tokens/cloudpos`, 'Linkly', { requireHttps: true, when: 'sending' });
    const r = await fetchWithTimeout(url.toString(), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, timeoutMs: 20_000,
      body: JSON.stringify({ secret, posName: POS_NAME, posVersion: process.env.APP_BUILD_VERSION || '1.0', posId: c.posId, posVendorId: LGERP_POS_VENDOR_ID }) });
    const body: any = await r.json().catch(() => ({}));
    if (!r.ok || !body?.token) throw new BadRequestException(r.status === 401 ? 'Linkly no longer accepts this PIN pad\'s pairing. Pair it again.' : `Linkly did not issue a token (HTTP ${r.status}).`);
    this.tokens.set(k, { token: body.token, expiresAt: Date.now() + Number(body.expirySeconds || 3600) * 1000 });
    return body.token as string;
  }

  /** Send an amount to a PIN pad. Returns at once; the screen polls status(). */
  async purchase(council: string, user: string | null, dto: any) {
    const c = await this.cfg(council);
    if (!c.enabled) throw new BadRequestException('EFTPOS through Linkly is not switched on for this council.');
    const cents = Math.round(Number(dto.amount) * 100);
    if (!(cents > 0) || cents > 99_999_99) throw new BadRequestException('Give the amount to charge, in dollars and cents.');
    const [t] = await this.tenant.query<any>(council, `SELECT id, name, secret FROM property.eftpos_terminal WHERE id=$1 AND is_active`, [dto.terminalId]);
    if (!t?.secret) throw new BadRequestException('Choose a paired PIN pad.');
    let refundOf: any = null;
    if (dto.refundOf) {
      [refundOf] = await this.tenant.query<any>(council, `SELECT id, status, rfn, amount_cents FROM property.eftpos_transaction WHERE id=$1`, [dto.refundOf]);
      if (!refundOf || refundOf.status !== 'approved' || !refundOf.rfn) throw new BadRequestException('A refund goes back against an approved EFTPOS payment.');
      if (cents > refundOf.amount_cents) throw new BadRequestException('A refund cannot be more than the payment.');
    }
    const sessionId = crypto.randomUUID();
    const txnRef = String(dto.txnRef || `LG${Date.now().toString(36).toUpperCase()}`).replace(/[^A-Za-z0-9-]/g, '').slice(0, 16);
    const [row] = await this.tenant.withUser(council, user, async (cx) => (await cx.query(
      `INSERT INTO property.eftpos_transaction (session_id, terminal_id, txn_type, amount_cents, txn_ref, refund_of, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [sessionId, t.id, refundOf ? 'R' : 'P', cents, txnRef, refundOf?.id || null, user])).rows);
    const request: any = { Merchant: '00', TxnType: refundOf ? 'R' : 'P', AmtPurchase: cents, TxnRef: txnRef, CurrencyCode: 'AUD', CutReceipt: '0', ReceiptAutoPrint: '0', Application: '00', PurchaseAnalysisData: { OPR: String(user || 'LGERP').slice(0, 20), AMT: String(cents), PCM: '0000' } };
    if (refundOf) request.PurchaseAnalysisData.RFN = refundOf.rfn;
    this.run(council, row.id, t.id, sessionId, request, c.rest).catch((e) => this.log.error(`EFTPOS ${sessionId}: ${e?.message || e}`));
    return { id: row.id, sessionId, status: 'sending', amount: cents / 100, terminal: t.name };
  }

  private async record(council: string, id: string, status: string, resp: any, err?: string) {
    const r = resp?.Response || resp?.response || resp || {};
    const pad = r.PurchaseAnalysisData || {};
    await this.tenant.withUser(council, null, (c) => c.query(
      `UPDATE property.eftpos_transaction SET status=$2, response_code=$3, response_text=$4, card_type=$5, pan_masked=$6, auth_code=$7, rrn=$8, stan=$9, rfn=$10, host_ref=$11, last_error=$12, answered_at=now() WHERE id=$1 AND status='sending'`,
      [id, status, r.ResponseCode ?? null, r.ResponseText ?? null, r.CardType || r.CardName || null, maskPan(r.Pan), r.AuthCode ?? null, r.RRN ?? null, r.Stan != null ? String(r.Stan) : null, pad.RFN ?? null, pad.REF ?? null, err || null]));
  }

  private async run(council: string, id: string, terminalId: string, sessionId: string, request: any, rest: string) {
    const base = (await assertConfiguredUrl(rest, 'Linkly', { requireHttps: true, when: 'sending' })).toString().replace(/\/$/, '');
    const call = async (method: 'POST' | 'GET', path: string, body?: any, timeoutMs = 200_000) => {
      let tok = await this.token(council, terminalId);
      let r = await fetchWithTimeout(`${base}/${sessionId}/${path}`, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined, timeoutMs });
      if (r.status === 401) { tok = await this.token(council, terminalId, true); r = await fetchWithTimeout(`${base}/${sessionId}/${path}`, { method, headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined, timeoutMs }); }
      return r;
    };
    const finish = async (resp: any) => {
      const ok = (resp?.Response ?? resp?.response ?? resp)?.Success === true;
      const text = String((resp?.Response ?? resp)?.ResponseText || '');
      await this.record(council, id, ok ? 'approved' : /cancel/i.test(text) ? 'cancelled' : 'declined', resp);
    };
    try {
      const r = await call('POST', 'transaction?async=false', { Request: request });
      if (r.status === 200) { await finish(await r.json()); return; }
      if (r.status === 400) { await this.record(council, id, 'failed', null, `Linkly refused the request (HTTP 400): ${(await r.text()).slice(0, 300)}`); return; }
      // 202, 408, 5xx: the outcome is to be found, not assumed.
    } catch { /* lost connection or timeout: recover below */ }
    const until = Date.now() + this.recoverMs;
    let wait = 1000;
    while (Date.now() < until) {
      await sleep(wait);
      try {
        const r = await call('GET', 'transaction', undefined, 15_000);
        if (r.status === 200) { await finish(await r.json()); return; }
        if (r.status === 404) { await this.record(council, id, 'failed', null, 'The amount never reached the PIN pad, so nothing was charged. Send it again.'); return; }
        if (r.status === 400) { await this.record(council, id, 'failed', null, 'Linkly refused the recovery request.'); return; }
        wait = r.status === 202 ? 2000 : Math.min(wait * 2, 15_000);
      } catch { wait = Math.min(wait * 2, 15_000); }
    }
    await this.record(council, id, 'unknown', null, 'Linkly did not say whether the payment went through. Check the PIN pad\'s last transaction before charging again.');
  }

  /** Cancel at the PIN pad: the OK/Cancel key, as the cashier would press it. */
  async cancel(council: string, user: string | null, id: string) {
    const [t] = await this.tenant.query<any>(council, `SELECT session_id, terminal_id, status FROM property.eftpos_transaction WHERE id=$1`, [id]);
    if (!t) throw new NotFoundException('That EFTPOS transaction is not there.');
    if (t.status !== 'sending') throw new BadRequestException(`It is already ${t.status}.`);
    const c = await this.cfg(council);
    const base = (await assertConfiguredUrl(c.rest, 'Linkly', { requireHttps: true, when: 'sending' })).toString().replace(/\/$/, '');
    const tok = await this.token(council, t.terminal_id);
    const r = await fetchWithTimeout(`${base}/${t.session_id}/sendkey?async=true`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ Request: { Key: '0' } }), timeoutMs: 15_000 });
    return { id, cancelRequested: r.ok || r.status === 202 };
  }

  async status(council: string, id: string) {
    const [t] = await this.tenant.query<any>(council,
      `SELECT x.id, x.session_id AS "sessionId", x.txn_type AS "txnType", x.amount_cents AS "amountCents", x.txn_ref AS "txnRef", x.status, x.response_code AS "responseCode", x.response_text AS "responseText",
              x.card_type AS "cardType", x.pan_masked AS "panMasked", x.auth_code AS "authCode", x.rrn, x.stan, x.host_ref AS "hostRef", x.last_error AS "lastError", x.used_by AS "usedBy", x.created_at AS "createdAt", x.answered_at AS "answeredAt", t.name AS terminal
         FROM property.eftpos_transaction x JOIN property.eftpos_terminal t ON t.id=x.terminal_id WHERE x.id=$1`, [id]);
    if (!t) throw new NotFoundException('That EFTPOS transaction is not there.');
    return { ...t, amount: t.amountCents / 100 };
  }

  async recent(council: string) {
    return this.tenant.query(council,
      `SELECT x.id, x.txn_type AS "txnType", x.amount_cents / 100.0 AS amount, x.txn_ref AS "txnRef", x.status, x.response_text AS "responseText", x.card_type AS "cardType", x.pan_masked AS "panMasked", x.auth_code AS "authCode", x.rrn,
              x.used_by AS "usedBy", x.created_at AS "createdAt", t.name AS terminal, u.display_name AS cashier
         FROM property.eftpos_transaction x JOIN property.eftpos_terminal t ON t.id=x.terminal_id LEFT JOIN platform.app_user u ON u.id=x.created_by ORDER BY x.created_at DESC LIMIT 200`);
  }

  /** For the cashier: an approved payment, of exactly this amount, not used
   *  yet, is claimed for one counter transaction. */
  async claim(council: string, user: string | null, id: string, amount: number, counterTransaction: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.eftpos_transaction SET used_by=$3, used_at=now() WHERE id=$1 AND status='approved' AND txn_type='P' AND used_by IS NULL AND amount_cents=$2 RETURNING auth_code, rrn, txn_ref`,
      [id, Math.round(amount * 100), counterTransaction]));
    if (!r.rowCount) throw new BadRequestException('That EFTPOS payment is not approved, is for a different amount, or has already been receipted.');
    const x = r.rows[0];
    return `EFTPOS ${x.txn_ref}${x.auth_code ? ` auth ${x.auth_code}` : ''}${x.rrn ? ` RRN ${x.rrn}` : ''}`;
  }

  /** Checked before any receipt is written, so a split never starts on a bad claim. */
  async checkClaimable(council: string, id: string, amount: number) {
    const [x] = await this.tenant.query<any>(council, `SELECT status, txn_type, used_by, amount_cents FROM property.eftpos_transaction WHERE id=$1`, [id]);
    if (!x || x.status !== 'approved' || x.txn_type !== 'P') throw new BadRequestException('That EFTPOS payment has not been approved.');
    if (x.used_by) throw new BadRequestException('That EFTPOS payment has already been receipted.');
    if (x.amount_cents !== Math.round(amount * 100)) throw new BadRequestException(`The EFTPOS payment was for $${(x.amount_cents / 100).toFixed(2)}, not $${amount.toFixed(2)}.`);
  }
}
