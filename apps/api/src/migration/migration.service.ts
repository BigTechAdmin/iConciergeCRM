import { Injectable, BadRequestException } from '@nestjs/common';
import { MIGRATION_GROUPS, groupOf, loadOrder } from './migration-groups';
import { exportColumns } from './loaders.extras';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { ModulesService } from '../config/modules.service';
import { MigrationBatchService, matchField } from './migration-batch.service';
import { MigrationLoaders } from './loaders';
import { csvCell, parseDelimited, sniffDelimiter, toBoolean, toIsoDate, toNumber } from './csv';
import { LoaderDefinition, LookupIndex } from './loader.types';
import { DOCUMENT_EXTENSIONS, MAX_DOCUMENT_BYTES, documentSources } from './document-source';
import { moduleSetup, uncoveredModules } from './setup-coverage';
import { zip } from '../common/xlsx';

/**
 * MigrationService — the guided "set up your council" onboarding layer.
 *
 * A new council doesn't start with a blank ledger: it arrives with years of
 * legacy data in its old system — a chart of accounts, streets and suburbs, a
 * property register, customers, a rate roll with arrears, sundry debtors,
 * creditors and a fixed-asset register. This service is the front of house for
 * loading all of it: the plan, the per-dataset schema, the CSV templates, the
 * pre-upload analysis that drives column and VALUE mapping, and the final
 * reconciliation status.
 *
 * The loading itself lives in two places and only two:
 *   • loaders.ts               what a row of each dataset MEANS;
 *   • migration-batch.service  everything else — upload, ledger, dry run,
 *                              re-run, progress, sequences, revert.
 *
 * That split is deliberate. Before it there were two implementations of "what a
 * rate assessment row means" — one in this file and one in db/migrate-roll.js —
 * and they disagreed about the single most important thing in a cutover: the
 * command-line loader preserved the council's assessment numbers and the wizard
 * threw them away and minted new ones. There is now one.
 */
@Injectable()
export class MigrationService {
  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
    private readonly batches: MigrationBatchService,
    private readonly loaders: MigrationLoaders,
    private readonly modules: ModulesService,
  ) {}

  // GL control accounts the Verify step reconciles.
  private readonly RATES_DEBTORS = '1200';
  private readonly SUNDRY_DEBTORS = '1210';
  private readonly CREDITORS = '2100';
  private readonly PPE = '1400';
  private readonly ACCUM_DEP = '1490';
  private readonly WIP = '1450';

  // --------------------------------------------------------------------------
  //  The catalogue — derived from the registered loaders, not restated here
  // --------------------------------------------------------------------------
  async getSchemaFull(council: string, entity: string) { return this.getSchema(entity, await this.loaders.full(council, entity)); }
  getSchema(entity: string, full?: LoaderDefinition) {
    const d = full ?? this.loaders.require(entity);
    return {
      entity: d.key, label: d.label, order: d.order, tiesToAccount: d.tiesToAccount ?? null,
      guidance: d.guidance ?? null,
      /** The EXTRA permission this dataset needs on top of migration.run, or
       *  null. Published so the wizard can tell an officer which step they
       *  cannot run and why, rather than letting them prepare a file and then
       *  be refused. The server enforces it either way — see
       *  MigrationController.requireLoader. */
      permission: d.permission ?? null,
      /** The switchable module this dataset belongs to, or null for the spine.
       *  Published so the wizard can say why a step is not on the list rather
       *  than quietly having one fewer than the last council did. */
      module: d.module ?? null,
      naturalKey: { field: d.naturalKey.field, label: d.naturalKey.label, describe: d.naturalKey.describe, sequence: d.naturalKey.sequence ?? null },
      dependsOn: d.dependsOn ?? [],
      /** Set when this dataset's file is an INDEX of files rather than the data
       *  itself, so the wizard asks which declared source folder the paths are
       *  relative to instead of pretending the CSV is the whole load. Null for
       *  the sixteen datasets that are just rows. */
      filesFrom: d.filesFrom ?? null,
      fields: d.fields.map((f) => ({ code: f.code, label: f.label, required: !!f.required, hint: f.hint ?? null, kind: f.kind ?? 'text' })),
      /* Build 39 (Changes for Claude version 9): how this file's records are linked to records of
         other files. Each link is a column holding the OTHER record's own number or code, as it is in
         that file, so the two files match exactly: an owner to a parcel by Property Number, Parcel
         and Customer Number; a service request to its customer by Customer Number. */
      links: d.fields.filter((f) => f.kind === 'lookup').map((f) => ({ column: f.label, required: !!f.required, how: f.hint ?? null })),
      linksTo: (d.dependsOn ?? []).map((k) => this.loaders.get(k)?.label || k),
      /* The columns after the file's own, one for each other field of the record (loaders.extras.ts). */
      extraColumns: d.fields.filter((f) => f.code.startsWith('x_')).length,
    };
  }

  /** The ordered list of datasets, for the wizard's step tracker. */
  /**
   * The ordered list of datasets, for the wizard's step tracker.
   *
   * ---- WHY THIS TAKES A COUNCIL ------------------------------------------
   * It did not, and that was the defect. Every loader was offered to every
   * council, so one that had switched Water Billing off was still shown five
   * water steps and one that had switched the Registers off was still shown
   * nine cemetery, lease and legal steps. Forty three of the seventy five steps
   * belong to a module a council can switch off, so a third of the wizard was
   * advertising work the rest of the product refuses to do.
   *
   * A step that is left out is COUNTED and NAMED rather than silently dropped.
   * An operator who has seen this screen before, or who is following a written
   * cutover plan, must not be left wondering whether the wizard has lost
   * something: the sentence says which modules are off and that switching one
   * back on returns its steps. That is the same courtesy the module screen
   * itself extends when a dependency switches something off.
   */
  async plan(council: string) {
    const all = this.loaders.list();
    const needed = [...new Set(all.map((d) => d.module).filter(Boolean) as string[])];
    const on = new Map<string, boolean>();
    for (const m of needed) on.set(m, await this.modules.staffOn(council, m));

    const offered = all.filter((d) => !d.module || on.get(d.module) === true);
    const held = all.filter((d) => d.module && on.get(d.module) !== true);
    const byModule = new Map<string, number>();
    for (const d of held) byModule.set(d.module!, (byModule.get(d.module!) ?? 0) + 1);

    return {
      /* Build 39: each step's fields include every fillable column of its table (loaders.extras.ts). */
      /* Build 50 (Changes v13): grouped by what the data describes and put in
         dependency order (migration-groups.ts), each with its group. */
      steps: await Promise.all(loadOrder(offered).map(async (d, i) => ({ key: d.key, via: 'migration', position: i + 1, group: d.group, groupLabel: d.groupLabel,
        ...this.getSchema(d.key, await this.loaders.full(council, d.key)) }))),
      groups: MIGRATION_GROUPS.map((g) => ({ key: g.key, label: g.label })),
      /** One entry per switched-off module, with how many steps it is holding
       *  back and the label an administrator will recognise on the module
       *  screen. Empty for a council running everything. */
      offModules: [...byModule.entries()]
        .map(([key, steps]) => ({ key, label: this.modules.staffLabel(key), steps }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      heldBack: held.length,
      /* EVERY MODULE, AND HOW IT IS SET UP, staff and resident, whether it has
         a loader or not. The steps above are only the datasets that arrive as a
         file; this is the answer to "what else do I have to do", which until now
         the screen could not give. setup-coverage.ts says why it exists. */
      moduleSetup: moduleSetup(this.loaderKeysByModule()),
      /* Always empty in a shipped build: a module with neither a loader nor a
         written reason fails the gate. Returned rather than asserted so an
         operator on a council's own install is told too, in the one place where
         it would matter to them. */
      uncoveredModules: uncoveredModules(this.loaderKeysByModule()),
    };
  }

  /** Loader keys grouped by the module each one names, in wizard order. */
  private loaderKeysByModule(): Map<string, string[]> {
    const by = new Map<string, string[]>();
    for (const d of this.loaders.list()) {
      if (!d.module) continue;
      const list = by.get(d.module) || [];
      list.push(d.key);
      by.set(d.module, list);
    }
    return by;
  }

  /* ---- Build 50: export what is already loaded, in the step's own layout ----
     The template filled in with the register's own records, so it can be
     checked, corrected and loaded back (a re-load updates on the natural key). */
  async exportCurrent(council: string, entity: string): Promise<{ fileName: string; content: string; rows: number }> {
    const d = await this.loaders.full(council, entity);
    const fileName = `${d.label} (current).csv`;
    const header = d.fields.map((f) => csvCell(f.label)).join(',');
    if (!d.table) return { fileName, content: '\ufeff' + header + '\r\n', rows: 0 };
    const cols = await this.loaders.tableColumns(council, entity);
    if (!/^[a-z_]+\.[a-z_]+$/.test(d.table)) throw new BadRequestException('That step has no table to export.');
    const spec = exportColumns(d, cols);
    const order = d.keyColumn && cols.some((c) => c.name === d.keyColumn) ? `t."${d.keyColumn}"` : cols.some((c) => c.name === 'created_at') ? 't.created_at' : '1';
    const sql = `SELECT ${spec.map((c, i) => `${c.sql || 'NULL'} AS c${i}`).join(', ')} FROM ${d.table} t ORDER BY ${order} LIMIT 250000`;
    const rows = await this.tenant.query<any>(council, sql);
    const lines = rows.map((r) => spec.map((_c, i) => csvCell(r[`c${i}`] == null ? '' : String(r[`c${i}`]))).join(','));
    return { fileName, content: '\ufeff' + [header, ...lines].join('\r\n') + '\r\n', rows: rows.length };
  }
  /* ---- Build 61 (Changes for Claude v21): THE WHOLE MIGRATION PACKAGE ---------
     "Please create an export zip file that contains a whole package of export CSV files
      for all the steps ... The zip file export and all export options in the Set up your
      council steps need to be maintained in the future with all schema changes."
     One file per step the council runs, in load order, each made by exportCurrent above,
     the same export each step's own button gives, with the records already loaded (or only
     the column headings when the step is empty). Nothing here lists steps or columns of its
     own: it walks the loader registry and each loader's columns, which are read from the
     table itself, so a new step or a new column is in the package the day it is added. A
     step whose export fails is still in the package as its headings, and named in
     READ ME.txt, rather than leaving a hole nobody notices. */
  async exportPackage(council: string): Promise<{ fileName: string; data: Buffer; steps: number; files: number; rows: number; problems: string[] }> {
    const all = this.loaders.list();
    const needed = [...new Set(all.map((d) => d.module).filter(Boolean) as string[])];
    const on = new Map<string, boolean>();
    for (const m of needed) on.set(m, await this.modules.staffOn(council, m));
    const offered = loadOrder(all.filter((d) => !d.module || on.get(d.module) === true));
    const held = all.filter((d) => d.module && on.get(d.module) !== true);
    const entries: Array<{ name: string; data: Buffer }> = [];
    const index: any[] = [];
    const problems: string[] = [];
    let rows = 0;
    const width = String(offered.length).length;
    const safe = (t: string) => t.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    for (let i = 0; i < offered.length; i++) {
      const d = offered[i];
      const n = String(i + 1).padStart(width, '0');
      const name = `${n} ${safe(d.label)}.csv`;
      let content: string; let count = 0; let problem: string | null = null;
      try { const out = await this.exportCurrent(council, d.key); content = out.content; count = out.rows; }
      catch (e: any) {
        problem = String(e?.message || e).slice(0, 200);
        try { content = (await this.template(d.key, council)).content; } catch { content = ''; }
        problems.push(`${n} ${d.label}: ${problem}`);
      }
      rows += count;
      entries.push({ name, data: Buffer.from(content, 'utf8') });
      index.push({ step: i + 1, key: d.key, file: name, dataset: d.label, group: (d as any).groupLabel || '', loadsAfter: (d.dependsOn || []).map((k) => this.loaders.get(k)?.label || k), rows: count, problem });
    }
    const [c] = await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`).catch(() => [] as any[]);
    const when = new Date().toISOString().slice(0, 10);
    const readme = [
      `iConciergeCRM data migration package`,
      `Council: ${c?.name || council}    Made: ${when}    Steps: ${offered.length}    Rows: ${rows}`,
      '',
      'One CSV file for each step of Administration, Set Up Your Council, numbered in the order to load them.',
      'Each file has the column headings the step recognises, and the records already in the system for that step (an empty file has only the headings).',
      'Fill in or correct each file from the old system, then load the files in number order on the step of the same name. A step never comes before the data it needs.',
      'Load into a test copy first, check the results, accept or rewind each load, then load into the live system.',
      'The package is made fresh each time from the system as it is, so it always matches the steps and columns of the build that made it.',
      '',
      ...(held.length ? [`Not in this package because their module is switched off here (${held.length}): ${held.map((d) => d.label).join(', ')}.`, ''] : []),
      ...(problems.length ? ['Steps whose records could not be exported (the file has the headings only):', ...problems, ''] : []),
      'Step  File  (loads after)',
      ...index.map((x) => `${x.file}${x.loadsAfter.length ? `  (after: ${x.loadsAfter.join(', ')})` : ''}  ${x.rows} rows`),
    ].join('\r\n');
    entries.unshift({ name: '00 READ ME.txt', data: Buffer.from('\ufeff' + readme + '\r\n', 'utf8') });
    entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify({ council: c?.name || council, made: when, steps: index, notOffered: held.map((d) => d.key) }, null, 1), 'utf8') });
    const fileName = `iConciergeCRM data migration package ${safe(c?.name || council)} ${when}.zip`;
    return { fileName, data: zip(entries), steps: offered.length, files: entries.length, rows, problems };
  }

  /** Build 50: the workbook areas, one per group of steps, and the whole set. */
  workbookAreas() {
    const all = this.loaders.list();
    return [
      ...MIGRATION_GROUPS.map((g) => ({ area: g.key, title: g.label, steps: all.filter((d) => groupOf(d).key === g.key).length })).filter((a) => a.steps > 0),
      { area: 'all', title: 'Every dataset, in load order', steps: all.length },
    ];
  }
  /** The steps a workbook area holds, in load order. */
  async workbookDefs(council: string, area: string): Promise<{ title: string; defs: LoaderDefinition[] } | null> {
    const legacy: Record<string, { title: string; keys: string[]; match: RegExp }> = {
      payroll: { title: 'Payroll', keys: ['org_unit', 'position', 'delegation', 'employee', 'timesheet_pattern'], match: /pay|leave|super|award|roster/ },
      creditors: { title: 'Creditors', keys: ['accounts', 'creditors'], match: /creditor|purchase|supplier|requisition/ },
      rates: { title: 'Rates', keys: ['suburbs', 'streets', 'property', 'customer', 'ownership', 'valuations', 'assessments', 'arrears'], match: /rate|levy|valuation/ },
    };
    const all = loadOrder(this.loaders.list());
    let picked: typeof all; let title: string;
    if (area === 'all') { picked = all; title = 'Every dataset'; }
    else if (legacy[area]) { const w = legacy[area]; picked = all.filter((d) => w.keys.includes(d.key) || w.match.test(d.key)); title = w.title; }
    else {
      const g = MIGRATION_GROUPS.find((x) => x.key === area);
      picked = g ? all.filter((d) => d.group === g.key) : all.filter((d) => d.module === area);
      title = g ? g.label : area;
    }
    if (!picked.length) return null;
    return { title, defs: await Promise.all(picked.map((d) => this.loaders.full(council, d.key))) };
  }

  /** Is this dataset's module switched on for this council? For the doors. */
  async datasetAvailable(council: string, entity: string): Promise<{ ok: boolean; module?: string; label?: string }> {
    const d = this.loaders.get(entity);
    if (!d?.module) return { ok: true };
    if (await this.modules.staffOn(council, d.module)) return { ok: true };
    return { ok: false, module: d.module, label: this.modules.staffLabel(d.module) };
  }

  /**
   * The folders on THIS SERVER that documents may be imported from.
   *
   * A list, never a path the caller supplies — which is the whole security
   * design of the document importer, explained in document-source.ts. The screen
   * shows what the administrator declared, whether each one is usable, and says
   * plainly what to do when the list is empty. Nothing here reads a council's
   * files: it stats the declared directories and nothing else.
   */
  async documentSources() {
    const sources = await documentSources();
    return {
      sources: sources.map((s) => ({ id: s.id, path: s.path, ok: s.ok, detail: s.detail })),
      configured: sources.length > 0,
      usable: sources.filter((s) => s.ok).length,
      maxBytes: MAX_DOCUMENT_BYTES,
      extensions: DOCUMENT_EXTENSIONS,
      note: sources.length
        ? 'Manifest paths are relative to the folder you choose. Files are read from this server, not uploaded — a council\'s scanned material is far too large for a browser.'
        : 'No document source folder has been declared on this server. Documents are read from a folder the API can already see, and only from a folder named in MIGRATION_DOCUMENT_ROOTS in the environment file — set by whoever installs LGERP, not from this screen, so that running an import can never mean reading any file on the machine.',
    };
  }

  /** A sample CSV (header + one worked example row) for a dataset. */
  async template(entity: string, council?: string) {
    const d = council ? await this.loaders.full(council, entity) : this.loaders.require(entity);
    const header = d.fields.map((f) => csvCell(f.label)).join(',');
    const sample = d.sample ?? d.fields.map(() => '');
    const row = d.fields.map((_, i) => csvCell(sample[i] ?? '')).join(',');
    return { entity: d.key, filename: `${d.key}-template.csv`, content: `${header}\n${row}\n` };
  }

  // --------------------------------------------------------------------------
  //  Analyse — what the mapping screen needs BEFORE a byte is loaded
  // --------------------------------------------------------------------------
  /**
   * Read a sample of the file and report everything the operator has to decide:
   *
   *  • the headers we found, and our best guess at which of our fields each one
   *    is (the same name match the browser used to do, moved to where the field
   *    list actually lives);
   *  • for every field we know is a LOOKUP or an ENUM, the distinct values in
   *    THEIR file beside the list of ours, and how many of theirs have no home
   *    yet — the "12 values unmapped" warning;
   *  • whether the dates in the file are ambiguous, and therefore whether the
   *    DD/MM vs ISO choice matters. It almost always does: a NSW council's
   *    extract is DD/MM/YYYY, and reading 01/07/2020 as the 7th of January is a
   *    mistake nobody notices until a rate notice goes out with the wrong date.
   *
   * Deliberately takes a SAMPLE, not the file: this runs while the operator is
   * looking at the screen, and 100,000 rows of distinct-value counting is not
   * something to make them wait for. The sample is the first few thousand rows,
   * which is where a legacy extract's variety lives.
   */
  async analyse(council: string, dto: { entity: string; sample: string; delimiter?: string; dateFormat?: 'DMY' | 'MDY' | 'ISO' }) {
    const d = await this.loaders.full(council, dto?.entity);
    if (!dto?.sample?.trim()) throw new BadRequestException('No file content to analyse.');
    const delimiter = dto.delimiter || sniffDelimiter(dto.sample);
    const parsed = parseDelimited(dto.sample, delimiter);
    if (!parsed.headers.length) throw new BadRequestException('That file has no header row.');

    const columns = parsed.headers.map((h, i) => {
      const hit = matchField(h, d);
      return { index: i, header: h, field: hit?.code ?? null, firstValue: parsed.rows[0]?.[i] ?? '' };
    });

    /*
     * Our accepted values, per field that has any.
     *
     * THE INDEX, NOT A SECOND QUERY. `accepts()` hands back the very object
     * `resolveLookup()` will match against at load time — code, display label
     * AND every abbreviation or alias the reference table carries. This used to
     * be built from `options()`, which returned values and labels only, so a
     * street type of `AVE` was reported here as "unmapped", counted into the
     * "N values unmapped" warning the whole mapping screen is built around, and
     * then loaded perfectly. A warning that is usually wrong is a warning
     * people learn to ignore, and it was wrong on every legacy street file.
     *
     * `ours` (the dropdown) comes out of the same object, so the two halves of
     * the screen cannot drift apart again.
     */
    const ours: Record<string, Array<{ value: string; label: string }>> = {};
    const indexes: Record<string, LookupIndex> = {};
    const octx = { council, query: <T = any>(sql: string, params?: any[]) => this.tenant.query<T>(council, sql, params ?? []) };
    for (const f of d.fields) {
      if (f.accepts) {
        const idx = await f.accepts(octx);
        indexes[f.code] = idx;
        ours[f.code] = idx.options;
      } else if (f.kind === 'boolean') {
        ours[f.code] = [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }];
      }
    }

    // Their distinct values, per mapped column that needs mapping.
    const valueMapping: any[] = [];
    for (const col of columns) {
      if (!col.field) continue;
      const field = d.fields.find((f) => f.code === col.field)!;
      if (field.kind !== 'lookup' && field.kind !== 'boolean') continue;
      const counts = new Map<string, number>();
      for (const r of parsed.rows) {
        const v = String(r[col.index] ?? '').trim();
        if (v === '') continue;
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      // A lookup is `matched` when the LOADER'S OWN INDEX has a key for it —
      // the same `byKey.get(v.trim().toLowerCase())` resolveLookup() performs.
      // A field with no index (there should be none; the cutover suite checks)
      // falls back to the dropdown, which is the old, narrower behaviour.
      const idx = indexes[col.field];
      const accepted = idx
        ? idx.byKey
        : new Map((ours[col.field] ?? []).flatMap((o) => [[o.value.toLowerCase(), o.value], [o.label.toLowerCase(), o.value]] as Array<[string, string]>));
      const values = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 200)
        .map(([value, count]) => ({
          value, count,
          matched: field.kind === 'boolean' ? toBoolean(value) !== null : accepted.has(value.toLowerCase()),
        }));
      valueMapping.push({
        field: col.field, label: field.label, header: col.header, kind: field.kind,
        ours: ours[col.field] ?? [], values, unmapped: values.filter((v) => !v.matched).length,
      });
    }

    // Date columns: show what each format would make of a real value, so the
    // choice is made by looking at an example rather than at a radio button.
    const dateFields = d.fields.filter((f) => f.kind === 'date').map((f) => f.code);
    const dateSamples: any[] = [];
    let ambiguous = false;
    for (const col of columns) {
      if (!col.field || !dateFields.includes(col.field)) continue;
      const raw = parsed.rows.map((r) => String(r[col.index] ?? '').trim()).filter(Boolean).slice(0, 50);
      if (!raw.length) continue;
      // Ambiguous where BOTH readings are valid dates for some value in the file.
      const amb = raw.some((v) => { const a = toIsoDate(v, 'DMY'), b = toIsoDate(v, 'MDY'); return a && b && a !== b; });
      ambiguous = ambiguous || amb;
      dateSamples.push({
        field: col.field, header: col.header, example: raw[0], ambiguous: amb,
        asDMY: toIsoDate(raw[0], 'DMY'), asISO: toIsoDate(raw[0], 'ISO'), asMDY: toIsoDate(raw[0], 'MDY'),
      });
    }

    // Money columns that will not parse — caught before the load, not during it.
    const numberProblems: any[] = [];
    for (const col of columns) {
      if (!col.field) continue;
      const field = d.fields.find((f) => f.code === col.field)!;
      if (field.kind !== 'money' && field.kind !== 'number') continue;
      const bad = parsed.rows
        .map((r, i) => ({ row: i + 1, v: String(r[col.index] ?? '').trim() }))
        .filter((x) => x.v !== '' && toNumber(x.v) === null).slice(0, 10);
      if (bad.length) numberProblems.push({ field: col.field, header: col.header, examples: bad });
    }

    return {
      entity: d.key, label: d.label, delimiter, headers: parsed.headers, columns,
      sampleRows: parsed.rows.length, raggedRows: parsed.raggedRows.slice(0, 20),
      naturalKey: this.getSchema(d.key, d).naturalKey,
      naturalKeyMapped: columns.some((c) => c.field === d.naturalKey.field),
      valueMapping, dateFields: dateSamples, datesAmbiguous: ambiguous,
      numberProblems,
      guidance: d.guidance ?? null,
      defaultDateFormat: dto.dateFormat ?? 'DMY',
    };
  }

  // --------------------------------------------------------------------------
  //  The row-at-a-time endpoints the wizard has always had
  // --------------------------------------------------------------------------
  // Each one is now a thin call onto the same loader the batch path uses, so the
  // two doors cannot drift apart. They still return the shape they always did.
  importAccounts(council: string, user: string | null, rows: any[], preview: boolean) {
    return this.run(council, user, 'accounts', rows, preview);
  }
  importAssessments(council: string, user: string | null, rows: any[], preview: boolean) {
    return this.run(council, user, 'assessments', rows, preview);
  }
  importDebtors(council: string, user: string | null, rows: any[], preview: boolean) {
    return this.run(council, user, 'debtors', rows, preview);
  }
  importCreditors(council: string, user: string | null, rows: any[], preview: boolean) {
    return this.run(council, user, 'creditors', rows, preview);
  }
  importAssets(council: string, user: string | null, rows: any[], preview: boolean) {
    return this.run(council, user, 'assets', rows, preview);
  }

  /** Any registered dataset, by key — including ones added after this file. */
  async run(council: string, user: string | null, entity: string, rows: any[], preview: boolean, options: any = {}) {
    const r: any = await this.batches.runInline(council, user, entity, rows || [], preview, options);
    // `valid` and `created`/`failed` are what the wizard and its tests read.
    return preview
      ? { ...r, valid: r.valid ?? (r.total - r.errors.length) }
      : r;
  }

  // --------------------------------------------------------------------------
  //  Reconciliation — the Verify step
  // --------------------------------------------------------------------------
  private round2(v: any) { return Math.round((Number(v) || 0) * 100) / 100; }

  /** Compare a GL control account's balance to a sub-ledger total. */
  private async reconcileControl(council: string, accountCode: string, sumSql: string) {
    const control = (await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM(e.debit)-SUM(e.credit),0) AS bal FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE a.code=$1`, [accountCode]))[0];
    const sub = (await this.tenant.query<any>(council, sumSql))[0];
    const controlBalance = this.round2(Math.abs(Number(control.bal))), subledger = this.round2(Number(sub.bal));
    return { controlBalance, subledger, tiesToAccount: accountCode, matched: Math.abs(controlBalance - subledger) < 0.01 };
  }

  private async reconcileRates(council: string) {
    return this.reconcileControl(council, this.RATES_DEBTORS, `SELECT COALESCE(SUM(balance),0) AS bal FROM property.rate_assessment WHERE is_active`);
  }

  /** Assets tie the net of PP&E (1400) plus work in progress (1450) less
   *  accumulated depreciation (1490) to the register's carrying amount. */
  private async reconcileAssets(council: string) {
    const gl = (await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM(CASE WHEN a.code IN ('${this.PPE}','${this.WIP}') THEN e.debit-e.credit END),0) AS ppe,
              COALESCE(SUM(CASE WHEN a.code='${this.ACCUM_DEP}' THEN e.credit-e.debit END),0) AS accum
         FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE a.code IN ('${this.PPE}','${this.WIP}','${this.ACCUM_DEP}')`))[0];
    const reg = (await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM(acquisition_cost - accumulated_depreciation),0) AS carrying FROM property.asset WHERE status <> 'disposed'`))[0];
    const glCarrying = this.round2(Number(gl.ppe) - Number(gl.accum)), registerCarrying = this.round2(Number(reg.carrying));
    return { glCarrying, registerCarrying, tiesToAccount: this.PPE, matched: Math.abs(glCarrying - registerCarrying) < 0.01 };
  }

  /** A full onboarding health-check: every migrated sub-ledger and whether the
   *  trial balance is in balance. Shown on the wizard's final "verify" step. */
  async status(council: string) {
    const tb = (await this.finance.trialBalance(council)) as any;
    const [rates, debtors, creditors, assets] = await Promise.all([
      this.reconcileRates(council),
      this.reconcileControl(council, this.SUNDRY_DEBTORS, `SELECT COALESCE(SUM(balance),0) AS bal FROM property.ar_debtor`),
      this.reconcileControl(council, this.CREDITORS, `SELECT COALESCE(SUM(balance),0) AS bal FROM property.ap_creditor`),
      this.reconcileAssets(council),
    ]);
    (rates as any).note = rates.matched
      ? 'Rates debtors tie to the general ledger.'
      : 'Rates debtors control (1200) is below the register total — some assessment balances predate a GL levy posting (e.g. sample data). Opening balances loaded during onboarding are ledger-backed.';
    const counts = (await this.tenant.query<any>(council,
      `SELECT
         (SELECT count(*) FROM property.gl_account) AS accounts,
         (SELECT count(*) FROM property.suburb) AS suburbs,
         (SELECT count(*) FROM property.street) AS streets,
         (SELECT count(*) FROM property.property) AS properties,
         (SELECT count(*) FROM property.customer) AS customers,
         (SELECT count(*) FROM property.rate_assessment) AS assessments,
         (SELECT count(*) FROM property.ar_debtor) AS debtors,
         (SELECT count(*) FROM property.ap_creditor) AS creditors,
         (SELECT count(*) FROM property.asset) AS assets,
         /* THE THIRTEEN DATASETS THAT COULD NOT PROVE THEMSELVES LOADED.
            The wizard ticks a step from one of these counts, and fell back to
            batch history for anything not named here — so a council that had
            loaded valuations, ownership, arrears, their org structure or their
            disposal authorities through any route other than a batch (an
            earlier install, a restore, the row endpoints) was shown an unticked
            step and re-loaded data they already had. Counting a register is
            cheap and it is the honest question: is this register populated. */
         (SELECT count(*) FROM property.fee) AS fees,
         (SELECT count(*) FROM property.valuation) AS valuations,
         (SELECT count(*) FROM property.property_role) AS ownership,
         (SELECT count(*) FROM property.assessment_arrears) AS arrears,
         (SELECT count(*) FROM property.org_unit) AS "orgUnits",
         (SELECT count(*) FROM property.gl_cost_centre) AS "costCentres", (SELECT count(*) FROM property.gl_project) AS "glProjects", (SELECT count(*) FROM property.gl_sub_project) AS "glSubProjects",
         (SELECT count(*) FROM property.position) AS positions,
         (SELECT count(*) FROM property.employee) AS employees,
         (SELECT count(*) FROM disposal.class) AS "disposalClasses",
         (SELECT count(*) FROM disposal.classification) AS "disposalClassifications",
         /* The two halves of the service request history, counted on the same
            reasoning as the thirteen above. Only the MIGRATED ones: counting
            every request would tick the step the moment a resident reported a
            pothole, so a council that had not loaded its history would be told
            that it had. */
         (SELECT count(*) FROM property.service_request WHERE migrated_from IS NOT NULL) AS requests,
         (SELECT count(*) FROM property.sr_comment WHERE legacy_key IS NOT NULL) AS "requestNotes",
         /* The budget and the four treasury registers. Every one of them is a
            register whose job is to be populated, so counting it is the honest
            question — the same reasoning as the thirteen above. */
         (SELECT count(*) FROM property.gl_budget) AS budget,
         (SELECT count(*) FROM property.reserve) AS reserves,
         (SELECT count(*) FROM property.investment) AS investments,
         (SELECT count(*) FROM property.borrowing) AS borrowings,
         (SELECT count(*) FROM property.grant_award) AS grants,
         /* THE SIX MODULES BUILT AFTER THIS QUERY WAS WRITTEN, and the
            twenty-seven loaders that bring them across. Same reasoning as every
            count above: the step's job is to populate a register, so the honest
            question is whether the register is populated — not whether a batch
            happened to run in this session.

            The stockOnHand count is OPENING MOVEMENTS rather than stock
            items carrying a quantity, because that is what the loader writes.
            On hand in this product is a cache of the movement ledger, and
            counting the cache would tick the step for a store whose figures
            came from receipts somebody entered by hand. */
         (SELECT count(*) FROM property.water_scheme) AS "waterSchemes",
         (SELECT count(*) FROM property.water_tariff) AS "waterTariffs",
         (SELECT count(*) FROM property.water_account) AS "waterAccounts",
         (SELECT count(*) FROM property.water_meter) AS "waterMeters",
         (SELECT count(*) FROM property.water_reading) AS "waterReadings",
         (SELECT count(*) FROM property.job_code) AS "jobCodes",
         (SELECT count(*) FROM property.job_type) AS "jobTypes",
         (SELECT count(*) FROM property.job) AS jobs,
         (SELECT count(*) FROM property.plant_group) AS "plantGroups",
         (SELECT count(*) FROM property.plant) AS plant,
         (SELECT count(*) FROM property.plant_rate) AS "plantRates",
         (SELECT count(*) FROM property.plant_meter_reading) AS "plantMeters",
         (SELECT count(*) FROM property.stock_location) AS "stockLocations",
         (SELECT count(*) FROM property.stock_item) AS "stockItems",
         (SELECT count(*) FROM property.stock_movement WHERE kind='opening') AS "stockOnHand",
         (SELECT count(*) FROM property.procurement_contract) AS contracts,
         (SELECT count(*) FROM property.contract_variation) AS "contractVariations",
         (SELECT count(*) FROM property.contractor_compliance_doc) AS "contractorCompliance",
         (SELECT count(*) FROM property.trust_holding WHERE is_historical) AS "trustHoldings",
         (SELECT count(*) FROM property.asset_component) AS "assetComponents",
         (SELECT count(*) FROM property.employee WHERE tax_scale IS NOT NULL AND bank_account_number IS NOT NULL) AS "employeePay",
         (SELECT count(*) FROM property.leave_balance) AS "leaveBalances",
         (SELECT count(*) FROM property.employee_allowance) AS "employeeAllowances",
         (SELECT count(*) FROM property.employee_deduction) AS "employeeDeductions",
         (SELECT count(*) FROM property.risk) AS risks,
         (SELECT count(*) FROM property.contract_security) AS "contractSecurities",
         (SELECT count(*) FROM property.cemetery) AS cemeteries,
         (SELECT count(*) FROM property.cemetery_section) AS "cemeterySections",
         (SELECT count(*) FROM property.cemetery_plot) AS "cemeteryPlots",
         (SELECT count(*) FROM property.cemetery_right) AS "cemeteryRights",
         (SELECT count(*) FROM property.cemetery_interment) AS "cemeteryInterments",
         (SELECT count(*) FROM property.cemetery_memorial) AS "cemeteryMemorials",
         (SELECT count(*) FROM property.lease_agreement) AS leases,
         (SELECT count(*) FROM property.lease_charge) AS "leaseCharges",
         (SELECT count(*) FROM property.legal_document) AS "legalDocuments"`))[0];
    const ledgersMatched = debtors.matched && creditors.matched && assets.matched && tb?.balanced === true;
    return { trialBalanced: tb?.balanced === true, reconciliations: { rates, debtors, creditors, assets }, counts, ledgersMatched, ratesMatched: rates.matched, allMatched: ledgersMatched };
  }
}
