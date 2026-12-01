import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { OUTCOME_ENTITIES, OutcomeEntity } from './outcome-facts';

/* =============================================================================
 * PUBLISHING THE FACT VOCABULARY WHERE A COUNCIL CAN BUILD RULES OUT OF IT.
 *
 * The list lives in outcome-facts.ts, in code, because every fact is a SQL
 * expression that has to be reviewed beside the sentence describing what it
 * means. `disposal.outcome_fact` is the PUBLICATION of that list: what the rule
 * editor offers, what a rule's `fact_code` is checked against, and — through
 * `allowed_values` — the closed set a rule is built by CHOOSING from rather than
 * by typing a string that silently matches nothing for ever.
 *
 * It is exactly the shape of FileRegistryService, and for exactly its reasons:
 *
 *   • NOT A SEED. A seed runs once. A vocabulary that gained a fact in the code
 *     and not in the database is a rule editor missing an option on every
 *     council that upgraded rather than installed, with nothing to show why.
 *
 *   • DEACTIVATES, NEVER DELETES. A fact withdrawn from the code has rules
 *     written on it in some council's database. Deleting the row would leave
 *     those rules naming nothing, and a rule that names nothing MATCHES nothing
 *     — silently, which is the failure this whole module is built to avoid.
 *     `is_active = false` keeps it visible, the evaluator reports it as
 *     unanswerable, and the rule shows on the screen as broken rather than as
 *     working.
 *
 *   • ONCE PER PROCESS PER COUNCIL, memoised, and NOT memoised on failure, so a
 *     database that was briefly unavailable is retried rather than leaving this
 *     council's rule editor empty until somebody restarts the API.
 *
 * WHY THE ALLOWED VALUES ARE READ FROM THE COUNCIL'S OWN CATALOGUE. A council
 * renames a status; a rule built on the old code goes on being displayed as
 * configured and goes on matching nothing. Reading the live catalogue at
 * publication time means the editor offers what the register actually contains,
 * and the values that no longer exist are visible as values no longer offered.
 * ===========================================================================*/

@Injectable()
export class OutcomeFactService implements OnModuleInit {
  private readonly log = new Logger('OutcomeFacts');
  private readonly synced = new Map<string, Promise<void>>();

  constructor(
    private readonly tenant: TenantService,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit(): void {
    /* On the ordinary maintenance tick as well as on first use. Lazy-only would
     * mean the vocabulary appeared the first time somebody opened the rules
     * screen — which is the screen that is empty until it does. Free after the
     * first tick: `ensure` memoises the promise. */
    this.maintenance.onCouncilTick('disposal.outcome-facts', async (council) => {
      await this.ensure(council);
    });
  }

  ensure(council: string): Promise<void> {
    const key = String(council || '').toUpperCase();
    const existing = this.synced.get(key);
    if (existing) return existing;
    const run = this.sync(council).catch((e) => {
      this.synced.delete(key);
      throw e;
    });
    this.synced.set(key, run);
    return run;
  }

  /** Make this council's `disposal.outcome_fact` say what outcome-facts.ts says. */
  private async sync(council: string): Promise<void> {
    const rows: Array<{
      entity: string; code: string; label: string; description: string;
      kind: string; allowed: string[] | null;
    }> = [];

    for (const e of OUTCOME_ENTITIES) {
      for (const f of e.facts) {
        rows.push({
          entity: e.entityCode, code: f.code, label: f.label,
          description: f.description, kind: f.kind,
          allowed: await this.allowedValues(council, e, f.allowedSql ?? null),
        });
      }
    }

    /* One statement, not one per fact: a council never sees half a vocabulary,
     * which would be a rule editor offering three of the four facts a shipped
     * rule is written on. */
    await this.tenant.query(council,
      `WITH incoming AS (
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[])
              AS t(entity_code, fact_code, label, description, value_kind, allowed)
       ),
       upserted AS (
         INSERT INTO disposal.outcome_fact
                (entity_code, fact_code, label, description, value_kind, allowed_values, is_active)
         SELECT entity_code, fact_code, label, description, value_kind,
                CASE WHEN allowed = 'null'::jsonb THEN NULL
                     ELSE ARRAY(SELECT jsonb_array_elements_text(allowed)) END,
                true
           FROM incoming
         ON CONFLICT (entity_code, fact_code) DO UPDATE
            SET label = EXCLUDED.label,
                description = EXCLUDED.description,
                value_kind = EXCLUDED.value_kind,
                allowed_values = EXCLUDED.allowed_values,
                is_active = true
         RETURNING entity_code, fact_code
       )
       -- Withdrawn, not deleted. See the header: a council may have rules on it.
       UPDATE disposal.outcome_fact f
          SET is_active = false
        WHERE f.is_active
          AND NOT EXISTS (SELECT 1 FROM incoming i
                           WHERE i.entity_code = f.entity_code AND i.fact_code = f.fact_code)`,
      [rows.map((r) => r.entity), rows.map((r) => r.code), rows.map((r) => r.label),
       rows.map((r) => r.description), rows.map((r) => r.kind),
       rows.map((r) => JSON.stringify(r.allowed))]);
  }

  /**
   * The closed set of values for one fact, read from the council's own
   * catalogue.
   *
   * A catalogue query that FAILS returns null — the set is open rather than
   * empty. An empty `allowed_values` would read as "this fact can take no
   * values", which would make the rule editor refuse to build a rule on a fact
   * that is answering perfectly well; open is the honest degradation.
   */
  private async allowedValues(council: string, e: OutcomeEntity, sql: string | null): Promise<string[] | null> {
    if (!sql) return null;
    try {
      const rows = await this.tenant.query<any>(council, sql);
      const vals = rows.map((r) => String(Object.values(r)[0] ?? '')).filter(Boolean);
      return vals.length ? vals : null;
    } catch (err: any) {
      this.log.warn(`Could not read the value list for ${e.entityCode}.${sql.slice(0, 40)}…: ${err?.message ?? err}`);
      return null;
    }
  }
}
