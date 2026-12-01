/* ---------------------------------------------------------------------------
 * AN ATTACHMENT BELONGS TO A REPORT, NOT TO A SECTION, AND THAT DECIDES WHO MAY
 * SEE IT.
 *
 * WHAT THIS IS FOR. Councillors can now open the documents a report is about —
 * the map, the plan, the valuation, the submission — from their meeting pack
 * (apps/api/src/governance/councillor.service.ts). Until this delivery those
 * files appeared only in the staff business paper, so a councillor reading a
 * committee pack on a phone could read every word of a report and open none of
 * the things it was about. On a committee pack that is most of the substance.
 *
 * Serving the files needs a rule about WHICH of them a councillor who is not a
 * member of the committee may see, and that rule has three callers. It is
 * therefore a function here rather than a predicate written three times, for the
 * reason at the top of migration 0269 and the reason at the top of migration
 * 0205: a confidentiality predicate written twice is a predicate that can be
 * right in one of them, and three of the six disclosure defects fixed in the
 * committee round were exactly that.
 *
 * ================= WHAT AN ATTACHMENT IS ATTACHED TO, IN THIS SCHEMA =========
 *
 * property.attachment is the product's one generic file table, keyed by
 * (entity_code, record_id). Governance uses exactly one pair:
 * entity_code = 'gov_report', record_id = property.gov_report.id. So an
 * attachment belongs to a REPORT. It does not belong to an agenda item, and —
 * the case that decides this whole migration — IT DOES NOT BELONG TO A SECTION.
 * There is no section id on the row, and `field_code` is unused by this module.
 *
 * THE TWO CONDITIONS, AND WHY THE SECOND ONE IS CONSERVATIVE.
 *
 *   1. EVERY non-withdrawn agenda item carrying this report is in
 *      property.v_public_agenda_item, and there is at least one. The view is what
 *      "public" MEANS in this product (migration 0205): it re-derives
 *      confidentiality from the item AND its report, and it carries only
 *      published agendas. So a report flagged confidential on the Friday takes
 *      its attachments out of a non-member's pack on the Friday, without anything
 *      here testing is_confidential itself. "Every item" rather than "an item"
 *      because one report can be listed on two agendas, and a report that is
 *      public on one and closed on the other is closed. "At least one" because a
 *      report on no agenda at all has not become the council's business yet.
 *
 *   2. The report has NO confidential-only section with anything in it.
 *      property.gov_report_section.is_confidential_only exists (migration 0204)
 *      precisely so the commercial detail behind an otherwise public
 *      recommendation can sit in a Confidential Annexure, and the councillor pack
 *      already withholds such a section from a non-member. An annexure that says
 *      "the tendered schedule of rates is at Attachment B" is the ordinary shape
 *      of that. But NOTHING IN THE DATA SAYS WHICH ATTACHMENT B IS. So where such
 *      a section exists the confidentiality of the report's attachments cannot be
 *      determined, and this function answers false: they are treated as closed
 *      session, shown to an entitled member and to nobody else. Guessing from the
 *      file name would be a fourth confidentiality predicate and a guess, which
 *      is the worst combination available.
 *
 *      An EMPTY confidential-only section is not a confidential section. Every
 *      report built from the standard template carries an empty annexure, and the
 *      pack has always tested btrim(coalesce(body,'')) <> '' before showing or
 *      counting a section. This reads the same fact with the same predicate from
 *      the same table, so a report with an empty annexure and a public item is
 *      simply public.
 *
 * ---- THE THREE CALLERS ---------------------------------------------------
 *
 *   CouncillorService.pack            decides, per report, whether to list the
 *                                     attachments or to say in one sentence that
 *                                     they are not shown.
 *   CouncillorService.packAttachment  the download route. It asks
 *                                     property.gov_may_read_pack first, and falls
 *                                     back to this function for a councillor who
 *                                     is not a member — so an entitled member
 *                                     gets the file and everybody else gets only
 *                                     what this function allows.
 *   PublishingService.businessPaper   THE ONE THAT WAS ALREADY WRONG. The public
 *                                     business paper lists an "Attachments"
 *                                     block per item, built from
 *                                     property.attachment with no confidentiality
 *                                     test of any kind, in BOTH variants. It has
 *                                     never disclosed anything only because
 *                                     nothing in this product has ever created a
 *                                     gov_report attachment. The first council to
 *                                     attach a tendered rates spreadsheet to a
 *                                     report with a confidential annexure would
 *                                     have published its file name to the world,
 *                                     in a document served to anonymous callers.
 *                                     The public variant now asks this function.
 *                                     The confidential variant does not and must
 *                                     not: that paper IS the closed-session
 *                                     document, reachable only with
 *                                     governance.confidential.
 *
 * ---- WHAT THIS FUNCTION IS NOT --------------------------------------------
 *
 * It is NOT an entitlement. property.gov_may_read_pack remains the only
 * entitlement function in this module, and this one knows nothing about who is
 * asking: it answers "are this report's files public", which is the same question
 * the public views answer about items, resolutions and minutes. A caller decides
 * WHO by asking gov_may_read_pack and uses this only for the case where the
 * answer was no. Do not add a customer parameter to it.
 *
 * STABLE and LANGUAGE sql so the planner can inline it into a query over
 * property.attachment, which is what lets one call decide every attachment of a
 * meeting in a single round trip.
 *
 * WHAT IT COSTS, MEASURED RATHER THAN ASSUMED: 0.48 to 0.60 ms per report on the
 * demonstration data. That is not a cheap predicate, and the reason is the first
 * condition — property.v_public_agenda_item re-derives confidentiality across
 * three or four tables, which is the same cost the public register's own counts
 * pay and which SCALING.md already discusses materialising. It is paid once per
 * pack read and once per download, both of which a council does tens of times a
 * week, so it is priced correctly where it is used. What must NOT be done about
 * it is caching the answer per session or per token: this sits beside an
 * entitlement that is re-decided on every read, and a cached "the files are
 * public" would be the same defect in a different column.
 * ------------------------------------------------------------------------- */

CREATE OR REPLACE FUNCTION property.gov_report_attachments_are_public(p_report_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT
    -- On an agenda at all, and every listing of it public. See condition 1.
    EXISTS (SELECT 1 FROM property.agenda_item ai
             WHERE ai.report_id = p_report_id AND ai.status <> 'withdrawn')
    AND NOT EXISTS (SELECT 1
                      FROM property.agenda_item ai
                      LEFT JOIN property.v_public_agenda_item v ON v.id = ai.id
                     WHERE ai.report_id = p_report_id AND ai.status <> 'withdrawn'
                       AND v.id IS NULL)
    -- No confidential annexure an attachment could be the annexure TO.
    -- See condition 2: an EMPTY one is not an annexure.
    AND NOT EXISTS (SELECT 1 FROM property.gov_report_section s
                     WHERE s.report_id = p_report_id
                       AND s.is_confidential_only
                       AND btrim(coalesce(s.body, '')) <> '');
$$;

COMMENT ON FUNCTION property.gov_report_attachments_are_public(uuid) IS
  'Are the files attached to this report public: on an agenda, every non-withdrawn listing of it in property.v_public_agenda_item, and no confidential-only section with anything in it. An attachment belongs to a REPORT and not to a section, so a report with a confidential annexure has attachments whose confidentiality cannot be determined and this answers false. NOT an entitlement — property.gov_may_read_pack is the only one of those. Asked by the councillor pack, the councillor attachment download and the PUBLIC business paper. Migration 0274.';
