import { Injectable } from '@nestjs/common';
import { TenantService } from '../../database/tenant.service';
import { CATEGORY_REASON, holdExplain } from './disposal-run.sql';
import {
  CONFLICT_DETAIL_SQL, HOLD_CONFLICT_COUNT_SQL, RETENTION_CONFLICT_COUNT_SQL,
} from './erasure-conflict.sql';

/* =============================================================================
 * THE ERASURE / DISPOSAL CONFLICT, AS A SCREEN.
 *
 * erasure-conflict.sql.ts holds the reasoning and the SQL. Two things use it:
 *
 *   1. the privacy module's named rules, where it BLOCKS an erasure that would
 *      destroy a record under an unexpired retention (and one that is under a
 *      hold), with the written-override path the privacy module already has;
 *   2. this service, which is where a records officer can SEE the conflicts —
 *      per resident, and as a working list of erasure requests that are waiting
 *      on a retention to end.
 *
 * The second half is what stops the first half being a wall. A blocked erasure
 * that nobody can look at is a refusal in a different costume; a blocked erasure
 * with a date against it is an answer a council can give the resident: "not yet,
 * this record is required until 14 August 2031, and here is the class that says
 * so."
 * ===========================================================================*/

@Injectable()
export class DisposalErasureService {
  constructor(private readonly tenant: TenantService) {}

  /** Everything about one resident that a disposal sentence or a hold would
   *  stop an erasure destroying. */
  async conflicts(council: string, customerId: string) {
    const [retention] = await this.tenant.query<{ n: number }>(council, RETENTION_CONFLICT_COUNT_SQL, [customerId]);
    const [holds] = await this.tenant.query<{ n: number }>(council, HOLD_CONFLICT_COUNT_SQL, [customerId]);
    const rows = await this.tenant.query<any>(council, CONFLICT_DETAIL_SQL, [customerId]);

    const records = rows.map((r) => ({
      blobTable: r.blob_table, blobColumn: r.blob_column, rowId: r.row_id,
      title: r.title, registerCode: r.register_code, container: r.external_container,
      authorityNumber: r.authority_number, classNo: r.class_no, classDescription: r.class_description,
      disposalAction: r.disposal_action, dueOn: r.due_on,
      triggerCode: r.trigger_code, triggerDate: r.trigger_date,
      held: r.held,
      reason: r.held ? holdExplain(r) : (CATEGORY_REASON[r.base_category] || r.base_category),
      // The date the conflict ENDS, where there is one. This is the sentence a
      // council can put in a letter, and it is the difference between a refusal
      // and a "not yet".
      clearsOn: r.held ? null : r.due_on,
    }));

    return {
      customerId,
      retentionConflicts: Number(retention?.n ?? 0),
      holdConflicts: Number(holds?.n ?? 0),
      earliestClearDate: records.filter((r) => r.clearsOn).map((r) => r.clearsOn).sort()[0] ?? null,
      awaitingTrigger: records.filter((r) => !r.held && !r.dueOn).length,
      records,
      guidance: records.length
        ? 'These records cannot simply be destroyed on request: each one is under a retention the council is required '
          + 'to observe, or under a hold. The erasure of everything else proceeds. Tell the resident which categories '
          + 'survive and until when — and if the council decides a retention does not in fact apply, set the rule '
          + 'aside with a written reason, which is printed on the erasure certificate.'
        : 'Nothing this resident holds is under an unexpired retention or a hold. An erasure is not in conflict with '
          + 'the disposal schedule.',
    };
  }

  /**
   * THE WAITING LIST: erasure requests that are open, and what a retention is
   * still holding back.
   *
   * A council that reads the conflict the way this product suggests — retain,
   * tell the resident, and honour the request when the retention ends — needs
   * somewhere to see the requests that are waiting and the dates they clear.
   * Without it, "we will destroy it when we lawfully can" is a promise nobody
   * has written down anywhere, which is the same as not making it.
   *
   * Derived live rather than stored. A stored deferral would go stale the moment
   * a record is resentenced, a hold is placed or the request is withdrawn — and
   * a stale promise about destroying somebody's information is worse than none.
   */
  async waiting(council: string) {
    const requests = await this.tenant.query<any>(council,
      `SELECT id, request_number, customer_id, status, created_at
         FROM property.erasure_request
        WHERE status NOT IN ('completed','withdrawn','refused')
        ORDER BY created_at`);
    const out: any[] = [];
    for (const r of requests) {
      const [retention] = await this.tenant.query<{ n: number }>(council, RETENTION_CONFLICT_COUNT_SQL, [r.customer_id]);
      const [holds] = await this.tenant.query<{ n: number }>(council, HOLD_CONFLICT_COUNT_SQL, [r.customer_id]);
      const n = Number(retention?.n ?? 0) + Number(holds?.n ?? 0);
      if (!n) continue;
      const rows = await this.tenant.query<any>(council, CONFLICT_DETAIL_SQL, [r.customer_id]);
      const dates = rows.filter((x) => !x.held && x.due_on).map((x) => String(x.due_on).slice(0, 10)).sort();
      out.push({
        requestId: r.id, requestNumber: r.request_number, status: r.status, raisedAt: r.created_at,
        retentionConflicts: Number(retention?.n ?? 0),
        holdConflicts: Number(holds?.n ?? 0),
        earliestClearDate: dates[0] ?? null,
        // No date at all means the retention runs from an event that has not
        // happened yet. That is a normal, long-lived state (0215) and the honest
        // answer to the resident is that it is not measurable in years.
        awaitingTrigger: rows.filter((x) => !x.held && !x.due_on).length,
      });
    }
    return { requests: out, count: out.length };
  }
}
