import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { TenantService } from '../database/tenant.service';
import { AwardEngineService } from './award-engine.service';
import { AWARD_PACK_KEYS } from './award-pack.keys';

/* =============================================================================
 * KEEPING THE AWARD CURRENT (WF-B1; migration 0434)
 *
 * The award register says which award applies, when it started, the increases
 * it sets and when it is due to be replaced. It is loaded from an award pack:
 * a JSON file BTC signs (db/award-pack.js) whenever the IRC makes or varies an
 * award. Every release carries the latest pack in apps/api/award-packs, and a
 * pack can be loaded on its own between releases. A pack whose signature does
 * not check against BTC's public key is refused.
 *
 * Loading a pack changes nobody's pay. It records the award and drafts the
 * schedule of pay rates for the next increase that has none, dated the start
 * of the first full pay period on or after the award's date, and a second
 * officer approves it on the Pay Rates screen as for any schedule. Later
 * increases are drafted one at a time, because a percentage schedule is built
 * on the approved rates before it.
 *
 * The status this service gives is the "is our award current?" answer, shown
 * on the payroll screen and watched by the reminder sweep:
 *   - an increase whose date has passed with no approved schedule (back pay);
 *   - an increase due within 60 days not yet approved;
 *   - an award within 120 days of its nominal expiry with no successor loaded;
 *   - a newer pack shipped with this release than the one loaded;
 *   - figures the pack itself says are still to come, and award rules marked
 *     to be verified.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const dmy = (d: string) => { const [y, m, dd] = d.split('-'); return `${Number(dd)} ${['January','February','March','April','May','June','July','August','September','October','November','December'][Number(m) - 1]} ${y}`; };
const iso = (v: any) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export function canonicalJson(v: any): string {
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

/** Checks a pack's Ed25519 signature against BTC's public keys. */
export function verifyAwardPack(pack: any): { ok: boolean; keyId: string | null } {
  const s = pack?.signature || {};
  const pem = AWARD_PACK_KEYS[String(s.keyId || '')];
  if (!pem || s.alg !== 'Ed25519' || !s.value) return { ok: false, keyId: s.keyId || null };
  const { signature, ...rest } = pack;
  try { return { ok: crypto.verify(null, Buffer.from(canonicalJson(rest), 'utf8'), crypto.createPublicKey(pem), Buffer.from(String(s.value), 'base64')), keyId: s.keyId }; }
  catch { return { ok: false, keyId: s.keyId }; }
}

const verCmp = (a: string, b: string) => { const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number); for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; } return 0; };

@Injectable()
export class AwardCurrencyService {
  constructor(private readonly tenant: TenantService, private readonly engine: AwardEngineService) {}

  /** The packs that came with this release. */
  static packDir() { return path.join(__dirname, '..', '..', 'award-packs'); }
  shippedPacks(): any[] {
    const dir = AwardCurrencyService.packDir();
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8');
      const pack = JSON.parse(raw);
      return { file: f, pack, sha: crypto.createHash('sha256').update(raw).digest('hex'), verified: verifyAwardPack(pack) };
    });
  }

  private checkShape(pack: any) {
    if (pack?.format !== 'lgerp-award-pack/1') throw new BadRequestException('This is not an iConciergeCRM award pack.');
    if (!pack.family || !pack.packVersion || !Array.isArray(pack.awards) || !pack.awards.length) throw new BadRequestException('The award pack is incomplete: it needs a family, a version and at least one award.');
    for (const a of pack.awards) {
      if (!a.award || !D.test(a.operativeFrom || '')) throw new BadRequestException('Every award in the pack needs a name and the date it operates from.');
      if (a.nominalExpiry && !D.test(a.nominalExpiry)) throw new BadRequestException(`${a.award}: the nominal expiry is not a date.`);
      for (const i of a.increases || []) if (!D.test(i.appliesFrom || '') || !(Number(i.percent) > 0 && Number(i.percent) < 50)) throw new BadRequestException(`${a.award}: each increase needs a date and a percentage.`);
      for (const m of a.minimums || []) if (!D.test(m.appliesFrom || '') || !m.band || !m.level || !(Number(m.weeklyRate) > 0)) throw new BadRequestException(`${a.award}: each minimum rate needs a date, a band, a level and a weekly rate.`);
      for (const x of a.allowances || []) if (!D.test(x.appliesFrom || '') || !x.clause || !x.item || (!x.pending && !(Number(x.amount) >= 0))) throw new BadRequestException(`${a.award}: each allowance needs a date, a clause, an item and an amount (or to be marked pending).`);
      for (const r of a.ruleCorrections || []) if (!D.test(r.effectiveFrom || '') || !r.code || !Number.isFinite(Number(r.value))) throw new BadRequestException(`${a.award}: each rule correction needs a date, a rule code and a value.`);
    }
  }

  /** The start of the first full pay period on or after a date: from the pay
   *  calendar when one is kept, otherwise stepped on from the last pay run,
   *  otherwise the date itself. */
  private async firstPeriodStart(c: any, date: string): Promise<string> {
    const cal = (await c.query(`SELECT min(period_start)::text AS d FROM property.pay_calendar WHERE period_start >= $1 AND period_start < ($1::date + 35)`, [date])).rows[0]?.d;
    if (cal) return cal;
    const run = (await c.query(`SELECT period_start::text AS s, period_end::text AS e FROM property.pay_run WHERE period_end >= period_start ORDER BY period_start DESC LIMIT 1`)).rows[0];
    if (run) {
      const len = daysBetween(run.s, run.e) + 1;
      if (len >= 7 && len <= 16) {
        const diff = daysBetween(run.s, date);
        const k = Math.ceil(diff / len);
        return addDays(run.s, k * len);
      }
    }
    return date;
  }

  /** A schedule of rates already covering an increase: one dated within a
   *  month on or after the increase's date. */
  private async coveringSchedule(c: any, appliesFrom: string) {
    return (await c.query(`SELECT effective_from::text AS d, status FROM property.pay_rate_schedule WHERE effective_from >= $1 AND effective_from < ($1::date + 32) ORDER BY effective_from LIMIT 1`, [appliesFrom])).rows[0] || null;
  }

  /** Preview what a pack would do, without changing anything. */
  async preview(council: string, pack: any) {
    this.checkShape(pack);
    const sig = verifyAwardPack(pack);
    const loaded = await this.tenant.query<any>(council, `SELECT award, pack_version AS "packVersion" FROM property.award_register WHERE family=$1`, [pack.family]);
    return {
      family: pack.family, packVersion: pack.packVersion, signatureOk: sig.ok, keyId: sig.keyId,
      awards: pack.awards.map((a: any) => ({ award: a.award, operativeFrom: a.operativeFrom, nominalExpiry: a.nominalExpiry || null, increases: (a.increases || []).length, minimums: (a.minimums || []).length,
        already: loaded.find((l) => l.award === a.award)?.packVersion || null })),
    };
  }

  async load(council: string, user: string | null, pack: any, source: 'release' | 'file') {
    this.checkShape(pack);
    const sig = verifyAwardPack(pack);
    if (!sig.ok) throw new BadRequestException('This award pack is not signed by BTC, or it has been changed since it was signed. It has not been loaded.');
    const sha = crypto.createHash('sha256').update(canonicalJson(pack)).digest('hex');
    const result = await this.tenant.withUser(council, user, async (c) => {
      const out: any = { awards: [], drafted: [], linked: [] };
      for (const a of pack.awards) {
        await c.query(
          `INSERT INTO property.award_register (award, family, serial, gazette_ref, made_on, operative_from, nominal_expiry, superseded_by, source, summary, pack_version, pending, loaded_by, loaded_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())
           ON CONFLICT (award) DO UPDATE SET family=EXCLUDED.family, serial=EXCLUDED.serial, gazette_ref=EXCLUDED.gazette_ref, made_on=EXCLUDED.made_on, operative_from=EXCLUDED.operative_from,
             nominal_expiry=EXCLUDED.nominal_expiry, superseded_by=EXCLUDED.superseded_by, source=EXCLUDED.source, summary=EXCLUDED.summary, pack_version=EXCLUDED.pack_version,
             pending=EXCLUDED.pending, loaded_by=EXCLUDED.loaded_by, loaded_at=now()`,
          [a.award, pack.family, a.serial || null, a.gazetteRef || null, a.madeOn || null, a.operativeFrom, a.nominalExpiry || null, a.supersededBy || null, a.source || null, a.summary || null, pack.packVersion,
           (a.pending || []).map(String), user]);
        for (const i of a.increases || []) {
          await c.query(`INSERT INTO property.award_increase (award, applies_from, percent, basis, note) VALUES ($1,$2,$3,$4,$5)
                         ON CONFLICT (award, applies_from) DO UPDATE SET percent=EXCLUDED.percent, basis=EXCLUDED.basis, note=EXCLUDED.note`,
            [a.award, i.appliesFrom, Number(i.percent), i.basis === 'date' ? 'date' : 'first_full_pay_period', i.note || null]);
        }
        await c.query(`DELETE FROM property.award_minimum WHERE award=$1`, [a.award]);
        for (const m of a.minimums || []) {
          await c.query(`INSERT INTO property.award_minimum (award, applies_from, band, level, description, weekly_rate) VALUES ($1,$2,$3,$4,$5,$6)`,
            [a.award, m.appliesFrom, String(m.band), String(m.level), m.description || null, Number(m.weeklyRate)]);
        }
        await c.query(`DELETE FROM property.award_allowance WHERE award=$1`, [a.award]);
        for (const x of a.allowances || []) {
          await c.query(`INSERT INTO property.award_allowance (award, applies_from, clause, item, amount, unit, pending) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [a.award, x.appliesFrom, String(x.clause), String(x.item), x.pending ? null : Number(x.amount), x.unit || null, !!x.pending]);
        }
        // Figures in the award engine's rules that were placeholders marked to
        // be checked are set from the award. A rule already marked verified is
        // never overwritten by a pack: a difference is reported instead.
        for (const r of a.ruleCorrections || []) {
          const cur = (await c.query(`SELECT id, award, value, (verified AND COALESCE(note,'') NOT ILIKE '%verify%') AS verified FROM property.award_rule WHERE effective_from >= $1 AND code=$2`, [r.effectiveFrom, r.code])).rows;
          for (const row of cur) {
            if (row.verified && Number(row.value) !== Number(r.value)) { (out.ruleDifferences ||= []).push({ code: r.code, effectiveFrom: r.effectiveFrom, inRules: Number(row.value), inAward: Number(r.value) }); continue; }
            if (!row.verified) {
              await c.query(`UPDATE property.award_rule SET value=$2, clause=COALESCE($3, clause), note=COALESCE($4, note), verified=true WHERE id=$1`, [row.id, Number(r.value), r.clause || null, r.note || null]);
              (out.ruleCorrected ||= []).push({ code: r.code, effectiveFrom: r.effectiveFrom, was: Number(row.value), now: Number(r.value) });
            }
          }
        }
        out.awards.push(a.award);
      }
      // Link increases already covered by a schedule the council made itself.
      const incs = (await c.query(`SELECT i.id, i.award, i.applies_from::text AS d, i.percent FROM property.award_increase i JOIN property.award_register r ON r.award=i.award WHERE r.family=$1 ORDER BY i.applies_from`, [pack.family])).rows;
      for (const i of incs) {
        const cov = await this.coveringSchedule(c, i.d);
        if (cov) { await c.query(`UPDATE property.award_increase SET schedule_date=$2 WHERE id=$1`, [i.id, cov.d]); out.linked.push({ award: i.award, appliesFrom: i.d, scheduleDate: cov.d, status: cov.status }); }
      }
      await c.query(`INSERT INTO property.award_pack_load (award, pack_version, pack_sha, key_id, signature_ok, source, result, loaded_by) VALUES ($1,$2,$3,$4,true,$5,$6,$7)`,
        [pack.family, pack.packVersion, sha, sig.keyId, source, JSON.stringify(out), user]);
      return out;
    });
    const next = await this.draftNext(council, user, pack.family).catch((e: any) => ({ error: e?.message || String(e) }));
    return { ...result, next, packVersion: pack.packVersion };
  }

  async loadShipped(council: string, user: string | null) {
    const packs = this.shippedPacks();
    if (!packs.length) throw new NotFoundException('No award pack came with this release.');
    const out: any[] = [];
    for (const p of packs) out.push(await this.load(council, user, p.pack, 'release'));
    return { loaded: out };
  }

  /** Draft the schedule for the earliest increase that has none, if every
   *  increase before it is approved. */
  async draftNext(council: string, user: string | null, family: string, opts: { allowPast?: boolean } = {}) {
    const incs = await this.tenant.query<any>(council,
      `SELECT i.id, i.award, i.applies_from::text AS d, i.percent, i.basis, i.schedule_date::text AS sd, i.included_reason, s.status
         FROM property.award_increase i JOIN property.award_register r ON r.award=i.award
         LEFT JOIN property.pay_rate_schedule s ON s.effective_from=i.schedule_date
        WHERE r.family=$1 ORDER BY i.applies_from`, [family]);
    for (const i of incs) {
      if (i.included_reason) continue;
      if (i.sd && i.status) { if (i.status === 'draft') return { waiting: true, appliesFrom: i.d, scheduleDate: i.sd }; continue; }
      const date = i.basis === 'date' ? i.d : await this.tenant.withUser(council, user, (c) => this.firstPeriodStart(c, i.d));
      // An increase whose date has already passed may already be in the
      // council's rates, typed in by hand. Drafting it again would pay it
      // twice, so payroll says which: draft it (with back pay), or record that
      // the rates already include it.
      if (date < today() && !opts.allowPast) return { decide: true, increaseId: i.id, appliesFrom: i.d, scheduleDate: date, percent: Number(i.percent) };
      await this.engine.createRateSchedule(council, user, { effectiveFrom: date, title: `${i.award}: ${Number(i.percent)}% from ${i.basis === 'date' ? dmy(i.d) : `the first full pay period on or after ${dmy(i.d)}`}`, percent: Number(i.percent) });
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.award_increase SET schedule_date=$2 WHERE id=$1`, [i.id, date]));
      return { drafted: true, appliesFrom: i.d, scheduleDate: date, percent: Number(i.percent), backPay: date < today() };
    }
    return { upToDate: true };
  }

  /** Payroll's answer for an increase that has fallen due: draft it now (back
   *  pay follows from the dated schedule), or it is already in the rates. */
  async decideIncrease(council: string, user: string | null, id: string, dto: any) {
    const [i] = await this.tenant.query<any>(council, `SELECT i.id, r.family FROM property.award_increase i JOIN property.award_register r ON r.award=i.award WHERE i.id=$1`, [id]);
    if (!i) throw new NotFoundException('That increase is not on the award register.');
    if (dto?.action === 'included') {
      const reason = String(dto.reason || '').trim();
      if (reason.length < 10) throw new BadRequestException('Say where the increase already is, for example the schedule of rates it was loaded in.');
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.award_increase SET included_reason=$2, included_by=$3 WHERE id=$1`, [id, reason, user]));
      return { id, included: true, next: await this.draftNext(council, user, i.family) };
    }
    if (dto?.action === 'draft') return this.draftNext(council, user, i.family, { allowPast: true });
    throw new BadRequestException('Choose to draft the schedule of rates, or record that the rates already include it.');
  }

  async status(council: string) {
    const t = today();
    const awards = (await this.tenant.query<any>(council,
      `SELECT award, family, serial, gazette_ref AS "gazetteRef", made_on AS "madeOn", operative_from AS "operativeFrom", nominal_expiry AS "nominalExpiry",
              superseded_by AS "supersededBy", source, summary, pack_version AS "packVersion", pending, loaded_at AS "loadedAt"
         FROM property.award_register ORDER BY family, operative_from`)).map((a: any) => ({ ...a, madeOn: iso(a.madeOn), operativeFrom: iso(a.operativeFrom), nominalExpiry: iso(a.nominalExpiry) }));
    const increases = (await this.tenant.query<any>(council,
      `SELECT i.id, i.award, i.applies_from AS "appliesFrom", i.percent, i.basis, i.schedule_date AS "scheduleDate", i.note, s.status AS "scheduleStatus", i.included_reason AS "includedReason"
         FROM property.award_increase i LEFT JOIN property.pay_rate_schedule s ON s.effective_from=i.schedule_date ORDER BY i.applies_from`))
      .map((i: any) => ({ ...i, appliesFrom: iso(i.appliesFrom), scheduleDate: iso(i.scheduleDate), percent: Number(i.percent) }));
    const minimums = (await this.tenant.query<any>(council, `SELECT award, applies_from AS "appliesFrom", band, level, description, weekly_rate AS "weeklyRate" FROM property.award_minimum ORDER BY award, applies_from, band, level`))
      .map((m: any) => ({ ...m, appliesFrom: iso(m.appliesFrom), weeklyRate: Number(m.weeklyRate) }));
    const allowances = (await this.tenant.query<any>(council, `SELECT award, applies_from AS "appliesFrom", clause, item, amount, unit, pending FROM property.award_allowance ORDER BY award, applies_from, clause, item`))
      .map((x: any) => ({ ...x, appliesFrom: iso(x.appliesFrom), amount: x.amount == null ? null : Number(x.amount) }));
    const loads = await this.tenant.query<any>(council,
      `SELECT l.award AS family, l.pack_version AS "packVersion", l.source, l.signature_ok AS "signatureOk", l.loaded_at AS "loadedAt", u.display_name AS "loadedBy"
         FROM property.award_pack_load l LEFT JOIN platform.app_user u ON u.id=l.loaded_by ORDER BY l.loaded_at DESC LIMIT 20`);
    const unverified = (await this.tenant.query<any>(council,
      `SELECT award, effective_from::text AS "effectiveFrom", code, label FROM property.award_rule WHERE (NOT verified OR COALESCE(note,'') ILIKE '%verify%') AND effective_from = (SELECT max(effective_from) FROM property.award_rule WHERE effective_from <= current_date) ORDER BY sort_order`));

    const issues: Array<{ level: 'error' | 'warning' | 'info'; code: string; text: string }> = [];
    const shipped = this.shippedPacks();
    for (const p of shipped) {
      const loadedVer = loads.find((l) => l.family === p.pack.family)?.packVersion;
      if (!p.verified.ok) issues.push({ level: 'error', code: 'pack_unsigned', text: `The award pack ${p.file} that came with this release does not check against BTC's key. Do not load it; contact BTC.` });
      else if (!loadedVer) issues.push({ level: 'warning', code: 'pack_not_loaded', text: `The ${p.pack.family} pack (version ${p.pack.packVersion}) came with this release and has not been loaded. Load it to record the award and its increases.` });
      else if (verCmp(p.pack.packVersion, loadedVer) > 0) issues.push({ level: 'warning', code: 'pack_newer', text: `A newer ${p.pack.family} pack (version ${p.pack.packVersion}) came with this release; version ${loadedVer} is loaded. Load the new one.` });
    }
    if (!awards.length && !shipped.length) issues.push({ level: 'warning', code: 'no_award', text: 'No award is recorded. Load the award pack from BTC.' });

    const families = Array.from(new Set(awards.map((a) => a.family)));
    const current: any[] = [];
    for (const f of families) {
      const inForce = awards.filter((a) => a.family === f && a.operativeFrom <= t).sort((a, b) => (a.operativeFrom < b.operativeFrom ? 1 : -1))[0];
      if (!inForce) continue;
      current.push(inForce);
      const successor = awards.find((a) => a.family === f && a.operativeFrom > inForce.operativeFrom);
      if (inForce.nominalExpiry && !successor) {
        const left = daysBetween(t, inForce.nominalExpiry);
        if (left < 0) issues.push({ level: 'warning', code: 'award_expired', text: `${inForce.award} passed its nominal expiry on ${dmy(inForce.nominalExpiry)}. It still applies until it is replaced, but check whether the IRC has made a new award and load it.` });
        else if (left <= 120) issues.push({ level: 'warning', code: 'award_expiring', text: `${inForce.award} reaches its nominal expiry on ${dmy(inForce.nominalExpiry)}, in ${left} days. A new award is due; BTC will send the pack when the IRC makes it.` });
      }
      for (const p of inForce.pending || []) issues.push({ level: 'warning', code: 'figures_pending', text: `${inForce.award}: ${p}` });
      for (const i of increases.filter((x) => awards.find((a) => a.award === x.award)?.family === f)) {
        const due = i.scheduleDate || i.appliesFrom;
        const label = `The ${i.percent}% increase under ${i.award} from ${i.basis === 'date' ? dmy(i.appliesFrom) : `the first full pay period on or after ${dmy(i.appliesFrom)}`}`;
        if (i.scheduleStatus === 'approved' || i.scheduleStatus === 'applied' || i.includedReason) continue;
        if (due < t) issues.push({ level: 'error', code: 'increase_overdue', text: `${label} has fallen due ${i.scheduleStatus === 'draft' ? `and its schedule of rates is waiting for a second officer to approve it` : 'and no schedule of rates has been loaded'}. Back pay is owed from ${dmy(due)}.` });
        else if (daysBetween(t, due) <= 60) issues.push({ level: 'warning', code: 'increase_due', text: `${label} falls due in ${daysBetween(t, due)} days${i.scheduleStatus === 'draft' ? '; its schedule of rates is waiting for a second officer to approve it' : '; draft its schedule of rates'}.` });
      }
    }
    for (const r of unverified) issues.push({ level: 'warning', code: 'rule_unverified', text: `${r.label} (${r.award}, from ${dmy(r.effectiveFrom)}) is marked to be checked against the award's Table 2.` });
    const order = { error: 0, warning: 1, info: 2 } as const;
    issues.sort((a, b) => order[a.level] - order[b.level]);
    return {
      current: current.map((a) => a.award), awards, increases, minimums, allowances, loads,
      shipped: shipped.map((p) => ({ file: p.file, family: p.pack.family, packVersion: p.pack.packVersion, signatureOk: p.verified.ok })),
      issues, isCurrent: !issues.some((i) => i.level === 'error'),
    };
  }

  /** For the reminder sweep: the problems worth telling payroll about. */
  async problems(council: string) {
    const s = await this.status(council);
    return s.issues.filter((i) => i.level !== 'info');
  }
}
