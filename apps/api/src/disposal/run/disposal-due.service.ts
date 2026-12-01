import { Injectable } from '@nestjs/common';
import { TenantService } from '../../database/tenant.service';
import { CATEGORY_LABEL, CATEGORY_REASON, candidateSql, holdExplain } from './disposal-run.sql';
import { registerLabel } from '../../records/record-registers';
import { awaitingPhrase, retentionPhrase, triggerLines } from '../disposal.vocabulary';

/* =============================================================================
 * THE DUE LIST — the records officer's working screen.
 *
 * Four questions, one query: what is DUE, what is COMING, what is waiting on a
 * TRIGGER, and what needs a person to REVIEW it. Plus the fifth that matters
 * most and is usually left out — what is NOT here, and why.
 *
 * ===================== WHY EXCLUSIONS ARE ROWS, NOT ABSENCES ================
 *
 * The dangerous version of this screen is the one that shows a clean list of
 * fourteen things and says nothing about the two hundred it filtered out. A
 * records officer reading it concludes the council has fourteen records to deal
 * with. In fact it may have two hundred sitting under an authority whose classes
 * were never loaded, or under a hold nobody remembers placing, or in the custody
 * of an EDRMS — and the difference between "nothing to do" and "nothing I am
 * ALLOWED to do" is the whole job.
 *
 * So every exclusion comes back as a row with a category and a reason:
 *
 *   held                  a hold beats a due date, always
 *   edrms                 not ours to dispose of — the EDRMS holds the disposal
 *   authority_not_loaded  no classes were loaded, so no period can be relied on
 *   authority_superseded  a superseded authority cannot authorise a destruction
 *   not_destroy           retained, transferred, or a State archive
 *   outcome_review        safety rule 1 — an outcome moved the file onto a class
 *                         whose period had already ended, and it is held back
 *                         until a records officer has looked at it
 *   review                a class where no date falls due on its own
 *   undescribed           nothing could evidence the destruction afterwards
 *
 * ONLY `due` IS PROPOSABLE. Everything else on this screen is information.
 * ===========================================================================*/

/** How far ahead "coming up" looks, in days. A quarter: long enough that a
 *  records officer plans a disposal run rather than reacting to one.
 *
 *  EXPORTED so the authorities screen's "due now" can be computed from the SAME
 *  candidate query with the same horizon. It does not change what `due` means —
 *  a due date on or before today is due whatever the horizon is — but a second
 *  copy of the number would be a second thing to keep in step for no reason. */
export const DEFAULT_HORIZON = Number(process.env.DISPOSAL_HORIZON_DAYS ?? 90);

/** The most rows one screenful returns. The counts are exact regardless — the
 *  cap is on what is drawn, never on what is counted, because a screen that
 *  silently showed the first 500 of 40,000 would be read as "500". */
const PAGE = 500;

export interface DueFilter {
  registerCode?: string | null;
  authorityNumber?: string | null;
  classId?: string | null;
  dueBefore?: string | null;
  category?: string | null;
  horizonDays?: number | null;
  limit?: number | null;
}

/** The optional filters, as ONE fragment used by the list, the counts and the
 *  proposal — so a run can never be proposed over a wider set than the screen
 *  that was being looked at. */
const FILTER_WHERE = `
  s.state <> 'disposed'
  AND ($2::text IS NULL OR m.register_code = $2)
  AND ($3::text IS NULL OR upper(a.number) = upper($3))
  AND ($4::uuid IS NULL OR s.class_id = $4::uuid)
  AND ($5::date IS NULL OR s.due_on <= $5::date)`;

@Injectable()
export class DisposalDueService {
  constructor(private readonly tenant: TenantService) {}

  /** The bind parameters FILTER_WHERE expects, in order, after the horizon. */
  params(f: DueFilter): any[] {
    return [
      Number.isFinite(Number(f.horizonDays)) && Number(f.horizonDays) >= 0 ? Number(f.horizonDays) : DEFAULT_HORIZON,
      f.registerCode?.trim() || null,
      f.authorityNumber?.trim() || null,
      f.classId || null,
      f.dueBefore ? String(f.dueBefore).slice(0, 10) : null,
    ];
  }

  /** The candidate query with this screen's filters bound. Shared with the
   *  proposal (DisposalRunService.propose) so the two cannot select differently. */
  sql(): string { return candidateSql(FILTER_WHERE, '$1'); }

  async list(council: string, f: DueFilter = {}) {
    const base = this.sql();
    const p = this.params(f);
    const limit = Math.min(Math.max(Number(f.limit) || PAGE, 1), PAGE);

    /* The per-leg columns are added OUTSIDE the limit, on the rows that will
     * actually be drawn. They are three function calls per row, and the counts
     * below run over every sentence a council holds — four hundred thousand of
     * them — so paying for them there would turn a screen into a scan. */
    const rows = await this.tenant.query<any>(council,
      `SELECT x.*,
              disposal.sentence_trigger_json(x.class_id, x.trigger_dates) AS triggers,
              disposal.undated_triggers(x.class_id, x.trigger_dates)      AS undated_triggers
         FROM (
           SELECT * FROM (${base}) y
            WHERE ($6::text IS NULL OR y.category = $6)
            ORDER BY CASE y.category WHEN 'due' THEN 0 WHEN 'held' THEN 1 WHEN 'coming' THEN 2 ELSE 3 END,
                     y.due_on NULLS LAST, y.title
            LIMIT $7) x`,
      [...p, f.category?.trim() || null, limit]);

    const counts = await this.tenant.query<{ category: string; n: number }>(council,
      `SELECT x.category, count(*)::int AS n FROM (${base}) x GROUP BY 1`, p);

    const summary: Record<string, number> = {};
    for (const c of counts) summary[c.category] = Number(c.n);

    return {
      horizonDays: p[0],
      counts: summary,
      total: Object.values(summary).reduce((a, b) => a + b, 0),
      shown: rows.length,
      truncated: rows.length >= limit,
      reasons: CATEGORY_REASON,
      /* THE CHIP WORDS, FROM THE SERVER. The staff app used to hold its own copy
         of these, so the same category could be called one thing on the due list
         and another on the authorities screen. One list, one wording. */
      labels: CATEGORY_LABEL,
      /* WHAT THERE IS TO FILTER BY, so nobody has to know a register code or an
       * authority number by heart and type it exactly. The screen used to offer
       * two free-text boxes with the placeholder "all": a records officer who
       * typed "planning" instead of "planning_application", or "FA 450" instead
       * of "FA450", got an empty list and no indication that the filter itself
       * was the problem — an empty due list reading as "nothing to dispose of".
       *
       * Computed UNFILTERED (see `facets`), so choosing a register does not
       * collapse the list of registers to the one already chosen. */
      filters: await this.facets(council, f),
      items: rows.map((r) => this.shape(r)),
    };
  }

  /**
   * The registers and authorities that actually have sentenced records, with
   * how many — for the two scope controls on the due list.
   *
   * DELIBERATELY NOT THE CANDIDATE QUERY. Everything else on this screen goes
   * through `candidateSql` because it is deciding whether a record may be
   * destroyed, and two places deciding that is the failure disposal-run.sql.ts
   * exists to prevent. This decides nothing of the kind — it answers "what is
   * there to filter by" — so it reads the sentence table directly and stays one
   * cheap grouped scan rather than a third pass over the full resolution.
   *
   * The class and date filters ARE honoured (they narrow which registers can
   * appear at all and a caller that set them means them); the register and
   * authority filters are not, because a dropdown that removed every option but
   * the one already chosen cannot be used to choose a different one.
   */
  private async facets(council: string, f: DueFilter) {
    const rows = await this.tenant.query<any>(council,
      `SELECT m.register_code AS "registerCode", a.number AS "authorityNumber", count(*)::int AS n
         FROM disposal.record_sentence s
         LEFT JOIN platform.record_metadata m
                ON m.blob_table = s.blob_table AND m.blob_column = s.blob_column AND m.row_id = s.row_id
         LEFT JOIN disposal.class     c ON c.id = s.class_id
         LEFT JOIN disposal.authority a ON a.id = COALESCE(c.authority_id, s.authority_id)
        WHERE s.state <> 'disposed'
          AND ($1::uuid IS NULL OR s.class_id = $1::uuid)
          AND ($2::date IS NULL OR s.due_on <= $2::date)
        GROUP BY 1, 2`,
      [f.classId || null, f.dueBefore ? String(f.dueBefore).slice(0, 10) : null]);

    const reg = new Map<string, number>();
    const auth = new Map<string, number>();
    for (const r of rows) {
      if (r.registerCode) reg.set(r.registerCode, (reg.get(r.registerCode) ?? 0) + Number(r.n));
      if (r.authorityNumber) auth.set(r.authorityNumber, (auth.get(r.authorityNumber) ?? 0) + Number(r.n));
    }
    return {
      registers: [...reg.entries()]
        .map(([code, count]) => ({ code, label: registerLabel(code), count }))
        .sort((x, y) => x.label.localeCompare(y.label)),
      authorities: [...auth.entries()]
        .map(([number, count]) => ({ number, count }))
        .sort((x, y) => x.number.localeCompare(y.number)),
    };
  }

  /** Everything a run WOULD take, with the held ones alongside. Used by the
   *  proposal preview and by the proposal itself. */
  async proposable(council: string, f: DueFilter, max: number) {
    const rows = await this.tenant.query<any>(council,
      `SELECT * FROM (${this.sql()}) x
        WHERE x.base_category = 'due'
        ORDER BY x.due_on, x.blob_table, x.row_id
        LIMIT $6`,
      [...this.params(f), max + 1]);
    return rows;
  }

  shape(r: any) {
    return {
      blobTable: r.blob_table, blobColumn: r.blob_column, rowId: r.row_id,
      title: r.title, registerCode: r.register_code, container: r.external_container,
      documentDate: r.document_date, custodian: r.custodian, marking: r.security_marking,
      classId: r.class_id, classNo: r.class_no, classDescription: r.class_description,
      disposalAction: r.disposal_action, retentionYears: r.retention_years, retentionNote: r.retention_note,
      authorityNumber: r.authority_number, authorityTitle: r.authority_title,
      classLoadState: r.class_load_state, authorityStatus: r.authority_status,
      triggerCode: r.trigger_code, triggerDate: r.trigger_date, dueOn: r.due_on,
      sentenceState: r.sentence_state,
      /* WHAT THE CLASS ACTUALLY SAYS, folded over every trigger it has —
       * "Destroy 25 years after Date of Birth, or 7 years after Termination
       * Date — whichever is later" — and which leg is still undated. A due list
       * that showed one leg of a two-leg class would be a list somebody signs
       * destructions off. `triggers` is absent on the counts path, which draws
       * no rows. */
      triggers: r.triggers ?? null,
      legs: r.triggers ? triggerLines({ triggers: r.triggers }) : [],
      useEarliest: r.use_earliest ?? false,
      phrase: r.triggers ? retentionPhrase({
        disposalAction: r.disposal_action, requiresReview: r.requires_review,
        retentionYears: r.retention_years, triggers: r.triggers, useEarliest: r.use_earliest,
      }) : null,
      awaiting: awaitingPhrase(r.undated_triggers ?? []),
      category: r.category, baseCategory: r.base_category,
      held: r.held,
      hold: r.held ? {
        id: r.hold_id, kind: r.hold_kind, reference: r.hold_reference,
        reason: r.hold_reason, scopeKind: r.hold_scope, expiresOn: r.hold_expires_on,
        explain: holdExplain(r),
      } : null,
      /* The reason a record is NOT on this run. For a record waiting on a
       * trigger the generic sentence is not enough: it has to name the date
       * nobody has recorded, because that is the thing a records officer can
       * actually go and get. */
      reason: r.held ? holdExplain(r)
        : (r.base_category === 'awaiting_trigger' && awaitingPhrase(r.undated_triggers ?? []))
          ? `${CATEGORY_REASON.awaiting_trigger} ${awaitingPhrase(r.undated_triggers ?? [])}.`
          /* An outcome review says exactly WHICH class was applied and what due
           * date it would have produced — the note safety rule 1 wrote at the
           * time. The generic sentence is the fallback for a row whose note has
           * been cleared, never the first answer. */
          : (r.base_category === 'outcome_review' && r.outcome_review_note)
            ? String(r.outcome_review_note)
            : (CATEGORY_REASON[r.base_category] || ''),
      /** Safety rule 1: sentenced correctly, held out of the due list until a
       *  person looks. Published so a screen can offer the release rather than
       *  leaving an officer to work out why a file that reads as due is not. */
      awaitingOutcomeReview: r.awaiting_outcome_review === true,
    };
  }
}
