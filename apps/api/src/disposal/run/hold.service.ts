import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../../database/tenant.service';
import { candidateSql, holdExplain } from './disposal-run.sql';

/* =============================================================================
 * HOLDS — the control that turns "we destroy on schedule" into "we destroy
 * lawfully".
 *
 * A GIPA application, litigation, an investigation or an audit freezes disposal
 * of what it covers regardless of what the authority says. This is the control
 * most often missing from a recordkeeping system, and its absence is not a
 * theoretical risk: a system without it will, eventually and automatically,
 * destroy the exact records somebody has just applied for. That is why holds
 * were built before anything that destroys, and why the resolution they use
 * lives in disposal-run.sql.ts as ONE query shared with the execution path.
 *
 * FIVE SCOPES, DELIBERATELY COARSE
 * -----------------------------------------------------------------------------
 * A GIPA officer who has just received an application has minutes and a
 * description, not a list of row ids. "Everything about 12 Smith Street" and
 * "the whole complaints register" are the shapes a real hold arrives in, so
 * `container` and `register` exist precisely so that a hold can be placed
 * before anybody knows exactly what it covers. A hold that could only be placed
 * per record would be placed too late or not at all.
 *
 * RELEASED, NEVER DELETED
 * -----------------------------------------------------------------------------
 * A hold that stopped a destruction is evidence: it is the answer to "why does
 * the council still hold this?" and equally to "why was this destroyed the week
 * after the hold lapsed?". `release()` therefore stamps who released it, when,
 * and why, and there is no delete endpoint at all. An expired hold behaves the
 * same way — it stops holding on its expiry date and the row stays.
 * ===========================================================================*/

const KINDS = ['gipa', 'legal', 'investigation', 'audit', 'complaint', 'other'];
const SCOPES = ['register', 'class', 'container', 'record', 'everything'];

@Injectable()
export class HoldService {
  constructor(private readonly tenant: TenantService) {}

  /**
   * Place a hold.
   *
   * Every refusal here is a sentence rather than a constraint violation. The
   * schema enforces the same rules (hold_scope_named_chk), and it must — a hold
   * placed straight into the database by a script is subject to it too — but a
   * records officer typing a GIPA reference into a screen deserves to be told
   * "a hold over a container has to name the container" rather than shown
   * `new row for relation "hold" violates check constraint`.
   */
  async place(council: string, userId: string | null, dto: any) {
    const kind = String(dto?.kind || '').trim().toLowerCase();
    const scope = String(dto?.scopeKind || '').trim().toLowerCase();
    const reason = String(dto?.reason || '').trim();
    if (!KINDS.includes(kind)) throw new BadRequestException(`A hold has to say what kind it is: ${KINDS.join(', ')}.`);
    if (!SCOPES.includes(scope)) throw new BadRequestException(`A hold has to say what it covers: ${SCOPES.join(', ')}.`);
    if (!reason) {
      throw new BadRequestException(
        'A hold needs a reason. It is the answer to "why does the council still hold this?" years later, and to '
        + '"why was this destroyed the week after?" — neither question is answerable by a hold with no words on it.');
    }

    const register = scope === 'register' ? String(dto?.registerCode || '').trim() : null;
    const classId = scope === 'class' ? (dto?.classId || null) : null;
    const container = scope === 'container' ? String(dto?.container || '').trim() : null;
    const blobTable = scope === 'record' ? String(dto?.blobTable || '').trim() : null;
    const blobColumn = scope === 'record' ? String(dto?.blobColumn || '').trim() : null;
    const rowId = scope === 'record' ? (dto?.rowId || null) : null;

    if (scope === 'register' && !register) throw new BadRequestException('A hold over a register has to name the register.');
    if (scope === 'class' && !classId) throw new BadRequestException('A hold over a disposal class has to name the class.');
    if (scope === 'container' && !container) {
      throw new BadRequestException('A hold over a container has to name it — the property number, assessment number or customer number the records are filed against.');
    }
    if (scope === 'record' && (!blobTable || !blobColumn || !rowId)) {
      throw new BadRequestException('A hold over a single record has to name the table, the column and the row.');
    }

    const expires = dto?.expiresOn ? String(dto.expiresOn).slice(0, 10) : null;
    if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) throw new BadRequestException('The expiry date has to be a date (YYYY-MM-DD).');

    const id = (await this.tenant.withUser(council, userId, async (c) => (await c.query(
      `INSERT INTO disposal.hold (reference, kind, reason, scope_kind, register_code, class_id, container,
                                  blob_table, blob_column, row_id, placed_by, expires_on)
            VALUES ($1,$2,$3,$4,$5,$6::uuid,$7,$8,$9,$10::uuid,$11::uuid,$12::date)
         RETURNING id`,
      [String(dto?.reference || '').trim() || null, kind, reason, scope, register, classId, container,
       blobTable, blobColumn, rowId, userId, expires])).rows[0].id))!;

    // Read back through the same SELECT every other caller uses, then say how
    // much this hold actually catches. A hold placed against a mistyped
    // container catches nothing, and the moment to discover that is now — not
    // when the destruction it was supposed to stop has already run.
    const placed = await this.getOne(council, id);
    return { ...placed, coveredNow: placed.coverage.count };
  }

  /**
   * ONE SELECT for every read of a hold, and `active` is computed BY THE
   * DATABASE inside it.
   *
   * Deciding in JavaScript whether a hold has expired would be a second opinion
   * about the one thing this module must have only one opinion on. It is also
   * how it would go wrong in practice: `expires_on` is a DATE, node-postgres
   * hands it back as a JavaScript Date, and comparing that to a yyyy-mm-dd
   * string compares "Wed Jan 01 2020" — so an expired hold would read as IN
   * FORCE on the screen while the disposal run correctly treated it as lapsed.
   * A screen that says a record is protected when it is not is the worst
   * possible direction for this particular error.
   */
  private readonly SELECT = `
    SELECT h.*, pu.display_name AS placed_by_name, ru.display_name AS released_by_name,
           c.class_no, a.number AS authority_number,
           (h.released_at IS NULL
            AND (h.expires_on IS NULL OR h.expires_on >= current_date)) AS active
      FROM disposal.hold h
      LEFT JOIN platform.app_user pu ON pu.id = h.placed_by
      LEFT JOIN platform.app_user ru ON ru.id = h.released_by
      LEFT JOIN disposal.class c ON c.id = h.class_id
      LEFT JOIN disposal.authority a ON a.id = c.authority_id`;

  /** Every hold, newest first. Released ones are included and marked. */
  async list(council: string, opts: { active?: boolean } = {}) {
    const rows = await this.tenant.query<any>(council,
      `${this.SELECT}
        WHERE ($1::bool IS NOT TRUE
               OR (h.released_at IS NULL AND (h.expires_on IS NULL OR h.expires_on >= current_date)))
        ORDER BY h.placed_at DESC`,
      [opts.active ?? null]);
    return rows.map((r) => this.shape(r));
  }

  async getOne(council: string, id: string) {
    const row = (await this.tenant.query<any>(council, `${this.SELECT} WHERE h.id = $1`, [id]))[0];
    if (!row) throw new NotFoundException('Hold not found');
    return { ...this.shape(row), coverage: await this.coverage(council, id) };
  }

  /**
   * Release a hold. Never a delete.
   *
   * Releasing is the moment a record becomes destroyable again, so it is the
   * moment that most needs a name against it. `release_reason` is required for
   * the same reason `reason` is.
   */
  async release(council: string, userId: string | null, id: string, dto: any) {
    const why = String(dto?.reason || '').trim();
    if (!why) throw new BadRequestException('Releasing a hold makes records destroyable again. Say why it is being released.');
    return this.tenant.withUser(council, userId, async (c) => {
      const row = (await c.query(`SELECT * FROM disposal.hold WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!row) throw new NotFoundException('Hold not found');
      if (row.released_at) throw new BadRequestException('That hold has already been released.');
      await c.query(
        `UPDATE disposal.hold SET released_at = now(), released_by = $2::uuid, release_reason = $3
          WHERE id = $1`, [id, userId, why]);
      return this.shape((await c.query(`${this.SELECT} WHERE h.id = $1`, [id])).rows[0]);
    });
  }

  /**
   * WHAT THIS HOLD IS CURRENTLY STOPPING.
   *
   * Answered by running the SAME candidate query the due list and the execution
   * path run, then keeping the rows this hold is the one that caught. Written
   * this way rather than as a second query that re-implements the five scopes,
   * because a coverage screen that disagreed with the run would be worse than
   * no coverage screen: it would be a reassurance nobody could rely on.
   */
  async coverage(council: string, holdId: string, limit = 50) {
    // `AND h.id = $2` narrows the shared hold resolution to THIS hold. Asking
    // "which hold caught this record?" and filtering the answer would report
    // nothing for any hold that is not the oldest one covering a record — so a
    // second, newer hold over the same property would say it covered nothing.
    const sql = candidateSql(`s.state <> 'disposed'`, '$1', 'AND h.id = $2::uuid');
    const rows = await this.tenant.query<any>(council,
      `SELECT * FROM (${sql}) x WHERE x.held ORDER BY x.due_on NULLS LAST LIMIT $3`,
      [0, holdId, limit + 1]);
    const total = (await this.tenant.query<{ n: number }>(council,
      `SELECT count(*)::int AS n FROM (${sql}) x WHERE x.held`, [0, holdId]))[0];
    return {
      count: Number(total?.n ?? 0),
      records: rows.slice(0, limit).map((r) => ({
        blobTable: r.blob_table, blobColumn: r.blob_column, rowId: r.row_id,
        title: r.title, registerCode: r.register_code, container: r.external_container,
        classNo: r.class_no, authorityNumber: r.authority_number,
        dueOn: r.due_on, wouldBe: r.base_category,
      })),
      truncated: rows.length > limit,
    };
  }

  private shape(r: any) {
    const active = r.active === true;
    return {
      id: r.id, reference: r.reference, kind: r.kind, reason: r.reason,
      scopeKind: r.scope_kind, registerCode: r.register_code, classId: r.class_id,
      classNo: r.class_no ?? null, authorityNumber: r.authority_number ?? null,
      container: r.container, blobTable: r.blob_table, blobColumn: r.blob_column, rowId: r.row_id,
      placedBy: r.placed_by, placedByName: r.placed_by_name ?? null, placedAt: r.placed_at,
      expiresOn: r.expires_on, releasedAt: r.released_at, releasedBy: r.released_by,
      releasedByName: r.released_by_name ?? null, releaseReason: r.release_reason,
      active,
      // An expired hold is not a released one and the difference matters: it
      // lapsed on its own and nobody decided anything.
      state: r.released_at ? 'released' : (active ? 'in_force' : 'expired'),
      explain: holdExplain({ hold_kind: r.kind, hold_reference: r.reference, hold_reason: r.reason, hold_scope: r.scope_kind }),
    };
  }
}
