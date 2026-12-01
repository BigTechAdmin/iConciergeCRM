import { Injectable, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MigrationReadinessService, ReadinessItem } from '../migration/migration.readiness';
import { DisposalAuthorityService } from './authority.service';
import { TypeMappingService } from './type-mapping.service';
import { TYPE_REGISTERS } from './type-registry';
import { registerLabel } from '../records/record-registers';

/* =============================================================================
 * THE RECORDS STEP OF "SET UP YOUR COUNCIL", AND THE RECORDS HALF OF THE
 * READINESS CHECKLIST.
 *
 * ========================== WHY THIS EXISTS ==================================
 *
 * The disposal half of LGERP is finished and correct: ten published NSW
 * authorities ship loaded with all 1,491 of their classes, there is a
 * classification scheme, a mapping from record type and register to a class,
 * sentencing at capture, holds, two-person disposal, the file model and outcome
 * rules. And `disposal.type_sentence` ships EMPTY, deliberately — LGERP must not
 * choose a council's filing for them; see db/migrations/0219.
 *
 * The consequence is the thing this file is for. On day one a council has
 * NOTHING MAPPED, so every document it stores is DESCRIBED AND NOT SENTENCED:
 * `disposal.class_for_record` walks the outcome, the type mapping, the register
 * mapping and the classification map, finds a class in none of them, and returns
 * NULL — which is honest, and which means no retention period, no due date, and
 * nothing that can ever be disposed of lawfully. Until a records officer works
 * the unmapped count down to zero, THE WHOLE DISPOSAL HALF IS DECORATION.
 *
 * Nothing was stopping them doing it. What was missing is that nothing ASKED
 * them to: the work lived on Administration → Records Mapping, which a council
 * finds by wandering into it, while the screen a council actually works through
 * at cutover — Administration → Set Up Your Council — had eighteen datasets, a
 * readiness checklist, and not one word about records. So the step is in the
 * wizard, in the wizard's own idiom, and the checklist counts it like everything
 * else it counts.
 *
 * ======================= WHAT THIS SERVICE DOES NOT DO =======================
 *
 * IT DOES NOT MAP ANYTHING, AND IT DOES NOT SHIP A MAPPING. Not a suggestion
 * written into the database, not a "sensible default" applied on first run.
 * Where a council's dumping reports file is a filing decision with a legal
 * instrument behind it, and LGERP making it silently would be worse than the
 * empty screen: a council would inherit a retention nobody chose and nobody
 * could account for to an auditor. db/typemappingtest.js asserts that a fresh
 * install has no mapping at all, so this cannot drift into "helpful".
 *
 * IT IS NOT A SECOND MAPPING PATH. Every write still goes through
 * `POST /api/disposal/mapping` — the same shortening gate, the same re-sentence
 * pass, the same bulk save — and the staff app's step mounts the same
 * `MappingForm` (and therefore the same one `ClassificationChooser`) that
 * Administration → Records Mapping mounts. This service only READS, and it reads
 * through TypeMappingService.overview() rather than round the back of it, so the
 * step and the mapping screen cannot come to different conclusions about what is
 * mapped.
 * ===========================================================================*/

/** The functional authority for local government. Named once. */
/* The local government authority of each state LGERP ships one for: NSW's
   FA450 and Western Australia's DA 2023-005 (WP18.09). Whichever is in force
   for this council is "the" local government authority; the other is not. */
const LOCAL_GOVERNMENT_AUTHORITIES = ['FA450', 'DA 2023-005'];
const isLg = (a: any) => LOCAL_GOVERNMENT_AUTHORITIES.includes(String(a?.number || '').toUpperCase()) && a?.status === 'in_force';

/** Where each thing on this step is fixed, for the checklist's "Fix this". */
const FIX_WIZARD = '#/setup';
const FIX_MAPPING = '#/admin/records-mapping';
const FIX_AUTHORITIES = '#/admin/disposal';

const num = (v: any) => Number(v ?? 0).toLocaleString('en-AU');

@Injectable()
export class RecordsCutoverService implements OnModuleInit {
  constructor(
    private readonly tenant: TenantService,
    private readonly mapping: TypeMappingService,
    private readonly authorities: DisposalAuthorityService,
    private readonly readiness: MigrationReadinessService,
  ) {}

  /**
   * Put the records checks on the go-live checklist.
   *
   * Registered from HERE, through the migration module's public seam, for the
   * same reason the four disposal DATASETS are registered from disposal.loaders
   * .ts rather than written into migration/loaders.ts: the disposal module owns
   * what it knows and the migration module keeps knowing nothing about disposal.
   */
  onModuleInit(): void {
    this.readiness.registerGroup({
      key: 'records',
      label: 'Recordkeeping and disposal',
      build: (council) => this.readinessItems(council),
    });
  }

  // =========================================================================
  //  THE STEP
  // =========================================================================
  /**
   * Everything the Records step draws, in one round trip.
   *
   * Three things, in the order the work is actually done:
   *
   *   1. THE AUTHORITIES — which are loaded, which are in force, which one is
   *      the local-government instrument, and whether any of them blocks a
   *      disposal. Mapping a type to a class in an authority whose class list is
   *      half loaded produces a mapping that looks finished and authorises
   *      nothing, so this is stated BEFORE the work list rather than discovered
   *      inside it.
   *
   *   2. THE WORK — every register and every record type in ONE list, with what
   *      is mapped, what is not, and what each unmapped one is costing. Ordered
   *      by weight (below).
   *
   *   3. THE TOTALS — the unmapped count, which is the number a records officer
   *      works down to zero.
   */
  async cutover(council: string) {
    const [overview, authorities, unsentencedByType] = await Promise.all([
      this.mapping.overview(council),
      this.authorities.listAuthorities(council),
      this.unsentencedByType(council),
    ]);

    /* WHAT AN UNMAPPED TYPE IS COSTING RIGHT NOW, per type.
     *
     * `records` (already on every row, from the type register's own query) is
     * how many BUSINESS RECORDS of that type exist. This is the other half: how
     * many stored DOCUMENTS on records of that type nothing can currently
     * sentence. It is what makes "mapping this sentences 4,812 documents that
     * are described and not sentenced today" a sentence the step can say before
     * anybody commits, rather than a number that only appears afterwards. */
    const unsentencedOf = (entityCode: string, typeKey: string | null) =>
      Number(unsentencedByType.get(`${entityCode}::${typeKey ?? ''}`) ?? 0);

    const work = overview.registers.flatMap((r: any) =>
      (r.types.length
        ? r.types.map((t: any) => ({
            ...t,
            pluralLabel: r.pluralLabel,
            configuredAt: r.configuredAt,
            kind: 'type' as const,
            unsentencedDocuments: unsentencedOf(t.entityCode, t.typeKey),
          }))
        /* A REGISTER WITH NO RECORD TYPE IS STILL A ROW OF WORK. It enumerates
         * no types on purpose (type-registry.ts), and leaving it out of the list
         * would leave a council with no way to see that its rate assessment
         * documents, its personnel files and its knowledge base are unmapped —
         * which is exactly the defect the derived register list was written to
         * make impossible. One decision covers the register, and it is stored as
         * the `type_key IS NULL` row every caller already understands. */
        : [{
            entityCode: r.entityCode,
            typeKey: null,
            typeLabel: r.pluralLabel,
            grouping: '',
            isActive: true,
            records: 0,
            registerCode: r.register,
            registerLabel: r.registerLabel,
            pluralLabel: r.pluralLabel,
            configuredAt: r.configuredAt,
            kind: 'register' as const,
            mapping: r.default,
            effective: r.default ?? null,
            inherited: false,
            unmapped: !r.default,
            fallback: r.default ? null : r.fallback,
            unsentencedDocuments: unsentencedOf(r.entityCode, null),
          }]));

    /* ---------------------------------------------------------------------
     * ORDER THE WORK BY WEIGHT.
     *
     * A council has around 113 unmapped record types and a records officer has
     * an afternoon. Mapping the request type that carries forty thousand
     * requests matters more than the one that carries two, and an alphabetical
     * list buries the first behind the second. So: what is NOT mapped first —
     * the mapped ones are done and are here to be checked, not worked — then by
     * the documents nothing can sentence, then by how many records the type
     * carries, and only then by name, which is a tiebreak rather than an order.
     *
     * The sort is stable and the numbers come off the same rows the screen
     * draws, so the list cannot claim an order its own columns contradict.
     * ------------------------------------------------------------------- */
    work.sort((a: any, b: any) =>
      Number(b.unmapped) - Number(a.unmapped)
      || Number(b.unsentencedDocuments ?? 0) - Number(a.unsentencedDocuments ?? 0)
      || Number(b.records ?? 0) - Number(a.records ?? 0)
      || String(a.typeLabel ?? '').localeCompare(String(b.typeLabel ?? '')));

    const blocking = authorities.filter((a: any) => a.status === 'in_force' && a.blocksDisposal);

    return {
      /* The authorities as the step states them: what is in force, what is
       * loaded, and — separately — what is BLOCKING, because "ten authorities
       * are loaded" and "one of them cannot authorise anything" are both true at
       * once and only the second one is work. */
      authorities: {
        list: authorities.map((a: any) => ({
          id: a.id, number: a.number, title: a.title, status: a.status,
          classLoadState: a.classLoadState, loadState: a.loadState,
          classCount: a.classCount, classificationCount: a.classificationCount,
          classificationUnresolved: a.classificationUnresolved,
          blocksDisposal: a.blocksDisposal, isShipped: a.isShipped,
          stateSentence: a.stateSentence,
          /** FA450 is the functional retention and disposal authority for local
           *  government — the one a NSW council's own business records are
           *  sentenced under, as opposed to the general authorities that cover
           *  administrative records every agency keeps. Flagged rather than left
           *  for a screen to match on a string. */
          isLocalGovernment: isLg(a),
        })),
        inForce: authorities.filter((a: any) => a.status === 'in_force').length,
        loaded: authorities.filter((a: any) => a.status === 'in_force' && a.classLoadState === 'loaded').length,
        blocking: blocking.map((a: any) => ({ number: a.number, reason: a.stateSentence })),
        localGovernment: authorities.find(isLg) ?? null,
        disposalBlocked: blocking.length > 0,
      },
      work,
      totals: {
        ...overview.totals,
        /** Rows of work, which is not the same as `types`: a register with no
         *  record type contributes one row and no type. */
        rows: work.length,
        unmappedRows: work.filter((w: any) => w.unmapped).length,
        unsentencedDocuments: [...unsentencedByType.values()].reduce((s, v) => s + Number(v || 0), 0),
        authoritiesBlocking: blocking.length,
      },
    };
  }

  /**
   * Documents described but not sentenced, by the record type they are on.
   *
   * ONE pass, with the same `class_for_record` resolution the sentencing pass
   * uses — never a second opinion about what "sentenced" means, because a step
   * that counted it its own way could tell a council it had finished while the
   * pass went on leaving documents behind. It is a scan with a per-row function
   * call, exactly as the mapping overview's own document counts are, and for the
   * same reason: an administration screen that takes a moment and tells the
   * truth beats one that loads instantly and cannot answer the only question a
   * records officer has.
   */
  private async unsentencedByType(council: string): Promise<Map<string, number>> {
    const rows = await this.tenant.query<any>(council,
      `SELECT rt.entity_code AS "entityCode", rt.type_key AS "typeKey", count(*)::int AS n
         FROM platform.record_metadata m
         CROSS JOIN LATERAL disposal.record_type_of(m.blob_table, m.row_id) rt
        WHERE disposal.class_for_record(m.blob_table, m.row_id, m.register_code, m.document_type) IS NULL
        GROUP BY 1, 2`).catch(() => [] as any[]);
    return new Map(rows.map((r: any) => [`${r.entityCode}::${r.typeKey ?? ''}`, Number(r.n)]));
  }

  // =========================================================================
  //  THE CHECKLIST
  // =========================================================================
  /**
   * The records half of "did we forget anything?".
   *
   * Same contract as every other group on that page: each item is a SENTENCE
   * somebody can act on, each names the screen that fixes it, and an area that
   * is not in use reports `skip` rather than red — painting an unstarted module
   * red is how people learn to ignore red.
   *
   * Each of these is a way for a council to believe its recordkeeping is set up
   * when it is not, and every one of them is invisible without being counted:
   *
   *   the authorities        a class list that is half loaded reads as loaded
   *   the registers          a register nobody mapped sentences nothing
   *   the record types       the 113 nobody has got to yet
   *   the classifications    a filing place naming a class that is not there
   *   the documents          described, and sentenced by nothing
   */
  async readinessItems(council: string): Promise<ReadinessItem[]> {
    const items: ReadinessItem[] = [];

    // ---- 1. The authorities ------------------------------------------------
    const authorities = await this.authorities.listAuthorities(council);
    const inForce = authorities.filter((a: any) => a.status === 'in_force');
    const blocking = inForce.filter((a: any) => a.blocksDisposal);
    if (!authorities.length) {
      items.push({
        key: 'records.authorities', label: 'Retention and disposal authorities', state: 'fail', count: 0,
        detail: 'There is no retention and disposal authority in this system at all, so nothing this council stores can be sentenced and nothing can ever be lawfully destroyed. '
          + 'LGERP ships the ten published NSW authorities with all of their classes; an install with none has had them removed. Load them from Administration → Disposal Authorities.',
        fixHref: FIX_AUTHORITIES,
      });
    } else if (blocking.length) {
      items.push({
        key: 'records.authorities', label: 'Retention and disposal authorities', state: 'fail', count: blocking.length,
        detail: `${blocking.length} of the ${inForce.length} authorities in force cannot authorise a disposal: `
          + blocking.map((a: any) => `${a.number} (${a.loadState?.label ?? a.classLoadState})`).join(', ')
          + '. A class list that is not fully loaded is one with holes in it, and a council authorising destructions against a half-loaded legal instrument is the failure that state exists to prevent — '
          + 'so nothing sentenced under those authorities can fall due, whatever the mapping says. Load the published class list again from Administration → Disposal Authorities; nothing is destroyed by loading an authority.',
        fixHref: FIX_AUTHORITIES,
      });
    } else {
      const lg = authorities.find(isLg);
      items.push({
        key: 'records.authorities', label: 'Retention and disposal authorities', state: 'ok', count: inForce.length,
        detail: `${inForce.length} authorit${inForce.length === 1 ? 'y is' : 'ies are'} in force with their class lists fully loaded`
          + `${lg ? `, including ${lg.number} — the functional authority for local government, which is what this council's own business records are sentenced under` : ''}. `
          + 'A council that runs its own authority as well can load it from Administration → Disposal Authorities.',
        fixHref: FIX_AUTHORITIES,
      });
    }

    // ---- 2. A filing place that names a class that is not there ------------
    /* Four of the 1,472 published classifications name a schedule class the
     * published export does not contain. Mapping a record type to one of them
     * LOOKS like finishing the work and sentences nothing — the mapping screen
     * refuses it at the point somebody chooses it, but a classification loaded
     * from a council's own file can arrive that way and sit there unnoticed. */
    const unresolved = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM disposal.classification cl
        WHERE cl.is_active AND cl.schedule_class_no IS NOT NULL AND cl.class_id IS NULL`))[0]?.n ?? 0);
    const classifications = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM disposal.classification WHERE is_active`))[0]?.n ?? 0);
    items.push(unresolved
      ? { key: 'records.classifications', label: 'Classifications with a retention schedule behind them', state: 'warn', count: unresolved,
          detail: `${num(unresolved)} of the ${num(classifications)} entries in this council's classification scheme name a retention schedule class that is not in the register. `
            + 'Nothing filed at one of them would ever be sentenced, and choosing one on the mapping screen is refused for that reason — so those places in the scheme cannot be used until the authority they name is loaded. '
            + 'Load that authority\'s classes, or correct the entry, in Administration → Disposal Authorities.',
          fixHref: FIX_AUTHORITIES }
      : { key: 'records.classifications', label: 'Classifications with a retention schedule behind them', state: classifications ? 'ok' : 'skip', count: classifications,
          detail: classifications
            ? `Every one of the ${num(classifications)} entries in this council's classification scheme resolves to a class in a loaded authority, so anything filed there is sentenced.`
            : 'No business classification scheme is loaded. A council can sentence without one — by mapping record types straight to a retention schedule class — so this is not a failure, only a note that the scheme half is empty.',
          fixHref: FIX_AUTHORITIES });

    // ---- 3 and 4. What is mapped, and what is not --------------------------
    /* Counted from the SAME mappable set the mapping screen and the wizard step
     * draw (disposal/type-registry.ts), not from a list written down here. A
     * second list is how a register comes to be filed nowhere and reported by
     * nothing. */
    const mappings = await this.mapping.listMappings(council);
    const mapped = new Set(mappings.filter((m: any) => m.typeKey).map((m: any) => `${m.entityCode}::${m.typeKey}`));
    const entityDefault = new Set(mappings.filter((m: any) => !m.typeKey).map((m: any) => m.entityCode));

    /* A register whose CLASSIFICATION MAP row already carries a disposal class
     * IS sentenced — that is the last arm of `disposal.class_for_record` — and
     * reporting it as unmapped would be this page telling a council to redo work
     * it has done. The shipped class map carries no disposal class in any row
     * (0215: LGERP ships an opinion about DESCRIPTION and never one about
     * retention), so on a fresh install this set is empty and every register is
     * genuinely unmapped. */
    const classMapped = new Set((await this.tenant.query<any>(council,
      `SELECT lower(register_code) AS register FROM platform.record_class_map
        WHERE is_active AND document_type IS NULL AND disposal_class_id IS NOT NULL`)
      .catch(() => [] as any[])).map((r: any) => String(r.register)));

    let types = 0, unmappedTypes = 0;
    const registersMissing: string[] = [];
    let registerRows = 0;
    for (const reg of TYPE_REGISTERS) {
      if (reg.kind === 'register') {
        registerRows++;
        if (!entityDefault.has(reg.entityCode) && !classMapped.has(reg.register)) {
          registersMissing.push(registerLabel(reg.register));
        }
        continue;
      }
      const rows = await this.tenant.query<any>(council, reg.listSql).catch(() => [] as any[]);
      types += rows.length;
      // A typed register with a DEFAULT covers every type nobody has got to, so
      // none of its types is unmapped. That is a decision somebody made, and
      // counting those types anyway would make a finished council look
      // unfinished for ever.
      if (entityDefault.has(reg.entityCode)) continue;
      for (const t of rows) if (!mapped.has(`${reg.entityCode}::${String(t.typeKey)}`)) unmappedTypes++;
    }

    items.push(registersMissing.length
      ? { key: 'records.registers', label: 'Records registers with a classification', state: 'fail', count: registersMissing.length,
          detail: `${registersMissing.length} of the ${registerRows} records registers that have no record type of their own are not mapped to anything: ${registersMissing.slice(0, 8).join(', ')}${registersMissing.length > 8 ? `, and ${registersMissing.length - 8} more` : ''}. `
            + 'Every document filed against one of them — a rate notice, a property file, a personnel file, the knowledge base — is described and then sentenced by nothing, so it has no retention period and can never be lawfully destroyed. '
            + 'One decision covers each of these registers. Administration → Set Up Your Council → Records, or Administration → Records Mapping.',
          fixHref: FIX_WIZARD }
      : { key: 'records.registers', label: 'Records registers with a classification', state: 'ok', count: registerRows,
          detail: `All ${registerRows} records registers with no record type of their own carry a mapping, so every document filed against one of them is sentenced.`,
          fixHref: FIX_WIZARD });

    items.push(unmappedTypes
      ? { key: 'records.types', label: 'Record types with a classification', state: 'fail', count: unmappedTypes,
          detail: `${num(unmappedTypes)} of the ${num(types)} record types in this system have no records classification, and no register default covers them. `
            + 'Every document filed against one of those types is described and not sentenced: no class, no retention period, no due date, nothing that can ever be disposed of. '
            + 'This is what LGERP cannot decide for a council — where its records file is a filing decision with a legal instrument behind it — so it has to be done once, here. '
            + 'Administration → Set Up Your Council → Records orders them by how many records each one carries and lets one classification be given to several types at a time.',
          fixHref: FIX_WIZARD }
      : { key: 'records.types', label: 'Record types with a classification', state: types ? 'ok' : 'skip', count: types,
          detail: types
            ? `All ${num(types)} record types are covered by a mapping — their own, or their register's default — so every document filed against one of them is sentenced when it is captured.`
            : 'There are no record types in this system yet, so there is nothing to map. They appear as request types, application types, permit types and waste booking types are configured.',
          fixHref: FIX_MAPPING });

    // ---- 5. Documents described but not sentenced --------------------------
    /* The end of the chain, and the only one of these five that counts real
     * documents. Deliberately the CHEAP definition — a described document with
     * no sentence row — which is the same one Administration → Disposal
     * Authorities reports, so a council is never shown two different numbers for
     * the same fact. */
    const docs = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS described,
              count(*) FILTER (WHERE s.row_id IS NULL)::int AS unsentenced
         FROM platform.record_metadata m
         LEFT JOIN disposal.record_sentence s
                ON s.blob_table = m.blob_table AND s.blob_column = m.blob_column AND s.row_id = m.row_id`))[0] ?? {};
    const described = Number(docs.described ?? 0);
    const unsentenced = Number(docs.unsentenced ?? 0);
    items.push(!described
      ? { key: 'records.sentenced', label: 'Documents that are sentenced as well as described', state: 'skip', count: 0,
          detail: 'No documents have been described yet, so there is nothing to sentence. This becomes meaningful once the council\'s scanned material is loaded — the Scanned Documents & Files step above.' }
      : unsentenced
        ? { key: 'records.sentenced', label: 'Documents that are sentenced as well as described', state: 'fail', count: unsentenced,
            detail: `${num(unsentenced)} of the ${num(described)} documents this council holds are described but not sentenced — LGERP knows what each one is and has no retention period for it. `
              + 'A document in that state is kept for ever by default: it never falls due, it never appears in a disposal run, and it cannot be lawfully destroyed. '
              + 'It is almost always the same cause as the two items above — the record type or the register those documents are on is not mapped. Map them, then run the sentencing pass from Administration → Disposal Authorities.',
            fixHref: FIX_WIZARD }
        : { key: 'records.sentenced', label: 'Documents that are sentenced as well as described', state: 'ok', count: described,
            detail: `All ${num(described)} described documents carry a sentence, so each one has a retention period and a due date that follows from it.`,
            fixHref: FIX_MAPPING });

    return items;
  }
}
