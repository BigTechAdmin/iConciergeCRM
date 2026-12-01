import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { FILE_PARTS } from './file-parts';

/* =============================================================================
 * PUTTING THE CONTAINMENT REGISTRY WHERE THE DATABASE CAN READ IT.
 *
 * ---- Why the list is in code and the walk is in SQL ------------------------
 * `records.file_of()` and `records.file_members()` (migrations 0226 and 0227)
 * are the walks, and they have to run in the database: the file view's whole
 * point is that finding a DA's three hundred documents is ONE statement, and a
 * walk implemented in TypeScript would be three hundred round trips wearing a
 * different hat.
 *
 * The LIST those walks read is code, in file-parts.ts, because that is where a
 * developer adding a sub-object is already looking, and because the same list
 * has to drive things SQL cannot: what the attachments controller will accept, and
 * which register a document is described under as it is uploaded. Migration 0226
 * says the same thing from the other end — `records.file_parent` is "a table
 * rather than a CASE so the completeness test can ask what is covered".
 *
 * So there is one list and two readers, and this service is the join between
 * them. It is not a seed file: a seed runs once, and a registry that changed in
 * the code but not in the database is a file view silently missing a branch on
 * every council that upgraded rather than installed.
 *
 * ---- Why it deactivates rather than deletes --------------------------------
 * A part removed from the code has documents attached to it in some council's
 * database. Deleting its `file_parent` row would orphan every one of them — they
 * would stop resolving to the DA and appear on no file at all, which is the exact
 * failure this package exists to end. Setting `is_active = false` takes it out of
 * the WALK while leaving the row visible to anybody asking what happened, and
 * `records.file_of` then treats those documents as their own file: still findable,
 * still sentenced, never silently gone.
 *
 * ---- Why once per process per council --------------------------------------
 * The registry changes when the code changes, which is when the process restarts.
 * Syncing on every file view would be a write on every read. The promise is
 * memoised, so a hundred concurrent requests on a cold process do one sync; a
 * failed sync is NOT memoised, so a database that was briefly unavailable is
 * retried rather than leaving this council's files broken until a restart.
 * ===========================================================================*/

@Injectable()
export class FileRegistryService implements OnModuleInit {
  private readonly log = new Logger('FileRegistry');
  private readonly synced = new Map<string, Promise<void>>();

  constructor(
    private readonly tenant: TenantService,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit(): void {
    /* ON THE ORDINARY MAINTENANCE TICK, AS WELL AS ON FIRST USE.
     *
     * Lazy-only would be an ordering hazard rather than an optimisation. The
     * SENTENCING PASS is a background job: it resolves every document's class
     * through `disposal.record_type_of`, which walks `records.file_parent`. If a
     * pass ran on an instance where nobody had yet opened a file, the walk would
     * find no parts, and a referral response would be sentenced as though it
     * belonged to a register called 'da_referral' — filed under nothing, on a
     * screen that would then show it as unclassified with no explanation.
     *
     * The tick reaches every council this instance serves, whether or not
     * anybody has opened one of its screens. It is free after the first: `ensure`
     * memoises the promise, so every later tick is a map lookup.
     */
    this.maintenance.onCouncilTick('records.file-registry', async (council) => {
      await this.ensure(council);
    });
  }

  /** Make sure this council's `records.file_parent` says what file-parts.ts says. */
  ensure(council: string): Promise<void> {
    const key = String(council || '').toUpperCase();
    const existing = this.synced.get(key);
    if (existing) return existing;
    const run = this.sync(council).catch((e) => {
      // Not memoised on failure — see the header.
      this.synced.delete(key);
      throw e;
    });
    this.synced.set(key, run);
    return run;
  }

  private async sync(council: string): Promise<void> {
    /* One statement, not one per part. The registry is unnested into a VALUES
     * set and upserted in a single round trip, so adding a part costs nothing at
     * boot and the whole sync is atomic: a council never sees half a registry,
     * which would be a file view missing a branch for as long as the gap lasted. */
    const rows = FILE_PARTS;
    await this.tenant.query(council,
      `WITH incoming AS (
         SELECT * FROM unnest(
                  $1::text[], $2::text[], $3::text[], $4::text[],
                  $5::text[], $6::text[], $7::text[])
              AS t(child_entity, child_table, parent_id_col, parent_entity,
                   label, part_label, part_name_expr)
       ),
       upserted AS (
         INSERT INTO records.file_parent
                (child_entity, child_table, parent_id_col, parent_entity, label, part_label, part_name_expr, is_active)
         SELECT child_entity, child_table, parent_id_col, parent_entity, label, part_label,
                NULLIF(part_name_expr, ''), true
           FROM incoming
         ON CONFLICT (child_entity) DO UPDATE
            SET child_table    = EXCLUDED.child_table,
                parent_id_col  = EXCLUDED.parent_id_col,
                parent_entity  = EXCLUDED.parent_entity,
                label          = EXCLUDED.label,
                part_label     = EXCLUDED.part_label,
                part_name_expr = EXCLUDED.part_name_expr,
                is_active      = true
         RETURNING child_entity
       )
       -- Withdrawn, not deleted. See the header: deleting the row would orphan
       -- every document already attached under it.
       UPDATE records.file_parent p
          SET is_active = false
        WHERE p.is_active
          AND p.child_entity NOT IN (SELECT child_entity FROM incoming)`,
      [rows.map((r) => r.childEntity), rows.map((r) => r.childTable),
       rows.map((r) => r.parentIdCol), rows.map((r) => r.parentEntity),
       rows.map((r) => r.label), rows.map((r) => r.partLabel),
       rows.map((r) => r.partNameExpr ?? '')]);
  }
}
