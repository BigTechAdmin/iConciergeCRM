import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { ContributionsService } from './contributions.service';
import { DcAgreementsService } from './dc-agreements.service';
import { round2, ymd, todayYmd, isUuid, isYmd, parseCsv, toCsv, addDays, indexFactorBetween } from './dc-common';

/* =============================================================================
 * TECHNOLOGYONE (BTC-SPEC-DC-01: DC-09, DC-10, DC-11, DC-12).
 *
 * Most NSW councils that would buy this run TechnologyOne for finance, property
 * and rating, and development applications. Contributions sit across all three,
 * and a register that cannot talk to them is a second set of books.
 *
 * THE INTERFACE STYLE IS THE COUNCIL'S. Some grant API access (Ci Anywhere or
 * OneCouncil), some will only exchange files on a schedule, some do both. Every
 * feed here is a FILE first: a CSV with a header row, read by one parser and
 * applied by one importer. The API path fetches the same rows as JSON from the
 * endpoint the council configures and hands them to the same importer, so there
 * is exactly one place where a TechnologyOne row becomes an iConciergeCRM fact,
 * and the file always works where the API is not granted.
 *
 * THE API CREDENTIAL IS NEVER STORED HERE. The settings hold the NAME of an
 * environment variable on the server; the token is read from the environment at
 * the moment of the call and is in no table, backup or export.
 *
 * THE FEEDS:
 *   receipts      taken at the TechnologyOne cashier or by BPAY, matched to a levy
 *                 or an obligation on the payment reference, and receipted here
 *   properties    properties and land parcels with the council's own keys, and
 *                 the parent parcel each child came from on subdivision
 *   applications  development applications and modifications
 *   conditions    consent conditions; those that impose a contribution propose a
 *                 levy for an officer to review
 *   events        construction, occupation and subdivision certificates, which
 *                 set when a levy and an agreement obligation fall due
 *   ledger        TechnologyOne ledger lines on each plan's restricted reserve
 *   balances      the reserve balances at a date
 *
 * AND ONE EXPORT BACK: contributions income, receipts, refunds, waivers, interest
 * and expenditure as journal lines, coded by plan, account and project.
 * ===========================================================================*/

const FEEDS = ['receipts', 'properties', 'applications', 'conditions', 'events', 'ledger', 'balances'] as const;
type Feed = typeof FEEDS[number];
const EVENT_TYPE: Record<string, string> = {
  cc: 'construction_certificate', construction_certificate: 'construction_certificate', construction: 'construction_certificate',
  oc: 'occupation_certificate', occupation_certificate: 'occupation_certificate', occupation: 'occupation_certificate',
  sc: 'subdivision_certificate', subdivision_certificate: 'subdivision_certificate', subdivision: 'subdivision_certificate',
};
/** The columns each file must carry. Anything else in the file is ignored. */
export const FEED_COLUMNS: Record<Feed, string[]> = {
  receipts: ['receipt_number', 'receipt_date', 'amount', 'reference'],
  properties: ['property_key', 'parcel_key'],
  applications: ['application_number'],
  conditions: ['application_number', 'condition_number', 'condition_text'],
  events: ['application_number', 'event_type', 'event_date'],
  ledger: ['account_code', 'txn_date', 'amount', 't1_journal'],
  balances: ['account_code', 'as_at', 'balance'],
};

@Injectable()
export class DcT1Service {
  constructor(
    private readonly tenant: TenantService,
    private readonly contrib: ContributionsService,
    private readonly agreements: DcAgreementsService,
  ) {}

  private q<T = any>(council: string, sql: string, p: any[] = []) { return this.tenant.query<T>(council, sql, p); }

  // ---- settings ---------------------------------------------------------------
  async settings(council: string) {
    const [s] = await this.q<any>(council,
      `SELECT interface_style AS "interfaceStyle", api_base_url AS "apiBaseUrl", api_token_env AS "apiTokenEnv",
              cash_account_code AS "cashAccountCode", interest_account_code AS "interestAccountCode",
              expenditure_debit_account AS "expenditureDebitAccount", receipt_match_tolerance AS "receiptMatchTolerance",
              trigger_due_days AS "triggerDueDays", notes
         FROM property.contribution_t1_settings WHERE id=1`);
    const env = s?.apiTokenEnv || 'T1_API_TOKEN';
    return { ...s, receiptMatchTolerance: Number(s?.receiptMatchTolerance || 0), tokenPresent: !!process.env[env], feeds: FEED_COLUMNS };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    const style = String(dto?.interfaceStyle || 'file');
    if (!['file', 'api', 'both'].includes(style)) throw new BadRequestException('The interface is by file, by API, or both.');
    const url = String(dto?.apiBaseUrl || '').trim();
    if (style !== 'file' && !/^https:\/\/[^\s]+$/i.test(url)) throw new BadRequestException('An API interface needs the https address of the TechnologyOne endpoint.');
    const env = String(dto?.apiTokenEnv || 'T1_API_TOKEN').trim();
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(env)) throw new BadRequestException('The token is named by an environment variable in capitals, like T1_API_TOKEN.');
    const tol = Number(dto?.receiptMatchTolerance ?? 0);
    if (!(tol >= 0 && tol <= 100)) throw new BadRequestException('The receipt tolerance is between $0 and $100.');
    const days = Number(dto?.triggerDueDays ?? 0);
    if (!(days >= 0 && days <= 365)) throw new BadRequestException('Days after a certificate are between 0 and 365.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.contribution_t1_settings SET interface_style=$1, api_base_url=$2, api_token_env=$3,
              cash_account_code=COALESCE(NULLIF($4,''),cash_account_code), interest_account_code=COALESCE(NULLIF($5,''),interest_account_code),
              expenditure_debit_account=COALESCE(NULLIF($6,''),expenditure_debit_account), receipt_match_tolerance=$7, trigger_due_days=$8, notes=$9, updated_at=now()
        WHERE id=1`, [style, url || null, env, String(dto?.cashAccountCode || ''), String(dto?.interestAccountCode || ''),
        String(dto?.expenditureDebitAccount || ''), tol, days, dto?.notes || null]));
    return this.settings(council);
  }

  // ---- importing ----------------------------------------------------------------
  /** Read a file from TechnologyOne and apply it. */
  async importFile(council: string, user: string | null, officerName: string | null, feed: string, dto: any) {
    if (!(FEEDS as readonly string[]).includes(feed)) throw new NotFoundException('There is no TechnologyOne feed by that name.');
    const text = dto?.contentBase64 ? Buffer.from(String(dto.contentBase64), 'base64').toString('utf8') : String(dto?.content || '');
    if (!text.trim()) throw new BadRequestException('The file was empty.');
    const rows = parseCsv(text);
    return this.apply(council, user, officerName, feed as Feed, rows, { channel: 'file', fileName: dto?.fileName || `${feed}.csv`, sha: createHash('sha256').update(text).digest('hex') });
  }

  /** Fetch a feed from the TechnologyOne API the council configured, and apply it
   *  through the same importer a file goes through. */
  async pull(council: string, user: string | null, officerName: string | null, feed: string, dto: any) {
    if (!(FEEDS as readonly string[]).includes(feed)) throw new NotFoundException('There is no TechnologyOne feed by that name.');
    const s = await this.settings(council);
    if (s.interfaceStyle === 'file') throw new BadRequestException('This council exchanges files with TechnologyOne rather than using its API. Import the file instead, or change the interface in the TechnologyOne settings.');
    const token = process.env[s.apiTokenEnv || 'T1_API_TOKEN'];
    if (!token) throw new BadRequestException(`The TechnologyOne API token is not set on the server (environment variable ${s.apiTokenEnv}). Ask whoever looks after the server to set it, or import the file instead.`);
    const qs = new URLSearchParams();
    if (isYmd(dto?.from)) qs.set('from', dto.from);
    if (isYmd(dto?.to)) qs.set('to', dto.to);
    const url = `${String(s.apiBaseUrl).replace(/\/+$/, '')}/contributions/${feed}${qs.toString() ? `?${qs}` : ''}`;
    let rows: any[];
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: ctl.signal }).finally(() => clearTimeout(t));
      if (!res.ok) throw new Error(`TechnologyOne answered ${res.status}`);
      const body: any = await res.json();
      rows = Array.isArray(body) ? body : Array.isArray(body?.rows) ? body.rows : [];
    } catch (e: any) {
      throw new BadRequestException(`TechnologyOne could not be reached for ${feed} (${e?.message || e}). Nothing was imported. The file import still works.`);
    }
    const norm = rows.map((r) => Object.fromEntries(Object.entries(r || {}).map(([k, v]) => [String(k).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'), v == null ? '' : String(v).trim()])));
    return this.apply(council, user, officerName, feed as Feed, norm, { channel: 'api', fileName: url, sha: createHash('sha256').update(JSON.stringify(norm)).digest('hex') });
  }

  private async apply(council: string, user: string | null, officerName: string | null, feed: Feed, rows: Array<Record<string, string>>, meta: { channel: string; fileName: string; sha: string }) {
    if (!rows.length) throw new BadRequestException('The file has a heading row and nothing under it.');
    const missing = FEED_COLUMNS[feed].filter((c) => !(c in rows[0]));
    if (missing.length) throw new BadRequestException(`The ${feed} file is missing ${missing.length === 1 ? 'the column' : 'the columns'} ${missing.join(', ')}. The first row must name the columns.`);
    const importId = (await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.contribution_t1_import (feed, channel, file_name, sha256, rows_read, run_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [feed, meta.channel, String(meta.fileName).slice(0, 300), meta.sha, rows.length, isUuid(user) ? user : null]))).rows[0].id as string;
    const problems: Array<{ row: number; message: string }> = [];
    let applied = 0; let skipped = 0; // skipped = recognised but deliberately not applied
    const results: any[] = [];
    for (let i = 0; i < rows.length; i++) {
      try {
        const r = await (this as any)[`row_${feed}`](council, user, officerName, rows[i], importId);
        if (r?.skipped) { skipped++; if (r.reason) problems.push({ row: i + 2, message: r.reason }); } else applied++;
        if (r) results.push({ row: i + 2, ...r });
      } catch (e: any) {
        problems.push({ row: i + 2, message: e?.response?.message || e?.message || String(e) });
      }
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.contribution_t1_import SET rows_applied=$2, rows_skipped=$3, problems=$4 WHERE id=$1`,
      [importId, applied, rows.length - applied, JSON.stringify(problems.slice(0, 500))]));
    return { importId, feed, channel: meta.channel, rowsRead: rows.length, applied, skipped, problems, results: results.slice(0, 200) };
  }

  imports(council: string) {
    return this.q(council, `SELECT i.id, i.feed, i.channel, i.file_name AS "fileName", i.rows_read AS "rowsRead", i.rows_applied AS "rowsApplied",
                                   i.rows_skipped AS "rowsSkipped", jsonb_array_length(i.problems) AS problems, i.run_at AS "runAt", u.display_name AS "runBy"
                              FROM property.contribution_t1_import i LEFT JOIN platform.app_user u ON u.id=i.run_by ORDER BY i.run_at DESC LIMIT 200`);
  }
  async importDetail(council: string, id: string) {
    const [i] = await this.q<any>(council, `SELECT * FROM property.contribution_t1_import WHERE id=$1`, [id]);
    if (!i) throw new NotFoundException('That import does not exist.');
    return i;
  }

  // ---- receipts (DC-09) ----------------------------------------------------------
  private async row_receipts(council: string, user: string | null, officerName: string | null, r: any, importId: string) {
    const num = String(r.receipt_number || '').trim();
    if (!num) throw new BadRequestException('A receipt has no receipt number.');
    if (!isYmd(r.receipt_date)) throw new BadRequestException(`Receipt ${num} has no date written as YYYY-MM-DD.`);
    const amount = round2(r.amount);
    if (!(amount > 0)) throw new BadRequestException(`Receipt ${num} has no amount.`);
    const exists = (await this.q(council, `SELECT 1 FROM property.contribution_t1_receipt WHERE receipt_number=$1`, [num])).length;
    if (exists) return { skipped: true, reason: `Receipt ${num} was imported before and is left as it is.` };
    const id = (await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.contribution_t1_receipt (import_id, receipt_number, receipt_date, amount, pay_reference, channel)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [importId, num, r.receipt_date, amount, String(r.reference || '').trim() || null, r.channel || null]))).rows[0].id;
    return { receiptNumber: num, ...(await this.matchReceipt(council, user, officerName, id, {})) };
  }

  /**
   * Match a TechnologyOne receipt to what it pays, and receipt it here.
   *
   * By the payment reference unless an officer names the levy or the obligation.
   * The amount has to agree with what is payable on the receipt date, indexed, to
   * within the council's tolerance; a receipt that does not is left as an
   * exception for an officer rather than receipted at the wrong figure.
   */
  async matchReceipt(council: string, user: string | null, officerName: string | null, receiptId: string, dto: any) {
    const [rc] = await this.q<any>(council, `SELECT * FROM property.contribution_t1_receipt WHERE id=$1`, [receiptId]);
    if (!rc) throw new NotFoundException('That TechnologyOne receipt does not exist.');
    if (rc.status === 'matched') throw new BadRequestException('That receipt is already matched.');
    const tol = Number((await this.settings(council)).receiptMatchTolerance || 0);
    const ref = String(rc.pay_reference || '').trim();
    const date = ymd(rc.receipt_date);
    const exception = async (note: string) => {
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.contribution_t1_receipt SET status='exception', note=$2 WHERE id=$1`, [receiptId, note]));
      return { status: 'exception', note };
    };
    let levy: any = null; let obl: any = null;
    if (isUuid(dto?.levyId)) levy = (await this.q<any>(council, `SELECT id, status, levy_number FROM property.contribution_levy WHERE id=$1`, [dto.levyId]))[0];
    else if (isUuid(dto?.obligationId)) obl = (await this.q<any>(council, `SELECT id, status, reference FROM property.planning_agreement_obligation WHERE id=$1`, [dto.obligationId]))[0];
    else if (ref) {
      levy = (await this.q<any>(council, `SELECT id, status, levy_number FROM property.contribution_levy WHERE upper(pay_reference)=upper($1) OR upper(levy_number)=upper($1) LIMIT 1`, [ref]))[0];
      if (!levy) obl = (await this.q<any>(council, `SELECT id, status, reference FROM property.planning_agreement_obligation WHERE upper(pay_reference)=upper($1) OR upper(reference)=upper($1) LIMIT 1`, [ref]))[0];
    }
    if (!levy && !obl) return exception(ref ? `No levy or obligation carries the reference ${ref}.` : 'The receipt has no payment reference.');
    if (levy) {
      if (levy.status !== 'outstanding') return exception(`Levy ${levy.levy_number} is ${levy.status}, so the receipt was not applied a second time.`);
      const pay = await this.contrib.currentPayable(council, levy.id, date);
      if (Math.abs(pay.payable - Number(rc.amount)) > tol + 0.001) {
        return exception(`The receipt is $${Number(rc.amount).toFixed(2)} and levy ${levy.levy_number} is $${pay.payable.toFixed(2)} payable on ${date}.`);
      }
      await this.contrib.payLevy(council, user, levy.id, { paidDate: date });
      await this.tenant.withUser(council, user, async (c) => {
        await c.query(`UPDATE property.contribution_levy SET t1_receipt_number=$2 WHERE id=$1`, [levy.id, rc.receipt_number]);
        await c.query(`UPDATE property.contribution_t1_receipt SET status='matched', levy_id=$2, matched_at=now(), note=NULL WHERE id=$1`, [receiptId, levy.id]);
      });
      return { status: 'matched', levyId: levy.id, levyNumber: levy.levy_number };
    }
    if (['paid', 'waived'].includes(obl.status)) return exception(`Obligation ${obl.reference} is ${obl.status}, so the receipt was not applied.`);
    await this.tenant.withUser(council, user, async (c) => {
      await this.agreements.receiptObligation(council, user, obl.id, { amount: Number(rc.amount), paidDate: date, t1ReceiptNumber: rc.receipt_number }, c);
      await c.query(`UPDATE property.contribution_t1_receipt SET status='matched', obligation_id=$2, matched_at=now(), note=NULL WHERE id=$1`, [receiptId, obl.id]);
    });
    return { status: 'matched', obligationId: obl.id, obligationReference: obl.reference };
  }

  async ignoreReceipt(council: string, user: string | null, receiptId: string, dto: any) {
    const note = String(dto?.note || '').trim();
    if (!note) throw new BadRequestException('Say why the receipt is not a contribution.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.contribution_t1_receipt SET status='ignored', note=$2 WHERE id=$1 AND status<>'matched' RETURNING id`, [receiptId, note]);
      if (!r.rowCount) throw new BadRequestException('Only a receipt that is not matched can be set aside.');
      return { id: receiptId, status: 'ignored' };
    });
  }

  receipts(council: string, f: any = {}) {
    const p: any[] = []; const w: string[] = [];
    if (f.status) { p.push(f.status); w.push(`r.status=$${p.length}`); }
    return this.q(council,
      `SELECT r.id, r.receipt_number AS "receiptNumber", r.receipt_date AS "receiptDate", r.amount, r.pay_reference AS "payReference", r.channel,
              r.status, r.note, l.levy_number AS "levyNumber", o.reference AS "obligationReference", r.matched_at AS "matchedAt"
         FROM property.contribution_t1_receipt r LEFT JOIN property.contribution_levy l ON l.id=r.levy_id
         LEFT JOIN property.planning_agreement_obligation o ON o.id=r.obligation_id
        ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY r.receipt_date DESC, r.receipt_number DESC LIMIT 1000`, p);
  }

  // ---- properties and parcels (DC-10) ------------------------------------------
  private async row_properties(council: string, user: string | null, _o: string | null, r: any, importId: string) {
    const pkey = String(r.property_key || '').trim(); const ckey = String(r.parcel_key || '').trim();
    if (!pkey || !ckey) throw new BadRequestException('A property row needs the property key and the parcel key.');
    return this.tenant.withUser(council, user, async (c) => {
      const lot = String(r.lot || '').trim(); const section = String(r.section || '').trim(); const plan = String(r.plan || '').trim();
      const address = String(r.address || '').trim();
      /* THE PROPERTY, by the council's key first and the address second. */
      let propertyId = (await c.query(
        `SELECT id FROM property.property WHERE custom_data->>'t1_property_key'=$1 OR rate_assessment_number=$1 OR property_number=$1 LIMIT 1`, [pkey])).rows[0]?.id || null;
      if (!propertyId && address) propertyId = (await c.query(`SELECT id FROM property.property WHERE formatted_address ILIKE $1 LIMIT 1`, [address])).rows[0]?.id || null;
      if (propertyId) await c.query(`UPDATE property.property SET custom_data = custom_data || jsonb_build_object('t1_property_key', $2::text) WHERE id=$1 AND COALESCE(custom_data->>'t1_property_key','') <> $2`, [propertyId, pkey]);
      /* THE PARCEL, by its title; made when it is not on the register yet, which is
         exactly the case for the new lots of a subdivision. */
      let parcelId: string | null = null;
      if (lot && plan) {
        parcelId = (await c.query(
          `SELECT id FROM property.parcel WHERE title_fields->>'lot'=$1 AND regexp_replace(title_fields->>'plan','[^0-9]','','g') = regexp_replace($2,'[^0-9]','','g')
             AND ($3 = '' OR COALESCE(title_fields->>'section','') = $3) LIMIT 1`, [lot, plan, section])).rows[0]?.id || null;
        if (!parcelId) {
          const code = /^SP/i.test(plan) ? 'SP' : 'DP';
          const tt = (await c.query(`SELECT id FROM property.title_type WHERE code=$1`, [code])).rows[0] || (await c.query(`SELECT id FROM property.title_type WHERE code='DP'`)).rows[0];
          const num = (await c.query(`SELECT meta.next_sequence_value('PARCEL_NUMBER') AS v`)).rows[0].v;
          const fields: any = { lot, plan: plan.replace(/^(DP|SP)\s*/i, '') };
          if (section) fields.section = section;
          parcelId = (await c.query(`INSERT INTO property.parcel (parcel_number, title_type_id, title_fields, jurisdiction, custom_data, created_by, updated_by)
                                     VALUES ($1,$2,$3,'NSW',$4,$5,$5) RETURNING id`,
            [num, tt?.id || null, JSON.stringify(fields), JSON.stringify({ t1_parcel_key: ckey }), user])).rows[0].id;
        }
        if (propertyId) await c.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship) VALUES ($1,$2,'primary') ON CONFLICT DO NOTHING`, [propertyId, parcelId]);
      }
      await c.query(
        `INSERT INTO property.contribution_t1_property (t1_property_key, t1_parcel_key, address, lot, section, plan_label, parent_parcel_key, owner_key, status, property_id, parcel_id, import_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE(NULLIF($9,''),'active'),$10,$11,$12)
         ON CONFLICT (t1_parcel_key) DO UPDATE SET t1_property_key=EXCLUDED.t1_property_key, address=EXCLUDED.address, lot=EXCLUDED.lot, section=EXCLUDED.section,
           plan_label=EXCLUDED.plan_label, parent_parcel_key=EXCLUDED.parent_parcel_key, owner_key=EXCLUDED.owner_key, status=EXCLUDED.status,
           property_id=COALESCE(EXCLUDED.property_id, property.contribution_t1_property.property_id),
           parcel_id=COALESCE(EXCLUDED.parcel_id, property.contribution_t1_property.parcel_id), import_id=EXCLUDED.import_id`,
        [pkey, ckey, address || null, lot || null, section || null, plan || null, String(r.parent_parcel_key || '').trim() || null,
         String(r.owner_key || '').trim() || null, String(r.status || ''), propertyId, parcelId, importId]);
      /* SUBDIVISION: the parent parcel this one came from. */
      const parentKey = String(r.parent_parcel_key || '').trim();
      let lineage = false;
      if (parentKey && parcelId) {
        const parent = (await c.query(`SELECT parcel_id FROM property.contribution_t1_property WHERE t1_parcel_key=$1`, [parentKey])).rows[0]?.parcel_id;
        if (parent && parent !== parcelId) {
          await c.query(`INSERT INTO property.contribution_parcel_lineage (parent_parcel_id, child_parcel_id, registered_on, plan_number, source)
                         VALUES ($1,$2,$3,$4,'t1') ON CONFLICT DO NOTHING`, [parent, parcelId, isYmd(r.registered_on) ? r.registered_on : null, plan || null]);
          lineage = true;
        }
      }
      return { propertyKey: pkey, parcelKey: ckey, propertyId, parcelId, lineage };
    });
  }

  /** Find a property the way an officer asks for it: by address, or by lot and
   *  plan ("Lot 12 DP 758394", "12/758394"). */
  async searchProperty(council: string, text: string) {
    const s = String(text || '').trim();
    if (s.length < 2) return [];
    const m = /(?:lot\s*)?(\d+[A-Z]?)\s*(?:\/|\s)\s*(?:(\d+)\s*\/\s*)?(?:dp|sp)?\s*(\d{3,})/i.exec(s);
    const lot = m?.[1] || null; const section = m?.[2] || null; const plan = m?.[3] || null;
    const rows = await this.q<any>(council,
      `SELECT DISTINCT ON (COALESCE(t.t1_parcel_key, pc.id::text))
              t.t1_property_key AS "t1PropertyKey", t.t1_parcel_key AS "t1ParcelKey", COALESCE(t.address, pp.formatted_address) AS address,
              COALESCE(t.lot, pc.title_fields->>'lot') AS lot, COALESCE(t.section, pc.title_fields->>'section') AS section,
              COALESCE(t.plan_label, pc.title_fields->>'plan') AS plan, t.owner_key AS "ownerKey",
              COALESCE(t.property_id, pp.id) AS "propertyId", COALESCE(t.parcel_id, pc.id) AS "parcelId", pc.formatted_title AS "parcelTitle",
              pp.property_number AS "propertyNumber"
         FROM property.parcel pc
         LEFT JOIN property.property_parcel x ON x.parcel_id=pc.id
         LEFT JOIN property.property pp ON pp.id=x.property_id
         LEFT JOIN property.contribution_t1_property t ON t.parcel_id=pc.id
        WHERE pp.formatted_address ILIKE $1 OR t.address ILIKE $1 OR t.t1_property_key=$2 OR t.t1_parcel_key=$2 OR pc.formatted_title ILIKE $1
           OR ($3::text IS NOT NULL AND pc.title_fields->>'lot'=$3 AND regexp_replace(pc.title_fields->>'plan','[^0-9]','','g')=$5
               AND ($4::text IS NULL OR COALESCE(pc.title_fields->>'section','')=$4))
        LIMIT 50`, [`%${s}%`, s, lot, section, plan]);
    for (const r of rows) {
      if (!r.parcelId) continue;
      r.parents = await this.q(council, `SELECT p.id, p.formatted_title AS title FROM property.contribution_parcel_lineage l JOIN property.parcel p ON p.id=l.parent_parcel_id WHERE l.child_parcel_id=$1`, [r.parcelId]);
      r.children = await this.q(council, `SELECT p.id, p.formatted_title AS title FROM property.contribution_parcel_lineage l JOIN property.parcel p ON p.id=l.child_parcel_id WHERE l.parent_parcel_id=$1 ORDER BY p.formatted_title`, [r.parcelId]);
    }
    return rows;
  }

  async addLineage(council: string, user: string | null, dto: any) {
    const parent = isUuid(dto?.parentParcelId) ? dto.parentParcelId : null;
    const children: string[] = Array.isArray(dto?.childParcelIds) ? dto.childParcelIds.filter(isUuid) : isUuid(dto?.childParcelId) ? [dto.childParcelId] : [];
    if (!parent || !children.length) throw new BadRequestException('Choose the parent parcel and at least one child parcel.');
    return this.tenant.withUser(council, user, async (c) => {
      for (const ch of children) {
        if (ch === parent) throw new BadRequestException('A parcel cannot be its own parent.');
        await c.query(`INSERT INTO property.contribution_parcel_lineage (parent_parcel_id, child_parcel_id, registered_on, plan_number)
                       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [parent, ch, isYmd(dto?.registeredOn) ? dto.registeredOn : null, dto?.planNumber || null]);
      }
      return { parentParcelId: parent, children: children.length };
    });
  }

  /** Every levy and agreement that sits on a parcel, including those raised on
   *  the land it was subdivided from. A contribution follows the land. */
  async forParcel(council: string, parcelId: string) {
    if (!isUuid(parcelId)) throw new NotFoundException('That parcel does not exist.');
    const [pc] = await this.q<any>(council, `SELECT id, formatted_title AS title FROM property.parcel WHERE id=$1`, [parcelId]);
    if (!pc) throw new NotFoundException('That parcel does not exist.');
    const levies = await this.q<any>(council,
      `SELECT l.id, l.levy_number AS "levyNumber", l.description, l.amount, l.status, l.due_date AS "dueDate", pl.code AS "planCode",
              a.application_number AS "applicationNumber", anc.depth, src.formatted_title AS "onParcel"
         FROM property.contribution_parcel_ancestry($1) anc
         JOIN property.contribution_levy l ON l.parcel_id=anc.parcel_id
         JOIN property.contribution_plan pl ON pl.id=l.plan_id
         JOIN property.parcel src ON src.id=anc.parcel_id
         LEFT JOIN property.da_application a ON a.id=l.application_id
        ORDER BY anc.depth, l.levied_date`, [parcelId]);
    const agreements = await this.q<any>(council,
      `SELECT DISTINCT a.id, a.reference, a.title, a.status, src.formatted_title AS "onParcel", anc.depth
         FROM property.contribution_parcel_ancestry($1) anc
         JOIN property.planning_agreement_land x ON x.parcel_id=anc.parcel_id
         JOIN property.planning_agreement a ON a.id=x.agreement_id
         JOIN property.parcel src ON src.id=anc.parcel_id ORDER BY anc.depth, a.reference`, [parcelId]);
    return {
      parcel: pc,
      levies: levies.map((l) => ({ ...l, amount: round2(l.amount), inherited: Number(l.depth) > 0 })),
      agreements: agreements.map((a) => ({ ...a, inherited: Number(a.depth) > 0 })),
    };
  }

  // ---- applications, conditions and certificates (DC-11) -----------------------
  private async row_applications(council: string, user: string | null, _o: string | null, r: any) {
    const num = String(r.application_number || '').trim();
    if (!num) throw new BadRequestException('An application row has no application number.');
    return this.tenant.withUser(council, user, async (c) => {
      const det = String(r.determination || '').trim().toLowerCase() || null;
      const statusCode = det === 'approved' ? 'approved' : det === 'refused' ? 'refused' : det === 'withdrawn' ? 'withdrawn' : det === 'deferred' ? 'deferred' : 'lodged';
      const statusId = (await c.query(`SELECT id FROM property.da_status WHERE code=$1`, [statusCode])).rows[0]?.id || null;
      const propertyId = r.property_key
        ? (await c.query(`SELECT property_id AS id FROM property.contribution_t1_property WHERE t1_property_key=$1 AND property_id IS NOT NULL LIMIT 1`, [r.property_key])).rows[0]?.id
          || (await c.query(`SELECT id FROM property.property WHERE custom_data->>'t1_property_key'=$1 OR property_number=$1 OR rate_assessment_number=$1 LIMIT 1`, [r.property_key])).rows[0]?.id || null
        : null;
      const parentId = r.parent_application_number
        ? (await c.query(`SELECT id FROM property.da_application WHERE application_number=$1`, [r.parent_application_number])).rows[0]?.id || null : null;
      const num0 = (v: any) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
      const [ex] = (await c.query(`SELECT id FROM property.da_application WHERE application_number=$1`, [num])).rows;
      if (ex) {
        await c.query(
          `UPDATE property.da_application SET description=COALESCE(NULLIF($2,''),description), estimated_cost=COALESCE($3,estimated_cost),
                  number_of_dwellings=COALESCE($4,number_of_dwellings), number_of_lots=COALESCE($5,number_of_lots),
                  determination=COALESCE($6,determination), determination_date=COALESCE($7::date,determination_date),
                  consent_date=COALESCE($7::date,consent_date), status_id=COALESCE($8,status_id), property_id=COALESCE($9,property_id),
                  parent_application_id=COALESCE($10,parent_application_id), external_reference=COALESCE(NULLIF($11,''),external_reference), updated_by=$12
            WHERE id=$1`,
          [ex.id, r.description || '', num0(r.estimated_cost), num0(r.dwellings), num0(r.lots), det, isYmd(r.determination_date) ? r.determination_date : null,
           det ? statusId : null, propertyId, parentId, r.t1_key || '', user]);
        return { applicationNumber: num, applicationId: ex.id, created: false };
      }
      const id = (await c.query(
        `INSERT INTO property.da_application (application_number, category, source, property_id, applicant_name, description, estimated_cost,
                number_of_dwellings, number_of_lots, status_id, lodged_date, determination, determination_date, consent_date, parent_application_id,
                external_reference, created_by, updated_by)
         VALUES ($1,'development','counter',$2,$3,$4,COALESCE($5,0),$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$14) RETURNING id`,
        [num, propertyId, r.applicant_name || null, r.description || null, num0(r.estimated_cost), num0(r.dwellings), num0(r.lots), statusId,
         isYmd(r.lodged_date) ? r.lodged_date : null, det, isYmd(r.determination_date) ? r.determination_date : null, parentId, r.t1_key || null, user])).rows[0].id;
      if (propertyId) await c.query(`INSERT INTO property.da_application_property (application_id, property_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, propertyId]);
      return { applicationNumber: num, applicationId: id, created: true };
    });
  }

  /** A consent condition. One that names a plan and rate, or whose words match a
   *  contributions rule, PROPOSES a levy: the plan, the rate, the quantity and the
   *  amount indexed to today, for an officer to accept. Nothing is levied here. */
  private async row_conditions(council: string, user: string | null, _o: string | null, r: any) {
    const num = String(r.application_number || '').trim();
    const text = String(r.condition_text || '').trim();
    if (!text) throw new BadRequestException(`A condition on ${num} has no wording.`);
    const [app] = await this.q<any>(council,
      `SELECT id, number_of_dwellings, number_of_lots, estimated_cost, COALESCE(determination_date, consent_date, current_date) AS d
         FROM property.da_application WHERE application_number=$1`, [num]);
    if (!app) throw new BadRequestException(`Application ${num} is not on the register. Import the applications file first.`);
    return this.tenant.withUser(council, user, async (c) => {
      const cnum = String(r.condition_number || '').trim() || null;
      let condId = (await c.query(`SELECT id FROM property.da_condition WHERE application_id=$1 AND condition_number IS NOT DISTINCT FROM $2`, [app.id, cnum])).rows[0]?.id;
      if (!condId) {
        const seq = Number((await c.query(`SELECT COALESCE(max(seq),0)+1 AS n FROM property.da_condition WHERE application_id=$1`, [app.id])).rows[0].n);
        condId = (await c.query(`INSERT INTO property.da_condition (application_id, seq, condition_number, category, title, text) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [app.id, seq, cnum, r.plan_code ? 'contributions' : 'general', r.title || null, text])).rows[0].id;
      }
      /* Which rate: the codes on the row, or a rule matching the words. */
      let rates: any[] = [];
      if (r.plan_code && r.rate_code) {
        rates = (await c.query(`SELECT r.id, r.plan_id, r.basis, r.amount, r.description FROM property.contribution_rate r JOIN property.contribution_plan p ON p.id=r.plan_id
                                 WHERE upper(p.code)=upper($1) AND upper(r.code)=upper($2)`, [r.plan_code, r.rate_code])).rows.map((x: any) => ({ ...x, qf: null }));
        if (!rates.length) throw new BadRequestException(`Condition ${cnum || ''} on ${num} names plan ${r.plan_code} rate ${r.rate_code}, which is not a rate on any plan.`);
      } else {
        rates = (await c.query(`SELECT r.id, r.plan_id, r.basis, r.amount, r.description, cr.quantity_from AS qf FROM property.contribution_condition_rule cr
                                  JOIN property.contribution_rate r ON r.id=cr.rate_id WHERE cr.is_active AND r.is_active AND $1 ILIKE '%' || cr.match_text || '%'`, [text])).rows;
      }
      if (!rates.length) return { condition: cnum, proposed: 0, skipped: true, reason: null };
      const factor = await indexFactorBetween(async (s, p) => (await c.query(s, p)).rows, ymd(app.d), todayYmd());
      let proposed = 0;
      for (const rt of rates) {
        const qty = r.quantity !== '' && r.quantity != null && Number.isFinite(Number(r.quantity)) ? Number(r.quantity)
          : rt.qf === 'one' || rt.basis === 'fixed' || rt.basis === 'percent_cost' ? 1
            : rt.qf === 'lots' || rt.basis === 'per_lot' ? Number(app.number_of_lots || 1) : Number(app.number_of_dwellings || 1);
        const base = rt.basis === 'percent_cost' ? round2(Number(rt.amount) / 100 * Number(app.estimated_cost || 0))
          : rt.basis === 'fixed' ? round2(rt.amount) : round2(Number(rt.amount) * qty);
        const ins = await c.query(
          `INSERT INTO property.contribution_levy_proposal (application_id, condition_id, plan_id, rate_id, quantity, base_amount, indexed_amount, index_factor, source)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'t1') ON CONFLICT (application_id, condition_id, rate_id) DO NOTHING RETURNING id`,
          [app.id, condId, rt.plan_id, rt.id, qty, base, round2(base * factor), factor]);
        proposed += ins.rowCount || 0;
      }
      return { condition: cnum, proposed };
    });
  }

  private async row_events(council: string, user: string | null, _o: string | null, r: any, importId: string) {
    const num = String(r.application_number || '').trim();
    const type = EVENT_TYPE[String(r.event_type || '').trim().toLowerCase().replace(/[^a-z_]/g, '_')] || EVENT_TYPE[String(r.event_type || '').trim().toLowerCase()];
    if (!type) throw new BadRequestException(`"${r.event_type}" is not a construction, occupation or subdivision certificate.`);
    if (!isYmd(r.event_date)) throw new BadRequestException(`The certificate on ${num} has no date written as YYYY-MM-DD.`);
    const [app] = await this.q<any>(council, `SELECT id FROM property.da_application WHERE application_number=$1`, [num]);
    if (!app) throw new BadRequestException(`Application ${num} is not on the register.`);
    return this.recordEvent(council, user, app.id, { eventType: type, eventDate: r.event_date, certificateNumber: r.certificate_number || null, source: 't1', importId });
  }

  /**
   * A certificate was issued. Every outstanding levy on the consent that falls due
   * on that kind of certificate is now due (on the certificate date, plus any days
   * the council allows), and so is every agreement obligation triggered by it.
   */
  async recordEvent(council: string, user: string | null, applicationId: string, dto: any) {
    const type = EVENT_TYPE[String(dto?.eventType || '').toLowerCase()] || String(dto?.eventType || '');
    if (!['construction_certificate', 'occupation_certificate', 'subdivision_certificate'].includes(type)) throw new BadRequestException('Choose the certificate.');
    if (!isYmd(dto?.eventDate)) throw new BadRequestException('Give the date the certificate was issued.');
    const days = Number((await this.settings(council)).triggerDueDays || 0);
    const due = addDays(dto.eventDate, days);
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.da_application WHERE id=$1`, [applicationId])).rowCount) throw new NotFoundException('That application does not exist.');
      const ins = await c.query(
        `INSERT INTO property.contribution_trigger_event (application_id, event_type, event_date, certificate_number, source, import_id)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (application_id, event_type, certificate_number) DO NOTHING RETURNING id`,
        [applicationId, type, dto.eventDate, dto.certificateNumber || null, dto.source === 't1' ? 't1' : 'manual', dto.importId || null]);
      if (!ins.rowCount) return { skipped: true, reason: `That certificate was recorded before.` };
      const lv = await c.query(`UPDATE property.contribution_levy SET due_date=$3, updated_by=$4
                                 WHERE application_id=$1 AND status='outstanding' AND due_trigger=$2 AND (due_date IS NULL OR due_date > $3) RETURNING id`,
        [applicationId, type, due, user]);
      const ob = await c.query(
        `UPDATE property.planning_agreement_obligation o SET status='due', triggered_date=$3, due_date=$4, updated_by=$5
          WHERE o.status='not_triggered' AND o.trigger_type=$2
            AND (o.application_id=$1 OR (o.application_id IS NULL AND EXISTS (SELECT 1 FROM property.planning_agreement_application x WHERE x.agreement_id=o.agreement_id AND x.application_id=$1)))
          RETURNING id`, [applicationId, type, dto.eventDate, due, user]);
      return { eventId: ins.rows[0].id, leviesDue: lv.rowCount, obligationsDue: ob.rowCount, dueDate: due };
    });
  }

  events(council: string, applicationId?: string) {
    const p: any[] = []; let w = '';
    if (isUuid(applicationId)) { p.push(applicationId); w = 'WHERE e.application_id=$1'; }
    return this.q(council, `SELECT e.id, e.application_id AS "applicationId", a.application_number AS "applicationNumber", e.event_type AS "eventType",
                                   e.event_date AS "eventDate", e.certificate_number AS "certificateNumber", e.source, e.created_at AS "createdAt"
                              FROM property.contribution_trigger_event e JOIN property.da_application a ON a.id=e.application_id ${w}
                             ORDER BY e.event_date DESC LIMIT 500`, p);
  }

  proposals(council: string, f: any = {}) {
    const p: any[] = [String(f.status || 'proposed')];
    return this.q(council,
      `SELECT x.id, x.application_id AS "applicationId", a.application_number AS "applicationNumber", a.description AS "applicationDescription",
              dc.condition_number AS "conditionNumber", left(dc.text, 300) AS "conditionText", pl.code AS "planCode", pl.name AS "planName",
              r.code AS "rateCode", r.description AS "rateDescription", r.basis, r.amount AS rate, x.quantity, x.base_amount AS "baseAmount",
              x.indexed_amount AS "indexedAmount", x.index_factor AS "indexFactor", x.status, x.reject_reason AS "rejectReason",
              x.reviewed_by_name AS "reviewedByName", x.reviewed_at AS "reviewedAt", l.levy_number AS "levyNumber"
         FROM property.contribution_levy_proposal x JOIN property.da_application a ON a.id=x.application_id
         JOIN property.contribution_plan pl ON pl.id=x.plan_id LEFT JOIN property.contribution_rate r ON r.id=x.rate_id
         LEFT JOIN property.da_condition dc ON dc.id=x.condition_id LEFT JOIN property.contribution_levy l ON l.id=x.levy_id
        WHERE x.status=$1 ORDER BY a.application_number, pl.code`, p);
  }

  /** An officer accepts a proposed levy: it is raised from the plan rate, on the
   *  quantity they confirm, and tied to the condition it came from. */
  async acceptProposal(council: string, user: string | null, officerName: string | null, id: string, dto: any) {
    const [x] = await this.q<any>(council, `SELECT * FROM property.contribution_levy_proposal WHERE id=$1`, [id]);
    if (!x) throw new NotFoundException('That proposed levy does not exist.');
    if (x.status !== 'proposed') throw new BadRequestException(`That proposal was already ${x.status}.`);
    const qty = dto?.quantity != null && dto.quantity !== '' ? Number(dto.quantity) : Number(x.quantity);
    if (!(qty > 0)) throw new BadRequestException('The quantity is more than 0.');
    const [app] = await this.q<any>(council, `SELECT COALESCE(determination_date, consent_date) AS d FROM property.da_application WHERE id=$1`, [x.application_id]);
    const lv = await this.contrib.levy(council, user, x.application_id, {
      rateId: x.rate_id, quantity: qty, leviedDate: app?.d ? ymd(app.d) : undefined,
      dueTrigger: dto?.dueTrigger || 'construction_certificate', conditionId: x.condition_id,
    });
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.contribution_levy_proposal SET status='accepted', levy_id=$2, quantity=$3, reviewed_by=$4, reviewed_by_name=$5, reviewed_at=now() WHERE id=$1`,
      [id, lv.id, qty, user, officerName]));
    return { id, status: 'accepted', levyId: lv.id, amount: lv.amount };
  }

  async rejectProposal(council: string, user: string | null, officerName: string | null, id: string, dto: any) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the proposed levy is not raised.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.contribution_levy_proposal SET status='rejected', reject_reason=$2, reviewed_by=$3, reviewed_by_name=$4, reviewed_at=now()
                                WHERE id=$1 AND status='proposed' RETURNING id`, [id, reason, user, officerName]);
      if (!r.rowCount) throw new BadRequestException('Only a proposal still awaiting review can be rejected.');
      return { id, status: 'rejected' };
    });
  }

  conditionRules(council: string) {
    return this.q(council, `SELECT cr.id, cr.match_text AS "matchText", cr.quantity_from AS "quantityFrom", cr.is_active AS "isActive",
                                   r.id AS "rateId", r.code AS "rateCode", r.description AS "rateDescription", p.code AS "planCode"
                              FROM property.contribution_condition_rule cr JOIN property.contribution_rate r ON r.id=cr.rate_id
                              JOIN property.contribution_plan p ON p.id=r.plan_id ORDER BY p.code, r.code`);
  }
  async saveConditionRule(council: string, user: string | null, dto: any) {
    const text = String(dto?.matchText || '').trim();
    if (text.length < 3) throw new BadRequestException('Give at least three characters of condition wording to match.');
    if (!isUuid(dto?.rateId)) throw new BadRequestException('Choose the plan rate the wording means.');
    const qf = String(dto?.quantityFrom || 'dwellings');
    if (!['dwellings', 'lots', 'one'].includes(qf)) throw new BadRequestException('The quantity comes from the dwellings, the lots, or is one.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(`UPDATE property.contribution_condition_rule SET match_text=$2, rate_id=$3, quantity_from=$4, is_active=COALESCE($5,is_active) WHERE id=$1`,
          [dto.id, text, dto.rateId, qf, typeof dto.isActive === 'boolean' ? dto.isActive : null]);
        return { id: dto.id };
      }
      return { id: (await c.query(`INSERT INTO property.contribution_condition_rule (match_text, rate_id, quantity_from) VALUES ($1,$2,$3) RETURNING id`, [text, dto.rateId, qf])).rows[0].id };
    });
  }

  // ---- ledger and balances (DC-12) ---------------------------------------------
  private async row_ledger(council: string, user: string | null, _o: string | null, r: any, importId: string) {
    if (!isYmd(r.txn_date)) throw new BadRequestException('A ledger line has no date written as YYYY-MM-DD.');
    const amount = round2(r.amount);
    if (!Number.isFinite(amount) || amount === 0) throw new BadRequestException('A ledger line has no amount.');
    const ins = await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.contribution_t1_ledger_line (import_id, account_code, txn_date, amount, reference, t1_journal, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (t1_journal, account_code, reference, amount) DO NOTHING RETURNING id`,
      [importId, String(r.account_code).trim(), r.txn_date, amount, String(r.reference || '').trim() || null, String(r.t1_journal).trim(), r.description || null]));
    if (!ins.rowCount) return { skipped: true, reason: `Journal ${r.t1_journal} on ${r.account_code} was imported before.` };
    return { journal: r.t1_journal };
  }
  private async row_balances(council: string, user: string | null, _o: string | null, r: any, importId: string) {
    if (!isYmd(r.as_at)) throw new BadRequestException('A balance has no date written as YYYY-MM-DD.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.contribution_t1_balance (import_id, account_code, as_at, balance) VALUES ($1,$2,$3,$4)
       ON CONFLICT (account_code, as_at) DO UPDATE SET balance=EXCLUDED.balance, import_id=EXCLUDED.import_id`,
      [importId, String(r.account_code).trim(), r.as_at, round2(r.balance)]));
    return { account: r.account_code };
  }

  /** What the register says moved through a plan's restricted reserve between
   *  two dates, item by item, with every reference TechnologyOne might quote. */
  private async registerItems(council: string, planId: string, from: string, to: string) {
    return this.q<any>(council,
      `SELECT 'receipt' AS kind, l.id, l.paid_date AS date, COALESCE(l.paid_amount, l.amount) AS amount, l.levy_number AS reference,
              ARRAY_REMOVE(ARRAY[l.levy_number, l.pay_reference, l.t1_receipt_number, l.t1_reference, j.journal_number], NULL) AS refs, l.description
         FROM property.contribution_levy l LEFT JOIN property.gl_journal j ON j.id=l.journal_id
        WHERE l.plan_id=$1 AND l.status='paid' AND l.paid_date BETWEEN $2 AND $3
       UNION ALL
       SELECT 'agreement', o.id, o.received_date, o.received_amount, o.reference,
              ARRAY_REMOVE(ARRAY[o.reference, o.pay_reference, o.t1_receipt_number, o.t1_reference, j.journal_number], NULL), o.description
         FROM property.planning_agreement_obligation o LEFT JOIN property.gl_journal j ON j.id=o.journal_id
        WHERE o.plan_id=$1 AND o.received_amount > 0 AND o.received_date BETWEEN $2 AND $3
       UNION ALL
       SELECT 'refund', r.id, r.refund_date, -r.amount, 'RF-' || left(r.id::text, 8), ARRAY_REMOVE(ARRAY['RF-' || left(r.id::text, 8), r.t1_reference], NULL), r.reason
         FROM property.contribution_refund r WHERE r.plan_id=$1 AND r.refund_date BETWEEN $2 AND $3
       UNION ALL
       SELECT 'interest', i.id, COALESCE(i.earned_date, ($3)::date), i.amount, 'INT-' || i.financial_year, ARRAY_REMOVE(ARRAY['INT-' || i.financial_year, i.t1_reference], NULL), 'Interest ' || i.financial_year
         FROM property.contribution_interest i WHERE i.plan_id=$1 AND COALESCE(i.earned_date, ($3)::date) BETWEEN $2 AND $3
       UNION ALL
       SELECT 'expenditure', e.id, e.spent_date, -e.amount, COALESCE(e.reference, 'EX-' || left(e.id::text, 8)),
              ARRAY_REMOVE(ARRAY[e.reference, 'EX-' || left(e.id::text, 8), e.t1_reference], NULL), e.description
         FROM property.contribution_expenditure e WHERE e.plan_id=$1 AND e.spent_date BETWEEN $2 AND $3
       ORDER BY date, reference`, [planId, from, to]);
  }

  /**
   * DC-12. The register against the TechnologyOne ledger, for one plan and a
   * period. Each TechnologyOne line on the plan's reserve account is matched to a
   * register item it quotes the reference of. A matched pair whose amounts differ
   * is a variance; an item on either side with no partner is an exception, listed
   * by name. Zero variance with no exceptions is a reconciled month.
   */
  async reconcile(council: string, q: any = {}) {
    if (!isUuid(q.planId)) throw new BadRequestException('Choose the plan to reconcile.');
    const from = isYmd(q.from) ? q.from : `${todayYmd().slice(0, 7)}-01`;
    const to = isYmd(q.to) ? q.to : todayYmd();
    const [plan] = await this.q<any>(council, `SELECT id, code, name, reserve_account_code AS "reserveAccountCode" FROM property.contribution_plan WHERE id=$1`, [q.planId]);
    if (!plan) throw new NotFoundException('That plan does not exist.');
    const items = (await this.registerItems(council, plan.id, from, to)).map((r) => ({ ...r, amount: round2(r.amount), date: ymd(r.date) }));
    const lines = plan.reserveAccountCode
      ? (await this.q<any>(council, `SELECT id, txn_date AS date, amount, reference, t1_journal AS "t1Journal", description FROM property.contribution_t1_ledger_line
                                      WHERE account_code=$1 AND txn_date BETWEEN $2 AND $3 ORDER BY txn_date, t1_journal`, [plan.reserveAccountCode, from, to]))
          .map((l) => ({ ...l, amount: round2(l.amount), date: ymd(l.date) }))
      : [];
    const used = new Set<string>();
    const pairs: any[] = []; const t1Only: any[] = [];
    for (const l of lines) {
      const ref = String(l.reference || '').toUpperCase();
      const cand = items.filter((it) => !used.has(it.id) && ref && (it.refs || []).some((x: string) => String(x).toUpperCase() === ref));
      const hit = cand.find((it) => it.amount === l.amount) || cand[0];
      if (hit) { used.add(hit.id); pairs.push({ register: hit, t1: l, variance: round2(hit.amount - l.amount) }); } else t1Only.push(l);
    }
    const registerOnly = items.filter((it) => !used.has(it.id));
    const sum = (a: any[], k = 'amount') => round2(a.reduce((t, x) => t + Number(x[k] || 0), 0));
    const registerTotal = sum(items); const t1Total = sum(lines);
    const matchedVariance = round2(pairs.reduce((t, p) => t + p.variance, 0));
    const [bal] = plan.reserveAccountCode
      ? await this.q<any>(council, `SELECT as_at, balance FROM property.contribution_t1_balance WHERE account_code=$1 AND as_at <= $2 ORDER BY as_at DESC LIMIT 1`, [plan.reserveAccountCode, to])
      : [null];
    let registerHeld: number | null = null;
    if (bal) {
      const asAt = ymd(bal.as_at);
      const [h] = await this.q<any>(council,
        `SELECT COALESCE((SELECT sum(COALESCE(paid_amount, amount)) FROM property.contribution_levy WHERE plan_id=$1 AND status='paid' AND paid_date <= $2),0)
              + COALESCE((SELECT sum(received_amount) FROM property.planning_agreement_obligation WHERE plan_id=$1 AND received_date <= $2),0)
              + COALESCE((SELECT sum(amount) FROM property.contribution_interest WHERE plan_id=$1 AND COALESCE(earned_date, $2) <= $2),0)
              - COALESCE((SELECT sum(amount) FROM property.contribution_refund WHERE plan_id=$1 AND refund_date <= $2),0)
              - COALESCE((SELECT sum(amount) FROM property.contribution_expenditure WHERE plan_id=$1 AND spent_date <= $2),0) AS v`, [plan.id, asAt]);
      registerHeld = round2(h?.v || 0);
    }
    return {
      plan, from, to, registerTotal, t1Total, difference: round2(registerTotal - t1Total),
      matched: pairs.length, matchedVariance, reconciled: matchedVariance === 0 && !registerOnly.length && !t1Only.length,
      pairs, registerOnly, t1Only,
      exceptions: [...registerOnly.map((x) => ({ side: 'register', ...x })), ...t1Only.map((x) => ({ side: 'technologyone', ...x }))],
      balance: bal ? { asAt: ymd(bal.as_at), t1Balance: round2(bal.balance), registerBalance: registerHeld, variance: round2(Number(registerHeld) - Number(bal.balance)) } : null,
      note: plan.reserveAccountCode ? null : `Plan ${plan.code} has no TechnologyOne reserve account recorded, so there is nothing to reconcile it against. Add the account on the plan.`,
    };
  }

  /** Record the TechnologyOne journal on each register item it matched. */
  async confirmReconciliation(council: string, user: string | null, q: any) {
    const r = await this.reconcile(council, q);
    const tables: Record<string, string> = { receipt: 'contribution_levy', agreement: 'planning_agreement_obligation', refund: 'contribution_refund', interest: 'contribution_interest', expenditure: 'contribution_expenditure' };
    await this.tenant.withUser(council, user, async (c) => {
      for (const p of r.pairs) if (p.variance === 0) await c.query(`UPDATE property.${tables[p.register.kind]} SET t1_reference=$2 WHERE id=$1 AND t1_reference IS DISTINCT FROM $2`, [p.register.id, p.t1.t1Journal]);
    });
    return { recorded: r.pairs.filter((p: any) => p.variance === 0).length, reconciled: r.reconciled };
  }

  // ---- the export back to TechnologyOne (DC-09) --------------------------------
  /**
   * Every contributions transaction in the period that has not been sent before,
   * as journal lines coded by plan, account and TechnologyOne project. A receipt
   * that CAME from TechnologyOne is left out: it is already in TechnologyOne, and
   * sending it back would count the money twice.
   */
  async exportJournals(council: string, user: string | null, dto: any) {
    const from = isYmd(dto?.from) ? dto.from : null; const to = isYmd(dto?.to) ? dto.to : null;
    if (!from || !to) throw new BadRequestException('Give the period to export, from and to.');
    const s = await this.settings(council);
    const lines = await this.q<any>(council,
      `SELECT 'receipt' AS line_type, 'contribution_levy' AS tbl, l.id, l.paid_date AS date, l.levy_number AS reference, p.code AS plan_code, p.reserve_account_code AS reserve,
              $3::text AS debit, p.income_account_code AS credit, pr.t1_project_number AS project, COALESCE(l.paid_amount, l.amount) AS amount,
              ('Contribution ' || l.levy_number || COALESCE(' ' || a.application_number, '') || ': ' || l.description) AS narration
         FROM property.contribution_levy l JOIN property.contribution_plan p ON p.id=l.plan_id
         LEFT JOIN property.infrastructure_project pr ON pr.id=l.project_id LEFT JOIN property.da_application a ON a.id=l.application_id
        WHERE l.status='paid' AND l.paid_date BETWEEN $1 AND $2 AND l.t1_receipt_number IS NULL AND l.t1_export_id IS NULL
       UNION ALL
       SELECT 'receipt', 'planning_agreement_obligation', o.id, o.received_date, o.reference, p.code, p.reserve_account_code,
              $3::text, COALESCE(p.income_account_code, ag.income_account_code), pr.t1_project_number, o.received_amount,
              ('Planning agreement ' || ag.reference || ' ' || o.reference || ': ' || o.description)
         FROM property.planning_agreement_obligation o JOIN property.planning_agreement ag ON ag.id=o.agreement_id
         LEFT JOIN property.contribution_plan p ON p.id=o.plan_id LEFT JOIN property.infrastructure_project pr ON pr.id=o.project_id
        WHERE o.received_amount > 0 AND o.received_date BETWEEN $1 AND $2 AND o.t1_receipt_number IS NULL AND o.t1_export_id IS NULL
       UNION ALL
       SELECT 'refund', 'contribution_refund', r.id, r.refund_date, 'RF-' || left(r.id::text, 8), p.code, p.reserve_account_code,
              p.income_account_code, $3::text, NULL, r.amount, ('Refund: ' || r.reason)
         FROM property.contribution_refund r LEFT JOIN property.contribution_plan p ON p.id=r.plan_id
        WHERE r.refund_date BETWEEN $1 AND $2 AND r.t1_export_id IS NULL
       UNION ALL
       SELECT 'waiver', 'contribution_levy', l.id, l.updated_at::date, l.levy_number, p.code, p.reserve_account_code,
              p.income_account_code, NULL, pr.t1_project_number, l.amount, ('Waived ' || l.levy_number || ': ' || COALESCE(l.waiver_reason, ''))
         FROM property.contribution_levy l JOIN property.contribution_plan p ON p.id=l.plan_id LEFT JOIN property.infrastructure_project pr ON pr.id=l.project_id
        WHERE l.status='waived' AND l.updated_at::date BETWEEN $1 AND $2 AND l.t1_export_id IS NULL
       UNION ALL
       SELECT 'interest', 'contribution_interest', i.id, COALESCE(i.earned_date, $2::date), 'INT-' || i.financial_year, p.code, p.reserve_account_code,
              $3::text, $4::text, NULL, i.amount, ('Interest on restricted contributions ' || i.financial_year)
         FROM property.contribution_interest i JOIN property.contribution_plan p ON p.id=i.plan_id
        WHERE COALESCE(i.earned_date, $2::date) BETWEEN $1 AND $2 AND i.t1_export_id IS NULL
       UNION ALL
       SELECT 'expenditure', 'contribution_expenditure', e.id, e.spent_date, COALESCE(e.reference, 'EX-' || left(e.id::text, 8)), p.code, p.reserve_account_code,
              COALESCE(p.expenditure_account_code, $5::text), $3::text, pr.t1_project_number, e.amount, e.description
         FROM property.contribution_expenditure e JOIN property.contribution_plan p ON p.id=e.plan_id LEFT JOIN property.infrastructure_project pr ON pr.id=e.project_id
        WHERE e.spent_date BETWEEN $1 AND $2 AND e.t1_export_id IS NULL
       ORDER BY date, line_type, reference`, [from, to, s.cashAccountCode || '1100', s.interestAccountCode || '4510', s.expenditureDebitAccount || '5900']);
    if (!lines.length) return { batchNumber: null, lines: 0, total: 0, body: null, note: 'Nothing in that period has not been sent already.' };
    return this.tenant.withUser(council, user, async (c) => {
      const batch = (await c.query(`SELECT meta.next_sequence_value('CONTRIB_T1_EXPORT_NUMBER') AS v`)).rows[0].v;
      const head = ['batch', 'line', 'line_type', 'date', 'reference', 'plan_code', 'reserve_account', 'debit_account', 'credit_account', 'project_number', 'amount', 'narration'];
      const body = toCsv(head, lines.map((l, i) => [batch, i + 1, l.line_type, ymd(l.date), l.reference, l.plan_code, l.reserve, l.debit, l.credit, l.project, round2(l.amount).toFixed(2), String(l.narration || '').slice(0, 200)]));
      const total = round2(lines.reduce((t, l) => t + Number(l.amount), 0));
      const sha = createHash('sha256').update(body).digest('hex');
      const id = (await c.query(`INSERT INTO property.contribution_t1_export (batch_number, date_from, date_to, lines, total, sha256, channel, run_by)
                                 VALUES ($1,$2,$3,$4,$5,$6,'file',$7) RETURNING id`, [batch, from, to, lines.length, total, sha, isUuid(user) ? user : null])).rows[0].id;
      for (const l of lines) await c.query(`UPDATE property.${l.tbl} SET t1_export_id=$2 WHERE id=$1`, [l.id, id]);
      return { id, batchNumber: batch, lines: lines.length, total, sha256: sha, fileName: `contributions-${batch}.csv`, body };
    });
  }

  exports(council: string) {
    return this.q(council, `SELECT x.id, x.batch_number AS "batchNumber", x.date_from AS "dateFrom", x.date_to AS "dateTo", x.lines, x.total, x.channel,
                                   x.run_at AS "runAt", u.display_name AS "runBy"
                              FROM property.contribution_t1_export x LEFT JOIN platform.app_user u ON u.id=x.run_by ORDER BY x.run_at DESC LIMIT 200`);
  }
}
