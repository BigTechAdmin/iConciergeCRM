import { Injectable, BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { resolveSource, buildSql, validateDef, catalogue, dataPermissionForSource, Runner } from './lowcode.query';
import { hasPermission } from '../auth/auth.decorators';

/**
 * LowcodeQueryService — the metadata API for configurable QUERIES / LISTS.
 * Same draft → published lifecycle as screens. Runtime execution goes through the
 * allow-listed, parameterised query engine only. Sources are curated OR
 * auto-discovered from the schema; some filters are user-entered at runtime.
 */
@Injectable()
export class LowcodeQueryService {
  constructor(private readonly tenant: TenantService) {}

  private runner(council: string): Runner { return (sql, params) => this.tenant.query(council, sql, params || []); }

  /* =========================================================================
   * THE DATA PERMISSION, IN ONE PLACE, FOR EVERY PATH THAT TOUCHES A SOURCE.
   *
   * WHY THIS USED TO BE ON run() AND NOT ON runDefinition(), WHICH IS THE
   * DEFECT. The hole that was found and fixed was the published-query RUNTIME:
   * /api/meta/runtime/queries had no permission decorator at all, and the fix
   * was scoped to it — `lowcode.run` on the controller plus this check inside
   * run() and publishedList(). runDefinition() lives under the BUILDER
   * controller, which already carried @PermModule('lowcode'), so it looked
   * gated; and the builder is described in lowcode.controller.ts as "an
   * administration function", which reads as though `lowcode.edit` were an
   * administrator's permission and a second check therefore redundant.
   *
   * It is not. Migration 0127 grants `lowcode.*` to the shipped
   * `records_officer` role, so the builder is held by an ordinary registers
   * officer, not only by an administrator. And the whole premise of
   * dataPermissionForSource is that "may configure lists" is a DIFFERENT
   * question from "may read this data" — an argument that applies to previewing
   * a definition exactly as it applies to running a published one. A preview
   * that can read what a run cannot is not a preview, it is the bypass with a
   * different URL.
   *
   * There is a second, duller reason it was missed, worth naming so it is not
   * reintroduced: run() LOADS the definition from the database, so the check has
   * an obvious home beside the load. runDefinition() takes the definition
   * straight from the request body and has no load step, so there was no line
   * the check naturally attached to. That is a shape-of-the-code reason, not a
   * security one.
   *
   * So it lives here, and `permissions` is a REQUIRED argument on every method
   * that resolves a source. An optional permission set whose absence skips the
   * check is the same latent defect in a different place: it makes forgetting
   * silent, and the compiler cannot help. publishedList keeps its optional set
   * on purpose — it returns a list of NAMES and documents why.
   * ======================================================================= */
  private assertMaySee(permissions: string[], source: any, verb: string): void {
    const need = dataPermissionForSource(String(source ?? ''));
    if (!hasPermission(permissions, need)) {
      throw new ForbiddenException(`You don't have permission to ${verb} (${need} required)`);
    }
  }

  /* A list that brings in RELATED DATA reads a second table, so the caller must
     be allowed to read that table too: the same permission its own list would
     need. Checked on every path that resolves a definition. */
  private async resolveFor(council: string, permissions: string[], def: any, verb: string) {
    const resolved = await resolveSource(this.runner(council), def?.source, permissions, { joins: Array.isArray(def?.joins) ? def.joins : [] });
    for (const t of resolved?.joinTables || []) this.assertMaySee(permissions, t, verb);
    return resolved;
  }

  catalogue(council: string, permissions: string[]) {
    return catalogue(this.runner(council), (code) => hasPermission(permissions, dataPermissionForSource(code)), permissions);
  }

  private async validateAgainstSource(council: string, permissions: string[], def: any) {
    const resolved = await this.resolveFor(council, permissions, def, 'build a list over this data');
    return { resolved, ...validateDef(resolved, def) };
  }

  /* The BUILDER's own list and detail are filtered by the same data permission,
     for the reason publishedList states and the catalogue comment repeats: a
     saved list's name and its source_code are a disclosure of their own
     ("Tendered Prices By Panel Score → table:gov_report_section"), and an entry
     that can be opened but never run or edited is only a way of finding out what
     a council keeps. A caller who may not read the source cannot save over it
     either, so there is nothing they could usefully do with the row. */
  async list(council: string, permissions: string[]) {
    const rows = await this.tenant.query<any>(council,
      `SELECT q.id, q.key, q.name, q.source_code AS "sourceCode", q.description, q.updated_at AS "updatedAt",
              (SELECT version FROM meta.query_version v WHERE v.query_id=q.id AND v.state='published') AS "publishedVersion",
              (SELECT version FROM meta.query_version v WHERE v.query_id=q.id AND v.state='draft')     AS "draftVersion"
         FROM meta.query q ORDER BY q.name`);
    return rows.filter((r) => hasPermission(permissions, dataPermissionForSource(r.sourceCode)));
  }

  async get(council: string, key: string, permissions: string[]) {
    const q = (await this.tenant.query<any>(council, `SELECT id, key, name, source_code AS "sourceCode", description FROM meta.query WHERE key=$1`, [key]))[0];
    if (!q) throw new NotFoundException('Query not found');
    this.assertMaySee(permissions, q.sourceCode, 'open a list over this data');
    const versions = await this.tenant.query<any>(council,
      `SELECT version, state, definition, notes, published_at AS "publishedAt", created_at AS "createdAt"
         FROM meta.query_version WHERE query_id=$1 ORDER BY version DESC`, [q.id]);
    return { ...q, draft: versions.find((v) => v.state === 'draft') || null, published: versions.find((v) => v.state === 'published') || null, versions };
  }

  history(council: string, key: string) {
    return this.tenant.query(council,
      `SELECT v.version, v.state, v.notes, v.published_at AS "publishedAt", v.created_at AS "createdAt"
         FROM meta.query_version v JOIN meta.query q ON q.id=v.query_id WHERE q.key=$1 ORDER BY v.version DESC`, [key]);
  }

  /* Validating and SAVING a definition read no rows, so neither of them can leak
     a closed session on its own. They are gated all the same, because a list
     nobody may run is a list nobody should be able to build: it would be saved,
     published, put on a menu, and then refuse at the point of use, which is the
     failure the publishedList comment below is already about. Gating validate
     also closes a small existence oracle — it answers with the resolved source's
     LABEL, so it will confirm a table the catalogue has just withheld. */
  async validate(council: string, permissions: string[], def: any) {
    this.assertMaySee(permissions, def?.source, 'build a list over this data');
    const { resolved, ok, errors } = await this.validateAgainstSource(council, permissions, def);
    return { ok, errors, source: resolved?.label };
  }

  async saveDraft(council: string, userId: string | null, permissions: string[], dto: any) {
    this.assertMaySee(permissions, dto?.definition?.source, 'build a list over this data');
    const key = String(dto?.key || '').trim();
    if (!/^[a-z][a-z0-9_]*$/i.test(key)) throw new BadRequestException('A query key (letters, numbers, underscore) is required');
    const def = dto?.definition || {};
    const v = await this.validateAgainstSource(council, permissions, def);
    if (!v.ok) throw new BadRequestException({ message: 'The query is not valid', errors: v.errors });
    await this.tenant.withUser(council, userId, async (c) => {
      let q = (await c.query(`SELECT id FROM meta.query WHERE key=$1`, [key])).rows[0];
      if (!q) q = (await c.query(`INSERT INTO meta.query (key, name, source_code, description, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$5) RETURNING id`,
        [key, dto.name || key, def.source, dto.description || null, userId])).rows[0];
      else await c.query(`UPDATE meta.query SET name=COALESCE($2,name), source_code=$3, description=COALESCE($4,description), updated_by=$5 WHERE id=$1`, [q.id, dto.name || null, def.source, dto.description || null, userId]);
      const existing = (await c.query(`SELECT id FROM meta.query_version WHERE query_id=$1 AND state='draft'`, [q.id])).rows[0];
      const defJson = JSON.stringify(def);
      if (existing) await c.query(`UPDATE meta.query_version SET definition=$2::jsonb, notes=$3 WHERE id=$1`, [existing.id, defJson, dto.notes || null]);
      else {
        const nextVer = (await c.query(`SELECT COALESCE(max(version),0)+1 AS n FROM meta.query_version WHERE query_id=$1`, [q.id])).rows[0].n;
        await c.query(`INSERT INTO meta.query_version (query_id, version, state, definition, notes, created_by) VALUES ($1,$2,'draft',$3::jsonb,$4,$5)`, [q.id, nextVer, defJson, dto.notes || null, userId]);
      }
    });
    return this.get(council, key, permissions);
  }

  async publish(council: string, userId: string | null, key: string, notes?: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const q = (await c.query(`SELECT id FROM meta.query WHERE key=$1`, [key])).rows[0];
      if (!q) throw new NotFoundException('Query not found');
      const draft = (await c.query(`SELECT id, version, definition FROM meta.query_version WHERE query_id=$1 AND state='draft'`, [q.id])).rows[0];
      if (!draft) throw new BadRequestException('There is no draft to publish');
      /* THE EMPTY PERMISSION SET IS CORRECT HERE, and it is the one place in this
         service where it is. Publishing reads no rows: this call only asks whether
         the stored definition still names columns the source has. The guarded
         columns (BODY_GUARDED in lowcode.query.ts) rewrite an expression and a
         label and never change the KEY set, so validation cannot come out
         differently for one reader than another — and the safest set to ask with
         is the one that may read nothing. Every method that RESOLVES a source in
         order to read rows passes the signed-in reader's own set, for the reason
         assertMaySee above is about. */
      const v = await this.validateAgainstSource(council, [], draft.definition);
      if (!v.ok) throw new BadRequestException({ message: 'Cannot publish an invalid query', errors: v.errors });
      await c.query(`UPDATE meta.query_version SET state='archived' WHERE query_id=$1 AND state='published'`, [q.id]);
      await c.query(`UPDATE meta.query_version SET state='published', published_at=now(), published_by=$2, notes=COALESCE($3,notes) WHERE id=$1`, [draft.id, userId, notes || null]);
      return { key, version: draft.version };
    });
  }

  async unpublish(council: string, userId: string | null, key: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const q = (await c.query(`SELECT id FROM meta.query WHERE key=$1`, [key])).rows[0];
      if (!q) throw new NotFoundException('Query not found');
      const r = await c.query(`UPDATE meta.query_version SET state='archived' WHERE query_id=$1 AND state='published'`, [q.id]);
      if (!r.rowCount) throw new BadRequestException('This query is not currently published');
      return { key, unpublished: true };
    });
  }

  async rollback(council: string, userId: string | null, key: string, toVersion: number) {
    return this.tenant.withUser(council, userId, async (c) => {
      const q = (await c.query(`SELECT id FROM meta.query WHERE key=$1`, [key])).rows[0];
      if (!q) throw new NotFoundException('Query not found');
      const src = (await c.query(`SELECT definition FROM meta.query_version WHERE query_id=$1 AND version=$2`, [q.id, toVersion])).rows[0];
      if (!src) throw new NotFoundException(`Version ${toVersion} not found`);
      await c.query(`DELETE FROM meta.query_version WHERE query_id=$1 AND state='draft'`, [q.id]);
      await c.query(`UPDATE meta.query_version SET state='archived' WHERE query_id=$1 AND state='published'`, [q.id]);
      const nextVer = (await c.query(`SELECT COALESCE(max(version),0)+1 AS n FROM meta.query_version WHERE query_id=$1`, [q.id])).rows[0].n;
      await c.query(`INSERT INTO meta.query_version (query_id, version, state, definition, notes, created_by, published_by, published_at) VALUES ($1,$2,'published',$3::jsonb,$4,$5,$5,now())`,
        [q.id, nextVer, JSON.stringify(src.definition), `Rolled back to v${toVersion}`, userId]);
      return { key, version: nextVer, rolledBackFrom: toVersion };
    });
  }

  async remove(council: string, userId: string | null, key: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`DELETE FROM meta.query WHERE key=$1 RETURNING id`, [key]);
      if (!r.rowCount) throw new NotFoundException('Query not found');
      return { key, deleted: true };
    });
  }

  // ---- run (preview a definition, or run a published query) ------------------
  /**
   * Execute a definition that has not been published — the builder's preview.
   *
   * Subject to the SAME data permission run() enforces; see assertMaySee above
   * for what was reachable here and why the check was on one method and not the
   * other. The check is a regex and a set lookup, once per request, and adds no
   * round trip and nothing per row.
   */
  async runDefinition(council: string, permissions: string[], def: any, runtimeParams: Record<string, any> = {}) {
    this.assertMaySee(permissions, def?.source, 'run a list over this data');
    const resolved = await this.resolveFor(council, permissions, def, 'run a list over this data');
    const v = validateDef(resolved, def);
    if (!v.ok) throw new BadRequestException({ message: 'The query is not valid', errors: v.errors });
    const built = buildSql(resolved!, def, runtimeParams);
    const rows = await this.tenant.query(council, built.sql, built.params);
    return { columns: built.columns.map((c) => ({ key: c.key, label: c.label, type: c.type })), rows, params: built.runtimeFilters, presentation: presentationOf(def) };
  }

  /**
   * The published lists this person may actually run.
   *
   * Filtered by the SAME data permission `run` enforces, rather than listing
   * everything and refusing on click. A list of report names is itself a small
   * disclosure ("Hardship Applications 2026", "Staff On Performance Plans"), and
   * a menu full of entries that all answer 403 is a worse experience than a
   * menu that shows what you can use. `permissions` is optional so an internal
   * caller (or a council that has not yet upgraded a role) is not broken by it;
   * the runtime controller always passes the signed-in user's set.
   */
  async publishedList(council: string, permissions?: string[]) {
    const rows = await this.tenant.query<any>(council,
      `SELECT q.key, q.name, q.source_code AS "sourceCode", v.version
         FROM meta.query q JOIN meta.query_version v ON v.query_id=q.id AND v.state='published'
        WHERE q.is_active ORDER BY q.name`);
    if (!permissions) return rows;
    return rows.filter((r) => hasPermission(permissions, dataPermissionForSource(r.sourceCode)));
  }

  async run(council: string, key: string, permissions: string[], runtimeParams: Record<string, any> = {}) {
    const row = (await this.tenant.query<any>(council,
      `SELECT q.name, v.version, v.definition FROM meta.query q JOIN meta.query_version v ON v.query_id=q.id AND v.state='published'
        WHERE q.key=$1 AND q.is_active`, [key]))[0];
    if (!row) throw new NotFoundException('This list is not available');
    // The published query carries the permission of the data it reads — see
    // dataPermissionForSource. Checked HERE rather than in the controller
    // because only the stored definition knows which table it is about, and the
    // guard cannot see that at routing time. `permissions` is required rather
    // than optional: it used to be optional, and "undefined means skip" is how
    // the preview route next door ended up with no check at all.
    this.assertMaySee(permissions, row.definition?.source, 'run this list');
    const resolved = await this.resolveFor(council, permissions, row.definition, 'run this list');
    const built = buildSql(resolved!, row.definition, runtimeParams);
    const rows = await this.tenant.query(council, built.sql, built.params);
    return { key, name: row.name, version: row.version, columns: built.columns.map((c) => ({ key: c.key, label: c.label, type: c.type })), rows, params: built.runtimeFilters, presentation: presentationOf(row.definition) };
  }
}

/** How the screen should draw a result: the chart and whether the list, the
 *  chart or both are shown (11 November). Read from the definition only. */
function presentationOf(def: any): { chart: { type: string; label?: string; value?: string } | null; layout: 'list' | 'chart' | 'both' } {
  const t = def?.chart?.type;
  const chart = ['bar', 'line', 'pie', 'donut'].includes(t) ? { type: t, label: def.chart.label || undefined, value: def.chart.value || undefined } : null;
  const layout = def?.layout === 'chart' || def?.layout === 'both' ? def.layout : (chart ? 'both' : 'list');
  return { chart, layout: chart ? layout : 'list' };
}
