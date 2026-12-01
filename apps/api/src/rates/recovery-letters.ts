import type { PoolClient } from 'pg';

/* =============================================================================
 * THE LETTER FOR A RECOVERY ACTION (M06 WP01.30; migration 0369)
 *
 * Shared by RatesService.recordRecoveryAction (an officer's action) and the
 * scheduled recovery run, so a letter is produced the same way whichever path
 * took the step. The template is plain text with {{merge_fields}}; the result
 * is plain text too, kept on the action. It is escaped only when printed.
 * ========================================================================== */
export const MERGE_FIELDS = ['ratepayer_name', 'assessment_number', 'property_address', 'amount_owing', 'fee', 'fee_sentence', 'pay_by', 'date', 'council_name'];

const money = (v: number) => `$${Number(v || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dmy = (d: Date) => d.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export function mergeLetter(text: string, values: Record<string, string>) {
  return String(text || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => (k in values ? values[k] : m));
}

/** Produce and keep the letter for one recovery action. Returns null when the
 *  stage has no active template (a payment plan or resolution, say). */
export async function writeRecoveryLetter(c: PoolClient, actionId: string, opts: { fee?: number } = {}) {
  const a = (await c.query(
    `SELECT ra.id, ra.assessment_number, ra.balance, act.stage, act.action_date, p.formatted_address, cu.full_name,
            (SELECT name FROM platform.council LIMIT 1) AS council
       FROM property.recovery_action act JOIN property.rate_assessment ra ON ra.id=act.assessment_id
       LEFT JOIN property.property p ON p.id=ra.property_id LEFT JOIN property.customer cu ON cu.id=ra.ratepayer_customer_id
      WHERE act.id=$1`, [actionId])).rows[0];
  if (!a) return null;
  const t = (await c.query(`SELECT * FROM property.recovery_letter_template WHERE stage=$1 AND is_active`, [a.stage])).rows[0];
  if (!t) return null;
  const on = new Date(String(a.action_date instanceof Date ? a.action_date.toISOString() : a.action_date).slice(0, 10) + 'T00:00:00Z');
  const payBy = new Date(on.getTime() + Number(t.pay_within_days || 0) * 86400000);
  const fee = Number(opts.fee || 0);
  const values: Record<string, string> = {
    ratepayer_name: a.full_name || 'Ratepayer', assessment_number: a.assessment_number, property_address: a.formatted_address || 'the property',
    amount_owing: money(Number(a.balance)), fee: money(fee), fee_sentence: fee > 0 ? `, including a recovery fee of ${money(fee)}` : '',
    pay_by: dmy(payBy), date: dmy(on), council_name: a.council || 'The Council',
  };
  const subject = mergeLetter(t.subject, values), body = mergeLetter(t.body, values);
  await c.query(`UPDATE property.recovery_action SET letter_template_id=$2, letter_subject=$3, letter_body=$4 WHERE id=$1`, [actionId, t.id, subject, body]);
  return { subject, body };
}
