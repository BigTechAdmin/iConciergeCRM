/* =============================================================================
 * THE TWO NOTICES A COUNCILLOR GETS WHEN A PUBLISHED MEETING CHANGES COMMITTEE.
 *
 * Idempotent, reference data, no demonstration fence — the same shape as 0116
 * and 0118, which this extends. Every council needs this catalogue on day one,
 * because it is the list of notices they can write their own wording for.
 *
 * ===================== WHY THIS IS NOT PART OF 0116 OR 0118 ==================
 *
 * A seed is recorded as applied by FILENAME and is never read again, so adding
 * these to an earlier file would give them to a fresh install and to nobody
 * else: every council already running LGERP would have a Notices to Residents
 * screen that does not list two notices their system sends. 0108, 0109, 0111,
 * 0114 and 0118 all extend earlier catalogues for exactly this reason.
 *
 * ========================= WHAT THESE TWO NOTICES ARE ========================
 *
 * Which committee a meeting belongs to decides who may read its confidential
 * business papers (migration 0269, and property.gov_may_read_pack). Re-pointing
 * a PUBLISHED meeting at a different committee therefore takes the closed session
 * away from one set of councillors and hands it to another, and until now neither
 * set was told anything: the officer was made to record a reason and was given
 * two counts, and the ringing round was left to them.
 *
 * Sent by PublishingService.notifyCommitteeMove, through
 * NotificationsService.notifyCustomer — the one consent-checked fan-out, the same
 * one that tells a councillor an agenda has been published and tells a resident
 * their bin booking is confirmed. The long note on that method records why
 * neither of these is on the ALWAYS_DELIVERED list in
 * apps/api/src/notifications/notification-channels.ts: that list is three money
 * demands, which nobody subscribed to and therefore cannot unsubscribe from, and
 * a councillor's papers are the opposite — the publication notice these correct
 * is itself switchable, and overriding a person's own preference because they
 * hold office is a decision this product does not make. What the officer gets
 * instead is the count of who was NOT reached, so they can ring those people.
 *
 * ============ WHY THE MERGE FIELDS ARE THESE THREE AND NO MORE ==============
 *
 * `sample` is what the field picker offers a council writing the wording, so it
 * is the list of things these notices are ALLOWED to say. It is deliberately
 * short, and the omissions are the point:
 *
 *   meetingTitle    the public notice of the meeting. A serving councillor who is
 *   meetingDate     not a member still sees the meeting listed with its date and
 *   committeeName   its committee, and reads its public agenda (ruling 2 of
 *                   migration 0269), so none of these three is a thing the losing
 *                   side may no longer read.
 *
 * NOT OFFERED, and no council may put them in the wording because they are not in
 * the merge values at all: the officer's RECORDED REASON for the move (free text
 * written for the publication history, and the honest ones name the business — "the
 * tender belongs to Works"); the number of confidential items; any item title; any
 * closure ground. A notification is delivered to an email inbox and to a lock
 * screen, and the losing side must not learn from it anything they have just
 * stopped being entitled to.
 *
 * `previousCommitteeName` is not offered either, and that one is a judgement
 * rather than a rule: it is safe on the losing side (they were a member of it) and
 * says nothing useful on the gaining side, so it would be a field that reads
 * correctly in one template and oddly in the other.
 *
 * Both sit in the `general` category with NO topic, like the ar.* notices: the
 * category is the switch, and a topic a council could turn off separately would be
 * a second switch for a notice that arrives perhaps twice a year.
 * ===========================================================================*/

INSERT INTO platform.message_event (key, module_code, name, description, category_code, topic_code, sort_order, sample) VALUES

  /* governance/publishing.service.ts — notifyCommitteeMove, the gaining side.
     Reached only for a councillor whom property.gov_may_read_pack answers YES for
     after the write and NO for before it, which includes the Mayor arriving ex
     officio on a committee constituted with her. */
  ('governance.committee_papers_gained', 'governance', 'Committee papers now available to a councillor',
   'A meeting whose agenda is already published is re-pointed at a committee this councillor IS a member of, so its '
   || 'confidential business becomes part of their papers. Says that there are papers and where they are; it deliberately '
   || 'carries nothing about what is in them.',
   'general', NULL, 300,
   '{"meetingTitle":"Works and Infrastructure Committee, 23 September 2026","meetingDate":"23 September 2026","committeeName":"Works and Infrastructure Committee"}'),

  /* governance/publishing.service.ts — notifyCommitteeMove, the losing side.
     Every word of this is something the recipient may still read: the meeting stays
     in their list with its public agenda and a sentence naming the committee. */
  ('governance.committee_papers_lost', 'governance', 'A meeting has moved to a committee a councillor is not on',
   'A meeting whose agenda is already published is re-pointed at a committee this councillor is NOT a member of, so its '
   || 'confidential business stops being part of their papers. The meeting, its date and its new committee are the public '
   || 'notice of it and are all this notice may name — never the reason recorded for the move, and nothing from the '
   || 'closed session.',
   'general', NULL, 310,
   '{"meetingTitle":"Works and Infrastructure Committee, 23 September 2026","meetingDate":"23 September 2026","committeeName":"Works and Infrastructure Committee"}')

ON CONFLICT (key) DO NOTHING;

/* ---------------------------------------------------------------------------
 * THE FIELDS THE WORDING MAY MERGE.
 *
 * The same derivation 0116 and 0118 do, run again over the whole table for the
 * same reason they each repeat it: those files are recorded as applied and are
 * never read again, so on an existing council their lateral join over `sample`
 * would never see these two rows and the field picker would offer nothing for
 * either of them.
 *
 * Whole-table rather than only the new keys, deliberately: it is idempotent, it is
 * a handful of rows, and a derivation scoped to "the ones I just added" is a
 * derivation that silently stops covering anything added another way.
 * ------------------------------------------------------------------------- */
INSERT INTO platform.message_field (event_key, field, label, example, sort_order)
SELECT e.key,
       f.key,
       initcap(regexp_replace(regexp_replace(f.key, '([a-z])([A-Z])', '\1 \2', 'g'), '_', ' ', 'g')),
       f.value #>> '{}',
       100 + (row_number() OVER (PARTITION BY e.key ORDER BY f.key))::int
  FROM platform.message_event e
  CROSS JOIN LATERAL jsonb_each(e.sample) AS f(key, value)
ON CONFLICT (event_key, field) WHERE event_key IS NOT NULL DO UPDATE
   SET example = EXCLUDED.example;
