import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from './finance.service';
import { parseStatement } from './statement-parsers';

import { round2 } from '../common/money';
/* =============================================================================
 * BANK STATEMENT FILES AND BANK RULES (M08 WP07.05, WP07.12; migration 0377)
 *
 * UPLOAD. The bank's electronic statement file goes straight into a
 * reconciliation. Preview first shows what will load, what is already there
 * and what could not be read; loading keeps the file's hash (the same file
 * twice is refused) and each line's bank transaction id (a line already loaded
 * from an overlapping file is skipped). Automatic matching and the bank rules
 * can run straight after.
 *
 * BANK RULES. A rule names a recurring item by text the bank puts in the
 * description, the direction (money in or out) and optionally an amount range
 * and a bank account. Applying the rules raises one journal per line a rule
 * fits (the bank account against the rule's account, splitting out GST where
 * the rule says the amount includes it) and matches the line to the bank side
 * of it. A line already matched is never touched.
 * ========================================================================== */
const GST_PAID = '1300', GST_COLLECTED = '2200';

@Injectable()
export class BankStatementsService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService) {}

  private async rec(c: any, id: string) {
    const r = (await c.query(`SELECT br.id, br.status, br.account_id, a.code AS account_code FROM property.bank_reconciliation br JOIN property.gl_account a ON a.id=br.account_id WHERE br.id=$1`, [id])).rows[0];
    if (!r) throw new NotFoundException('There is no such reconciliation.');
    if (r.status === 'completed') throw new BadRequestException('This reconciliation is completed; start a new one for the next statement.');
    return r;
  }

  async preview(council: string, id: string, body: any) {
    const content = String(body?.content || '');
    if (!content.trim()) throw new BadRequestException('Choose the bank statement file.');
    const p = parseStatement(content, body?.fileName);
    const hash = createHash('sha256').update(content).digest('hex');
    const [seen] = await this.tenant.query<any>(council, `SELECT uploaded_at FROM property.bank_statement_file WHERE reconciliation_id=$1 AND file_hash=$2`, [id, hash]);
    const ids = p.lines.map((l) => l.externalId).filter(Boolean);
    const dup = new Set((ids.length ? await this.tenant.query<any>(council,
      `SELECT l.external_id FROM property.bank_statement_line l JOIN property.bank_reconciliation br ON br.id=l.reconciliation_id
        WHERE br.account_id=(SELECT account_id FROM property.bank_reconciliation WHERE id=$1) AND l.external_id = ANY($2::text[])`, [id, ids]) : []).map((r: any) => r.external_id));
    return {
      format: p.format, account: p.account, alreadyLoaded: seen ? seen.uploaded_at : null, errors: p.errors,
      lines: p.lines.map((l) => ({ ...l, duplicate: !!(l.externalId && dup.has(l.externalId)) })),
      total: round2(p.lines.reduce((t, l) => t + l.amount, 0)),
    };
  }

  async upload(council: string, user: string | null, id: string, body: any) {
    const content = String(body?.content || '');
    if (!content.trim()) throw new BadRequestException('Choose the bank statement file.');
    const p = parseStatement(content, body?.fileName);
    if (!p.lines.length) throw new BadRequestException(p.errors.length ? `Nothing could be read from the file: ${p.errors[0].message}` : 'The file has no transactions in it.');
    const hash = createHash('sha256').update(content).digest('hex');
    const res = await this.tenant.withUser(council, user, async (c) => {
      const r = await this.rec(c, id);
      const seen = (await c.query(`SELECT uploaded_at FROM property.bank_statement_file WHERE reconciliation_id=$1 AND file_hash=$2`, [id, hash])).rows[0];
      if (seen) throw new BadRequestException(`This exact file was loaded on ${new Date(seen.uploaded_at).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}. Nothing has been loaded again.`);
      const fileId = (await c.query(`INSERT INTO property.bank_statement_file (reconciliation_id, file_name, format, file_hash, account_in_file, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [id, body?.fileName || null, p.format, hash, p.account, user])).rows[0].id;
      let loaded = 0, duplicates = 0, total = 0;
      for (const l of p.lines) {
        if (l.externalId) {
          const d = (await c.query(`SELECT 1 FROM property.bank_statement_line sl JOIN property.bank_reconciliation br ON br.id=sl.reconciliation_id WHERE br.account_id=$1 AND sl.external_id=$2 LIMIT 1`, [r.account_id, l.externalId])).rows[0];
          if (d) { duplicates++; continue; }
        }
        await c.query(`INSERT INTO property.bank_statement_line (reconciliation_id, txn_date, description, reference, amount, file_id, external_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, l.date, l.description || null, l.reference, l.amount, fileId, l.externalId]);
        loaded++; total = round2(total + l.amount);
      }
      await c.query(`UPDATE property.bank_statement_file SET lines=$2, duplicates=$3, total=$4 WHERE id=$1`, [fileId, loaded, duplicates, total]);
      return { fileId, format: p.format, account: p.account, loaded, duplicates, total, errors: p.errors };
    });
    const out: any = { ...res };
    if (body?.applyRules) out.rules = await this.applyRules(council, user, id);
    if (body?.autoMatch) out.matched = (await this.finance.autoMatch(council, user, id)).matched;
    return out;
  }

  files(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT f.id, f.file_name AS "fileName", f.format, f.account_in_file AS "accountInFile", f.lines, f.duplicates, f.total, f.uploaded_at AS "uploadedAt", u.display_name AS "uploadedBy"
         FROM property.bank_statement_file f LEFT JOIN platform.app_user u ON u.id=f.uploaded_by WHERE f.reconciliation_id=$1 ORDER BY f.uploaded_at`, [id]);
  }

  /* ---- Bank rules (WP07.12) --------------------------------------------------- */
  rules(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.name, r.match_text AS "matchText", r.direction, r.amount_min AS "amountMin", r.amount_max AS "amountMax",
              ba.code AS "bankAccountCode", a.code AS "accountCode", a.name AS "accountName", r.gst_inclusive AS "gstInclusive", r.narration, r.is_active AS "isActive",
              (SELECT count(*)::int FROM property.bank_statement_line l WHERE l.rule_id=r.id) AS "timesApplied"
         FROM property.bank_rule r JOIN property.gl_account a ON a.id=r.account_id LEFT JOIN property.gl_account ba ON ba.id=r.bank_account_id ORDER BY r.name`);
  }

  async saveRule(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim(), match = String(dto.matchText || '').trim();
    if (!name || !match) throw new BadRequestException('A rule needs a name and the text the bank puts in the description.');
    const direction = ['in', 'out', 'either'].includes(dto.direction) ? dto.direction : 'out';
    const min = dto.amountMin === '' || dto.amountMin == null ? null : round2(dto.amountMin);
    const max = dto.amountMax === '' || dto.amountMax == null ? null : round2(dto.amountMax);
    if (min != null && max != null && min > max) throw new BadRequestException('The smallest amount is more than the largest.');
    return this.tenant.withUser(council, user, async (c) => {
      const acct = (await c.query(`SELECT id FROM property.gl_account WHERE code=$1 AND is_active`, [dto.accountCode])).rows[0];
      if (!acct) throw new BadRequestException('Choose the ledger account the item belongs to.');
      const bank = dto.bankAccountCode ? (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [dto.bankAccountCode])).rows[0] : null;
      if (dto.bankAccountCode && !bank) throw new BadRequestException('That bank account is not in the chart of accounts.');
      const vals = [name, match, direction, min, max, bank?.id || null, acct.id, !!dto.gstInclusive, dto.narration || null, dto.isActive !== false];
      const r = dto.id
        ? await c.query(`UPDATE property.bank_rule SET name=$2, match_text=$3, direction=$4, amount_min=$5, amount_max=$6, bank_account_id=$7, account_id=$8, gst_inclusive=$9, narration=$10, is_active=$11 WHERE id=$1 RETURNING id`, [dto.id, ...vals])
        : await c.query(`INSERT INTO property.bank_rule (name, match_text, direction, amount_min, amount_max, bank_account_id, account_id, gst_inclusive, narration, is_active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [...vals, user]);
      if (!r.rowCount) throw new NotFoundException('There is no such rule.');
      return { id: r.rows[0].id };
    });
  }

  /** Raise the ledger entry for each unmatched line a rule fits, and match it. */
  async applyRules(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await this.rec(c, id);
      const rules = (await c.query(
        `SELECT br.*, a.code AS account_code FROM property.bank_rule br JOIN property.gl_account a ON a.id=br.account_id
          WHERE br.is_active AND (br.bank_account_id IS NULL OR br.bank_account_id=$1) ORDER BY (br.bank_account_id IS NULL), length(br.match_text) DESC`, [r.account_id])).rows;
      const lines = (await c.query(`SELECT id, txn_date::text AS d, description, reference, amount FROM property.bank_statement_line WHERE reconciliation_id=$1 AND is_matched=false ORDER BY txn_date`, [id])).rows;
      const applied: any[] = [];
      for (const l of lines) {
        const amt = Number(l.amount); const abs = Math.abs(amt);
        const text = `${l.description || ''} ${l.reference || ''}`.toLowerCase();
        const rule = rules.find((x: any) => text.includes(String(x.match_text).toLowerCase())
          && (x.direction === 'either' || (x.direction === 'in' ? amt > 0 : amt < 0))
          && (x.amount_min == null || abs >= Number(x.amount_min)) && (x.amount_max == null || abs <= Number(x.amount_max)));
        if (!rule || !abs) continue;
        const gst = rule.gst_inclusive ? round2(abs / 11) : 0;
        const net = round2(abs - gst);
        const narr = `${rule.narration || rule.name}: ${l.description || ''}`.slice(0, 240);
        const glLines: any[] = amt < 0
          ? [{ accountCode: rule.account_code, debit: net, credit: 0, narration: narr }, ...(gst ? [{ accountCode: GST_PAID, debit: gst, credit: 0, narration: `GST on ${rule.name}` }] : []), { accountCode: r.account_code, debit: 0, credit: abs, narration: narr }]
          : [{ accountCode: r.account_code, debit: abs, credit: 0, narration: narr }, { accountCode: rule.account_code, debit: 0, credit: net, narration: narr }, ...(gst ? [{ accountCode: GST_COLLECTED, debit: 0, credit: gst, narration: `GST on ${rule.name}` }] : [])];
        await c.query('SAVEPOINT bank_rule_line');
        try {
          const jr = await this.finance.postSubledgerJournal(c, user, { date: l.d, narration: narr, source: 'bank', lines: glLines });
          const entry = (await c.query(`SELECT id FROM property.gl_entry WHERE journal_id=$1 AND account_id=$2 ORDER BY (debit - credit) * sign($3::numeric) DESC LIMIT 1`, [jr.id, r.account_id, amt])).rows[0];
          await c.query(`UPDATE property.bank_statement_line SET matched_entry_id=$2, is_matched=true, rule_id=$3, rule_journal_id=$4 WHERE id=$1`, [l.id, entry.id, rule.id, jr.id]);
          await c.query(`UPDATE property.gl_entry SET bank_reconciled=true WHERE id=$1`, [entry.id]);
          await c.query('RELEASE SAVEPOINT bank_rule_line');
          applied.push({ lineId: l.id, rule: rule.name, amount: amt, journalNumber: jr.journalNumber });
        } catch (e: any) {
          await c.query('ROLLBACK TO SAVEPOINT bank_rule_line');
          applied.push({ lineId: l.id, rule: rule.name, amount: amt, error: String(e?.message || e) });
        }
      }
      return { applied: applied.filter((a) => !a.error).length, failed: applied.filter((a) => a.error).length, lines: applied };
    });
  }
}
