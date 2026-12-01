import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { trackingOf } from './tracking';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * GL SETUP (build 52, Changes v15; migration 0513)
 *
 *   Fiscal year      the day the council's financial year starts (1 July by
 *                    default), the twelve periods made from a year's own dates,
 *                    and a year put right when its dates or periods are off.
 *   Account parts    what the council calls the four parts of the account number.
 *   Tracking         categories, their values (with parents for roll-ups, and
 *                    validity), the rules per natural account, and an enquiry of
 *                    ledger lines by tag, AND or OR, with a CSV that has a column
 *                    for every category.
 * ========================================================================== */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

@Injectable()
export class FinanceSetupService {
  constructor(private readonly tenant: TenantService) {}

  /* ---- settings ---------------------------------------------------------------- */
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT fy_start_month AS "fyStartMonth", fy_start_day AS "fyStartDay", segment1_name AS s1, segment2_name AS s2, segment3_name AS s3, segment4_name AS s4 FROM property.finance_setting WHERE id`).catch(() => [] as any[]);
    const x = s || { fyStartMonth: 7, fyStartDay: 1, s1: 'Cost Centre', s2: 'Natural Account', s3: 'Project', s4: 'Sub Project' };
    const endMonth = ((x.fyStartMonth + 10) % 12) + 1;
    return {
      fyStartMonth: x.fyStartMonth, fyStartDay: x.fyStartDay,
      fyDescription: `${x.fyStartDay} ${MONTHS[x.fyStartMonth - 1]} to ${x.fyStartDay === 1 ? 'the last day of ' + MONTHS[endMonth - 1] : (x.fyStartDay - 1) + ' ' + MONTHS[x.fyStartMonth - 1]}`,
      segmentNames: { costCentre: x.s1, account: x.s2, project: x.s3, subProject: x.s4 },
    };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    const cur = await this.settings(council);
    const m = dto.fyStartMonth == null ? cur.fyStartMonth : Number(dto.fyStartMonth);
    const d = dto.fyStartDay == null ? cur.fyStartDay : Number(dto.fyStartDay);
    if (!(m >= 1 && m <= 12)) throw new BadRequestException('The financial year starts in a month, 1 to 12.');
    if (!(d >= 1 && d <= 28)) throw new BadRequestException('The financial year starts on a day from 1 to 28.');
    const n = { ...cur.segmentNames, ...(dto.segmentNames || {}) };
    for (const [k, v] of Object.entries(n)) {
      const t = String(v || '').trim();
      if (!t) throw new BadRequestException('Each of the four parts of the account number needs a name.');
      if (t.length > 40) throw new BadRequestException('A part\'s name is at most 40 characters.');
      (n as any)[k] = t;
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.finance_setting (id) VALUES (true) ON CONFLICT (id) DO NOTHING`);
      await c.query(`UPDATE property.finance_setting SET fy_start_month=$1, fy_start_day=$2, segment1_name=$3, segment2_name=$4, segment3_name=$5, segment4_name=$6, updated_by=$7, updated_at=now() WHERE id`,
        [m, d, n.costCentre, n.account, n.project, n.subProject, user]);
    });
    return this.settings(council);
  }

  /* ---- fiscal years and their periods --------------------------------------------- */
  /** Each year with its dates, the dates the setting gives it, and whether its periods follow them. */
  async years(council: string) {
    const s = await this.settings(council);
    const rows = await this.tenant.query<any>(council,
      `SELECT fy.id, fy.code, fy.label, fy.start_date::text AS "startDate", fy.end_date::text AS "endDate", fy.status, fy.is_current AS "isCurrent",
              (SELECT count(*)::int FROM property.gl_period p WHERE p.financial_year_id=fy.id) AS periods,
              (SELECT count(*)::int FROM property.gl_period p WHERE p.financial_year_id=fy.id AND p.status='closed') AS "closedPeriods",
              (SELECT count(*)::int FROM property.gl_period p WHERE p.financial_year_id=fy.id AND (p.start_date <> (fy.start_date + make_interval(months => p.period_no - 1))::date
                   OR p.end_date <> CASE WHEN p.period_no = 12 THEN fy.end_date ELSE ((fy.start_date + make_interval(months => p.period_no)) - interval '1 day')::date END)) AS "offPeriods"
         FROM property.financial_year fy ORDER BY fy.start_date DESC NULLS LAST`);
    return rows.map((y) => {
      const start = y.startDate ? new Date(`${y.startDate}T00:00:00Z`) : null;
      let expectedStart: string | null = null, expectedEnd: string | null = null;
      if (start) {
        // The setting's start day in the month nearest the year's own start.
        let yr = start.getUTCFullYear();
        const cand = (yy: number) => Date.UTC(yy, s.fyStartMonth - 1, s.fyStartDay);
        const best = [yr - 1, yr, yr + 1].reduce((a, b) => (Math.abs(cand(b) - start.getTime()) < Math.abs(cand(a) - start.getTime()) ? b : a), yr);
        yr = best;
        const es = new Date(cand(yr)); const ee = new Date(Date.UTC(yr + 1, s.fyStartMonth - 1, s.fyStartDay) - 86400000);
        expectedStart = es.toISOString().slice(0, 10); expectedEnd = ee.toISOString().slice(0, 10);
      }
      const datesRight = y.startDate === expectedStart && y.endDate === expectedEnd;
      return { ...y, expectedStart, expectedEnd, datesRight, periodsRight: y.periods === 12 && y.offPeriods === 0 };
    });
  }
  /** Puts a year right: its dates to the council's financial year (when asked),
   *  then its twelve periods from those dates; journals follow their dates. */
  async rebuildPeriods(council: string, user: string | null, yearId: string, dto: any = {}) {
    const ys = await this.years(council);
    const y = ys.find((x) => x.id === yearId);
    if (!y) throw new NotFoundException('There is no such financial year.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.fixDates && !y.datesRight) {
        if (!y.expectedStart) throw new BadRequestException('The year has no start date to work from.');
        const clash = (await c.query(`SELECT code FROM property.financial_year WHERE id<>$1 AND start_date <= $3::date AND end_date >= $2::date LIMIT 1`, [yearId, y.expectedStart, y.expectedEnd])).rows[0];
        if (clash) throw new BadRequestException(`${y.expectedStart} to ${y.expectedEnd} would overlap ${clash.code}. Correct that year first.`);
        // The trigger on financial_year rebuilds the periods when the dates move.
        await c.query(`UPDATE property.financial_year SET start_date=$2, end_date=$3, updated_at=now() WHERE id=$1`, [yearId, y.expectedStart, y.expectedEnd]);
      } else {
        await c.query(`SELECT property.gl_build_periods($1)`, [yearId]);
      }
      const p = (await c.query(`SELECT period_no AS "periodNo", name, start_date::text AS "startDate", end_date::text AS "endDate", status FROM property.gl_period WHERE financial_year_id=$1 ORDER BY period_no`, [yearId])).rows;
      const moved = (await c.query(`SELECT count(*)::int AS n FROM property.gl_journal WHERE financial_year_id=$1`, [yearId])).rows[0].n;
      return { yearId, periods: p, journalsInYear: moved };
    });
  }

  /* ---- tracking categories -------------------------------------------------------- */
  async categories(council: string) {
    const cats = await this.tenant.query<any>(council,
      `SELECT k.id, k.code, k.name, k.description, k.sort_order AS "sortOrder", k.is_active AS "isActive", k.balance_per_value AS "balancePerValue",
              (SELECT count(*)::int FROM property.tracking_value v WHERE v.category_id=k.id) AS "valueCount",
              (SELECT count(*)::int FROM property.account_tracking_rule r WHERE r.category_id=k.id) AS "ruleCount"
         FROM property.tracking_category k ORDER BY k.sort_order, k.code`);
    const vals = await this.tenant.query<any>(council,
      `SELECT v.id, v.category_id AS "categoryId", v.parent_id AS "parentId", p.code AS "parentCode", v.code, v.description, v.valid_from::text AS "validFrom", v.valid_to::text AS "validTo",
              v.is_active AS "isActive", v.source, (SELECT count(*)::int FROM property.transaction_line_tracking t WHERE t.value_id=v.id) AS used
         FROM property.tracking_value v LEFT JOIN property.tracking_value p ON p.id=v.parent_id ORDER BY v.code`);
    return cats.map((k) => ({ ...k, values: vals.filter((v) => v.categoryId === k.id) }));
  }
  async saveCategory(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    const name = String(dto.name || '').trim();
    if (!/^[A-Z][A-Z0-9_]{0,29}$/.test(code)) throw new BadRequestException('A category code starts with a letter: letters, numbers and _ (for example WARD).');
    if (!name) throw new BadRequestException('Give the category a name.');
    return this.tenant.withUser(council, user, async (c) => {
      try {
        if (dto.id) {
          const r = await c.query(`UPDATE property.tracking_category SET code=$2, name=$3, description=$4, sort_order=$5, is_active=$6, balance_per_value=$7, updated_at=now() WHERE id=$1`,
            [dto.id, code, name, dto.description || null, Number(dto.sortOrder) || 0, dto.isActive !== false, !!dto.balancePerValue]);
          if (!r.rowCount) throw new NotFoundException('There is no such category.');
          return { id: dto.id };
        }
        return { id: (await c.query(`INSERT INTO property.tracking_category (code, name, description, sort_order, is_active, balance_per_value) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [code, name, dto.description || null, Number(dto.sortOrder) || 0, dto.isActive !== false, !!dto.balancePerValue])).rows[0].id };
      } catch (e: any) { if (e?.code === '23505') throw new BadRequestException(`There is already a category ${code}.`); throw e; }
    });
  }
  async saveValue(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim();
    const description = String(dto.description || '').trim();
    if (!dto.categoryId) throw new BadRequestException('Choose the category.');
    if (!code || code.length > 40) throw new BadRequestException('Give the value a code of up to 40 characters.');
    if (!description) throw new BadRequestException('Give the value a description.');
    if (dto.validFrom && dto.validTo && dto.validTo < dto.validFrom) throw new BadRequestException('A value is valid to a date on or after the date it is valid from.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.parentId) {
        const p = (await c.query(`SELECT category_id FROM property.tracking_value WHERE id=$1`, [dto.parentId])).rows[0];
        if (!p || p.category_id !== dto.categoryId) throw new BadRequestException('A value rolls up into another value of the same category.');
        if (dto.id && dto.parentId === dto.id) throw new BadRequestException('A value cannot roll up into itself.');
        if (dto.id) {
          const loop = (await c.query(`WITH RECURSIVE up AS (SELECT id, parent_id FROM property.tracking_value WHERE id=$1 UNION ALL SELECT v.id, v.parent_id FROM property.tracking_value v JOIN up ON v.id=up.parent_id) SELECT 1 FROM up WHERE id=$2`, [dto.parentId, dto.id])).rowCount;
          if (loop) throw new BadRequestException('That would make the value roll up into one of its own.');
        }
      }
      const vals = [dto.categoryId, dto.parentId || null, code, description, dto.validFrom || null, dto.validTo || null, dto.isActive !== false];
      try {
        if (dto.id) {
          const r = await c.query(`UPDATE property.tracking_value SET category_id=$2, parent_id=$3, code=$4, description=$5, valid_from=$6, valid_to=$7, is_active=$8 WHERE id=$1`, [dto.id, ...vals]);
          if (!r.rowCount) throw new NotFoundException('There is no such value.');
          return { id: dto.id };
        }
        return { id: (await c.query(`INSERT INTO property.tracking_value (category_id, parent_id, code, description, valid_from, valid_to, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, vals)).rows[0].id };
      } catch (e: any) { if (e?.code === '23505') throw new BadRequestException(`That category already has a value ${code}.`); throw e; }
    });
  }
  /** A value in use is switched off, never removed, so the lines that carry it keep their tag. */
  async removeValue(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT count(*)::int AS n FROM property.transaction_line_tracking WHERE value_id=$1`, [id])).rows[0].n;
      if (used) { await c.query(`UPDATE property.tracking_value SET is_active=false WHERE id=$1`, [id]); return { switchedOff: true, used }; }
      await c.query(`UPDATE property.account_tracking_rule SET default_value_id=NULL WHERE default_value_id=$1`, [id]);
      await c.query(`DELETE FROM property.tracking_value WHERE id=$1`, [id]);
      return { removed: true };
    });
  }
  /** Values from a register the council already keeps: grants, assets, plant. */
  async importValues(council: string, user: string | null, categoryId: string, source: string) {
    const SQL: Record<string, string> = {
      grant: `SELECT id, COALESCE(NULLIF(reference,''), left(id::text, 8)) AS code, COALESCE(title, program, 'Grant') AS description FROM property.grant_award`,
      asset: `SELECT id, asset_number AS code, COALESCE(name, description, asset_number) AS description FROM property.asset WHERE asset_number IS NOT NULL`,
      plant: `SELECT id, plant_number AS code, COALESCE(name, description, plant_number) AS description FROM property.plant WHERE plant_number IS NOT NULL`,
      ward: `SELECT DISTINCT ON (upper(name)) id, upper(regexp_replace(name, '[^A-Za-z0-9]+', '_', 'g')) AS code, name AS description FROM property.election_ward ORDER BY upper(name), id`,
    };
    if (!SQL[source]) throw new BadRequestException('Values can be brought in from grants, assets, plant or wards.');
    return this.tenant.withUser(council, user, async (c) => {
      const rows = (await c.query(SQL[source]).catch((e: any) => { throw new BadRequestException(`The ${source} register could not be read here: ${e.message}`); })).rows;
      let added = 0;
      for (const r of rows) {
        const n = await c.query(`INSERT INTO property.tracking_value (category_id, code, description, source, source_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (category_id, code) DO NOTHING`, [categoryId, String(r.code).slice(0, 40), String(r.description).slice(0, 200), source, r.id]);
        added += n.rowCount || 0;
      }
      return { added, found: rows.length };
    });
  }
  async rules(council: string, accountId?: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.natural_account_id AS "accountId", a.code AS "accountCode", a.name AS "accountName", r.category_id AS "categoryId", k.code AS "categoryCode", k.name AS "categoryName",
              r.requirement, r.default_value_id AS "defaultValueId", v.code AS "defaultCode"
         FROM property.account_tracking_rule r JOIN property.gl_account a ON a.id=r.natural_account_id JOIN property.tracking_category k ON k.id=r.category_id
         LEFT JOIN property.tracking_value v ON v.id=r.default_value_id
        WHERE ($1::uuid IS NULL OR r.natural_account_id=$1) ORDER BY a.code, k.sort_order`, [accountId || null]);
  }
  async saveRule(council: string, user: string | null, dto: any) {
    if (!dto.accountId || !dto.categoryId) throw new BadRequestException('Choose the natural account and the category.');
    const req = String(dto.requirement || 'OPTIONAL').toUpperCase();
    if (!['HIDDEN', 'OPTIONAL', 'REQUIRED'].includes(req)) throw new BadRequestException('A rule is hidden, optional or required.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.defaultValueId) {
        const v = (await c.query(`SELECT category_id FROM property.tracking_value WHERE id=$1`, [dto.defaultValueId])).rows[0];
        if (!v || v.category_id !== dto.categoryId) throw new BadRequestException('The default is a value of the same category.');
      }
      await c.query(`INSERT INTO property.account_tracking_rule (natural_account_id, category_id, requirement, default_value_id) VALUES ($1,$2,$3,$4)
                     ON CONFLICT (natural_account_id, category_id) DO UPDATE SET requirement=EXCLUDED.requirement, default_value_id=EXCLUDED.default_value_id`,
        [dto.accountId, dto.categoryId, req, dto.defaultValueId || null]);
      return { ok: true };
    });
  }
  async removeRule(council: string, user: string | null, id: string) {
    await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.account_tracking_rule WHERE id=$1`, [id]));
    return { removed: true };
  }
  /** What a line entry form shows for a natural account: each category to offer, required or optional, its default and its values. */
  async fieldsFor(council: string, accountId: string | null, accountCode: string | null, date?: string | null) {
    const acct = accountId ? accountId : accountCode ? (await this.tenant.query<any>(council, `SELECT id FROM property.gl_account WHERE code=$1`, [accountCode]))[0]?.id : null;
    const cats = await this.tenant.query<any>(council, `SELECT id, code, name FROM property.tracking_category WHERE is_active ORDER BY sort_order, code`);
    const rules = acct ? await this.tenant.query<any>(council, `SELECT category_id, requirement, default_value_id FROM property.account_tracking_rule WHERE natural_account_id=$1`, [acct]) : [];
    const d = date || new Date().toISOString().slice(0, 10);
    const vals = await this.tenant.query<any>(council,
      `SELECT id, category_id AS "categoryId", code, description, parent_id AS "parentId" FROM property.tracking_value
        WHERE is_active AND (valid_from IS NULL OR valid_from <= $1::date) AND (valid_to IS NULL OR valid_to >= $1::date) ORDER BY code`, [d]);
    return cats.map((k) => { const r = rules.find((x) => x.category_id === k.id);
      return { categoryId: k.id, code: k.code, name: k.name, requirement: r?.requirement || 'OPTIONAL', defaultValueId: r?.default_value_id || null, values: vals.filter((v) => v.categoryId === k.id) }; })
      .filter((f) => f.requirement !== 'HIDDEN');
  }

  /* ---- the enquiry ---------------------------------------------------------------- */
  /** Ledger lines carrying the tags asked for. `tags` is CATEGORY:VALUE,...; with
   *  mode "and" a line carries all of them, with "or" any. A value includes every
   *  value that rolls up into it. */
  async enquiry(council: string, q: any) {
    const tags = String(q.tags || '').split(',').map((t) => t.trim()).filter(Boolean).map((t) => { const [k, v] = t.split(':'); return { k: (k || '').toUpperCase(), v: v || '' }; });
    const mode = q.mode === 'or' ? 'or' : 'and';
    const valueSets: string[][] = [];
    for (const t of tags) {
      const ids = (await this.tenant.query<any>(council,
        `WITH RECURSIVE root AS (SELECT v.id FROM property.tracking_value v JOIN property.tracking_category k ON k.id=v.category_id WHERE k.code=$1 AND upper(v.code)=upper($2)),
              down AS (SELECT id FROM root UNION ALL SELECT v.id FROM property.tracking_value v JOIN down d ON v.parent_id=d.id)
         SELECT id::text FROM down`, [t.k, t.v])).map((r) => r.id);
      if (!ids.length) throw new BadRequestException(`There is no tracking value ${t.k}:${t.v}.`);
      valueSets.push(ids);
    }
    const params: any[] = [];
    const where: string[] = [`j.status <> 'draft'`];
    if (q.from) { params.push(q.from); where.push(`j.journal_date >= $${params.length}::date`); }
    if (q.to) { params.push(q.to); where.push(`j.journal_date <= $${params.length}::date`); }
    if (q.accountId) { params.push(q.accountId); where.push(`e.account_id = $${params.length}::uuid`); }
    if (valueSets.length) {
      const parts = valueSets.map((ids) => { params.push(ids); return `EXISTS (SELECT 1 FROM property.transaction_line_tracking t WHERE t.line_type='GL' AND t.line_id=e.id AND t.value_id = ANY($${params.length}::uuid[]))`; });
      where.push(`(${parts.join(mode === 'and' ? ' AND ' : ' OR ')})`);
    } else where.push(`EXISTS (SELECT 1 FROM property.transaction_line_tracking t WHERE t.line_type='GL' AND t.line_id=e.id)`);
    const rows = await this.tenant.query<any>(council,
      `SELECT e.id::text, j.journal_date::text AS date, j.journal_number AS "journalNumber", j.source, COALESCE(e.narration, j.narration) AS detail, e.debit, e.credit,
              property.gl_account_string(e.cost_centre_id, e.account_id, e.project_id, e.sub_project_id) AS "accountString", a.name AS "accountName", e.fund
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id JOIN property.gl_account a ON a.id=e.account_id
        WHERE ${where.join(' AND ')} ORDER BY j.journal_date, j.journal_number LIMIT 5000`, params);
    const tagMap = await this.tenant.withUser(council, null, (c) => trackingOf(c, 'GL', rows.map((r) => r.id)));
    const cats = (await this.tenant.query<any>(council, `SELECT code, name FROM property.tracking_category ORDER BY sort_order, code`));
    const lines = rows.map((r) => ({ ...r, debit: r2(r.debit), credit: r2(r.credit), tracking: tagMap.get(r.id) || {} }));
    /* Totals by each value of each category in the result, rolled up to the value's parents. */
    const totals: any[] = [];
    if (lines.length) {
      const parents = new Map((await this.tenant.query<any>(council, `SELECT k.code AS cat, v.code, p.code AS parent FROM property.tracking_value v JOIN property.tracking_category k ON k.id=v.category_id LEFT JOIN property.tracking_value p ON p.id=v.parent_id`)).map((x) => [`${x.cat}:${x.code}`, x.parent ? `${x.cat}:${x.parent}` : null]));
      const sum = new Map<string, { debit: number; credit: number; direct: boolean }>();
      for (const l of lines) for (const [cat, code] of Object.entries(l.tracking)) {
        let key: string | null = `${cat}:${code}`; let direct = true; const seen = new Set<string>();
        while (key && !seen.has(key)) { seen.add(key); const s = sum.get(key) || { debit: 0, credit: 0, direct }; s.debit = r2(s.debit + l.debit); s.credit = r2(s.credit + l.credit); s.direct = s.direct || direct; sum.set(key, s); key = parents.get(key) || null; direct = false; }
      }
      for (const [k, s] of sum) totals.push({ tag: k, debit: s.debit, credit: s.credit, net: r2(s.debit - s.credit), rollup: !s.direct });
      totals.sort((a, b) => a.tag.localeCompare(b.tag));
    }
    return { mode, tags: tags.map((t) => `${t.k}:${t.v}`), categories: cats, lines, totals, truncated: rows.length >= 5000 };
  }
  async enquiryCsv(council: string, q: any) {
    const r = await this.enquiry(council, q);
    const esc = (v: any) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ['Date', 'Journal', 'Source', 'Account', 'Account name', 'Detail', 'Debit', 'Credit', 'Fund', ...r.categories.map((k: any) => k.name)];
    const body = r.lines.map((l: any) => [l.date, l.journalNumber, l.source, l.accountString, l.accountName, l.detail, l.debit.toFixed(2), l.credit.toFixed(2), l.fund || '', ...r.categories.map((k: any) => l.tracking[k.code] || '')].map(esc).join(','));
    return [head.map(esc).join(','), ...body].join('\r\n') + '\r\n';
  }
}
