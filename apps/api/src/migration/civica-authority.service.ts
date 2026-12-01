import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MigrationService } from './migration.service';
import {
  AuthorityFileKey, AuthorityFiles, DEFAULT_STATUS_MAP, EXTRACT_SPEC, LEGACY_PREFIX, PropertyRef, ROLE_MAP, SAMPLE,
  SAMPLE_TYPE_MAP, SOURCE_SYSTEM, TransformOptions, Transformed, transform,
} from './civica-authority';

/* =============================================================================
 * The Civica Authority migration kit, the half that loads and reconciles.
 *
 * It never writes a row itself. Every row goes through the loader that already
 * owns that register (Customers, Property Ownership & Roles, Service Request
 * History, Service Request Notes), so the kit inherits everything those loaders
 * already guarantee: upsert by natural key (a second run updates, never
 * duplicates), per-row errors that do not stop the file, the batch ledger, the
 * audit summary and revert. Each step's batch id comes back in the report so an
 * operator can open the per-row detail or undo that step from the wizard.
 *
 * ---- WHAT "BALANCES" MEANS ---------------------------------------------------
 * For each of names, associations, requests and notes:
 *
 *     rows in the extract = rows now in the register
 *                         + rows merged or collapsed into another, each listed
 *                         + rows not loaded, each with its reason
 *
 * and "rows now in the register" is COUNTED FROM THE DATABASE after the load,
 * not taken from the loader's own say-so. A load that the loaders believed went
 * in but did not would therefore fail to balance, which is the point of a
 * reconciliation.
 * ===========================================================================*/
const FILE_KEYS: AuthorityFileKey[] = ['names', 'addresses', 'contacts', 'associations', 'requests', 'actions', 'notes'];
const MAX_BYTES = 40 * 1024 * 1024;

type StepResult = { entity: string; batchId: string | null; sent: number; inserted: number; updated: number; failed: number; errors: Array<{ row: number; key: string; message: string }> };

@Injectable()
export class CivicaAuthorityService {
  constructor(private readonly tenant: TenantService, private readonly migration: MigrationService) {}

  spec() {
    return {
      sourceSystem: SOURCE_SYSTEM,
      legacyPrefix: LEGACY_PREFIX,
      files: EXTRACT_SPEC,
      defaultStatusMap: DEFAULT_STATUS_MAP,
      roles: ROLE_MAP,
      dateFormat: 'DD/MM/YYYY',
      encoding: 'UTF-8, comma separated, one header row',
      note: 'This layout is the one this kit asks for. Civica does not publish Authority\'s table structures, so give it to the council\'s Authority administrator to produce, and rename any column that comes out spelled differently with a column map.',
    };
  }

  /** A blank file with the header row, or the anonymised sample. */
  file(key: string, sample: boolean): { name: string; body: string } {
    const f = EXTRACT_SPEC.find((x) => x.key === key || x.file.toLowerCase() === String(key).toLowerCase());
    if (!f) throw new BadRequestException(`There is no Authority extract file called ${key}. The files are ${EXTRACT_SPEC.map((x) => x.file).join(', ')}.`);
    return sample
      ? { name: f.file, body: SAMPLE[f.key] }
      : { name: f.file, body: f.columns.map((c) => c.name).join(',') + '\r\n' };
  }

  sample() { return { files: SAMPLE, typeMap: SAMPLE_TYPE_MAP }; }

  private files(b: any): AuthorityFiles {
    const raw = b?.files && typeof b.files === 'object' ? b.files : {};
    const out: AuthorityFiles = {};
    let bytes = 0;
    for (const k of FILE_KEYS) {
      const v = raw[k];
      if (v == null || v === '') continue;
      if (typeof v !== 'string') throw new BadRequestException(`${k} must be the text of the CSV file.`);
      bytes += v.length;
      out[k] = v;
    }
    if (bytes > MAX_BYTES) throw new BadRequestException('The extract is larger than this screen takes at once (40 MB). Load the names and associations first, then the requests, actions and notes, in two runs; a second run updates rather than duplicates.');
    if (!out.names && !out.requests) throw new BadRequestException('Give at least NAR_NAME.csv or CRM_REQUEST.csv.');
    return out;
  }

  private options(b: any): TransformOptions {
    const obj = (v: any) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    return { statusMap: obj(b?.statusMap), typeMap: obj(b?.typeMap), columnMaps: obj(b?.columnMaps) };
  }

  private async register(council: string): Promise<PropertyRef[]> {
    const rows = await this.tenant.query<any>(council,
      `SELECT property_number AS "propertyNumber", rate_assessment_number AS "assessmentNumber", formatted_address AS address
         FROM property.property WHERE property_number IS NOT NULL`);
    return rows;
  }

  /** The transformation alone: what would be loaded, merged and left out. */
  async preview(council: string, user: string | null, b: any) {
    const t = transform(this.files(b), await this.register(council), this.options(b));
    // The customer loader's own dry run, so the preview also shows what IT would
    // refuse. The later steps depend on the customers being in, so their dry
    // runs come with the trial load, not here.
    const dry: any = t.customer.length ? await this.migration.run(council, user, 'customer', t.customer, true, { dateFormat: 'DMY' }) : null;
    return {
      mode: 'preview',
      ...this.summary(t),
      customerDryRun: dry ? { total: dry.total, valid: dry.valid, willInsert: dry.willInsert, willUpdate: dry.willUpdate, errors: dry.errors } : null,
    };
  }

  /** Load the extract through the four loaders, then reconcile from the database. */
  async load(council: string, user: string | null, b: any) {
    const t = transform(this.files(b), await this.register(council), this.options(b));
    if (t.missingColumns.length) {
      throw new BadRequestException(`The extract is missing required columns: ${t.missingColumns.map((m) => `${m.file} ${m.column}`).join(', ')}. Rename them with a column map or ask for them in the extract.`);
    }
    const steps: StepResult[] = [];
    const run = async (entity: string, rows: any[], keyOf: (r: any) => string) => {
      if (!rows.length) { steps.push({ entity, batchId: null, sent: 0, inserted: 0, updated: 0, failed: 0, errors: [] }); return; }
      const r: any = await this.migration.run(council, user, entity, rows, false, { dateFormat: 'DMY' });
      const errors = (r.errors || []).map((e: any) => ({ row: e.row, key: keyOf(rows[(Number(e.row) || 1) - 1] || {}), message: e.message }));
      steps.push({ entity, batchId: r.batchId ?? null, sent: rows.length, inserted: Number(r.inserted ?? r.created ?? 0), updated: Number(r.updated ?? 0), failed: errors.length, errors });
    };
    await run('customer', t.customer, (r) => r.legacyRef);
    await run('ownership', t.ownership, (r) => `${r.customerLegacyRef} ${r.propertyNumber} ${r.role}`);
    await run('requests', t.requests, (r) => r.referenceNumber);
    await run('request_notes', t.request_notes, (r) => `${r.referenceNumber} ${r.noteDate}`);
    const reconciliation = await this.reconcile(council, t, steps);
    return { mode: 'load', ...this.summary(t), steps, reconciliation };
  }

  private summary(t: Transformed) {
    return {
      sourceSystem: SOURCE_SYSTEM,
      source: t.source,
      willLoad: { customers: t.customer.length, associations: t.ownership.length, requests: t.requests.length, notes: t.request_notes.length },
      merges: t.merges,
      possibleDuplicates: t.possibleDuplicates,
      propertyMatches: t.propertyMatches,
      collapsedAssociations: t.collapsedAssociations,
      contactsNotLoaded: t.notLoadedContacts,
      inactiveNames: t.inactiveNames,
      deceasedNames: t.deceasedNames,
      statusMapping: t.statusUsed,
      missingColumns: t.missingColumns,
      excluded: t.excluded,
    };
  }

  /** Counts from the database, the equation per register, and sampled records
   *  compared field by field against the extract. */
  private async reconcile(council: string, t: Transformed, steps: StepResult[]) {
    const refused = (entity: string) => steps.find((s) => s.entity === entity)?.errors || [];
    const legacy = t.customer.map((c) => c.legacyRef);
    const refs = t.requests.map((r) => r.referenceNumber);
    const q = async (sql: string, params: any[]) => Number((await this.tenant.query<any>(council, sql, params))[0]?.n || 0);
    const inCustomers = legacy.length ? await q(`SELECT count(*)::int AS n FROM property.customer WHERE legacy_ref = ANY($1::text[])`, [legacy]) : 0;
    const inLinks = legacy.length ? await q(
      `SELECT count(*)::int AS n FROM (SELECT DISTINCT pr.customer_id, pr.property_id, pr.role
         FROM property.property_role pr JOIN property.customer c ON c.id = pr.customer_id
        WHERE c.legacy_ref = ANY($1::text[])) x`, [legacy]) : 0;
    const inRequests = refs.length ? await q(`SELECT count(*)::int AS n FROM property.service_request WHERE reference_number = ANY($1::text[]) AND migrated_from = $2`, [refs, SOURCE_SYSTEM]) : 0;
    const inNotes = refs.length ? await q(
      `SELECT count(*)::int AS n FROM property.sr_comment m JOIN property.service_request r ON r.id = m.request_id
        WHERE r.reference_number = ANY($1::text[]) AND r.migrated_from = $2 AND m.legacy_key IS NOT NULL`, [refs, SOURCE_SYSTEM]) : 0;

    const ex = (file: AuthorityFileKey) => t.excluded.filter((e) => e.file === file).length;
    const line = (label: string, source: number, loaded: number, merged: number, notLoaded: number, refusedRows: number, expectedLoaded: number) => {
      const accounted = loaded + merged + notLoaded + refusedRows;
      return {
        label, source, loaded, mergedOrCollapsed: merged, notLoaded, refusedByLoader: refusedRows,
        balances: accounted === source && loaded === expectedLoaded,
        sentence: accounted === source && loaded === expectedLoaded
          ? `${source} in the extract: ${loaded} in the register, ${merged} merged or collapsed, ${notLoaded + refusedRows} not loaded with a reason.`
          : `Does not balance: ${source} in the extract, but ${loaded} in the register, ${merged} merged or collapsed and ${notLoaded + refusedRows} not loaded (${accounted} accounted for; ${expectedLoaded} expected in the register).`,
      };
    };
    const notesSource = t.source.actions + t.source.notes;
    const lines = [
      line('Names to customers', t.source.names, inCustomers, t.merges.length, ex('names'), refused('customer').length, t.customer.length - refused('customer').length),
      line('Name to property associations', t.source.associations, inLinks, t.collapsedAssociations, ex('associations'), refused('ownership').length, t.ownership.length - refused('ownership').length),
      line('Requests', t.source.requests, inRequests, 0, ex('requests'), refused('requests').length, t.requests.length - refused('requests').length),
      line('Actions and notes', notesSource, inNotes, 0, ex('actions') + ex('notes'), refused('request_notes').length, t.request_notes.length - refused('request_notes').length),
    ];

    // ---- samples: the first three of each, compared field by field ----------
    const custSamples = [] as any[];
    for (const c of t.customer.slice(0, 3)) {
      const d = (await this.tenant.query<any>(council,
        `SELECT full_name, email, mobile, postal_postcode,
                (SELECT count(*)::int FROM property.property_role pr WHERE pr.customer_id = c.id) AS links
           FROM property.customer c WHERE legacy_ref = $1`, [c.legacyRef]))[0];
      const links = t.ownership.filter((o) => o.customerLegacyRef === c.legacyRef).length;
      const checks = [
        ['Name', c.fullName, d?.full_name],
        ['Email', c.email || '', d?.email || ''],
        ['Mobile', c.mobile || '', d?.mobile || ''],
        ['Postcode', c.postalPostcode || '', d?.postal_postcode || ''],
        ['Property associations', String(links), String(d?.links ?? '')],
      ].map(([field, extract, register]) => ({ field, extract, register, same: String(extract) === String(register) }));
      custSamples.push({ key: c.legacyRef, found: !!d, checks, same: !!d && checks.every((x) => x.same) });
    }
    const reqSamples = [] as any[];
    for (const r of t.requests.slice(0, 3)) {
      const d = (await this.tenant.query<any>(council,
        `SELECT s.code AS status, ty.code AS type_code, ty.name AS type_name, c.legacy_ref, to_char(r.received_date AT TIME ZONE 'Australia/Sydney', 'DD/MM/YYYY') AS received,
                (SELECT count(*)::int FROM property.sr_comment m WHERE m.request_id = r.id AND m.legacy_key IS NOT NULL) AS notes
           FROM property.service_request r
           LEFT JOIN property.sr_status s ON s.id = r.status_id
           LEFT JOIN property.sr_request_type ty ON ty.id = r.type_id
           LEFT JOIN property.customer c ON c.id = r.customer_id
          WHERE r.reference_number = $1`, [r.referenceNumber]))[0];
      const notes = t.request_notes.filter((n) => n.referenceNumber === r.referenceNumber).length;
      const typeSame = !!d && [String(d.type_code || '').toUpperCase(), String(d.type_name || '').toUpperCase()].includes(String(r.requestType).toUpperCase());
      const checks = [
        { field: 'Status', extract: r.status, register: d?.status || '', same: (d?.status || '') === r.status },
        { field: 'Request type', extract: r.requestType, register: d ? `${d.type_code}` : '', same: typeSame },
        { field: 'Received', extract: r.receivedDate, register: d?.received || '', same: (d?.received || '') === r.receivedDate },
        { field: 'Customer', extract: r.customerLegacyRef || '(none)', register: d?.legacy_ref || '(none)', same: (r.customerLegacyRef || '') === (d?.legacy_ref || '') },
        { field: 'Actions and notes', extract: String(notes), register: String(d?.notes ?? ''), same: String(notes) === String(d?.notes ?? '') },
      ];
      reqSamples.push({ key: r.referenceNumber, found: !!d, checks, same: !!d && checks.every((x) => x.same) });
    }
    const samples = { customers: custSamples, requests: reqSamples };
    const balances = lines.every((l) => l.balances) && [...custSamples, ...reqSamples].every((s) => s.same);
    return {
      balances,
      lines,
      samples,
      refused: steps.flatMap((s) => s.errors.map((e) => ({ step: s.entity, ...e }))),
      sentence: balances
        ? 'The load balances: every row of the extract is in the register, merged into another with the reason recorded, or listed as not loaded with its reason, and the sampled records match the extract field by field.'
        : 'The load does not balance. Read the lines and samples marked as not matching before going any further.',
    };
  }
}
