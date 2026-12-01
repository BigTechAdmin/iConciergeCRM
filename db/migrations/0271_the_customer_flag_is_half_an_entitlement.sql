/* ---------------------------------------------------------------------------
 * property.customer.is_councillor IS HALF OF AN ENTITLEMENT TO CLOSED SESSION
 * PAPERS, AND IT WAS MAINTAINED BY THE CUSTOMER MODULE.
 *
 * WHAT WAS REACHABLE, AND BY WHOM. Migration 0269 put the entitlement to a
 * meeting's confidential pack in one place, property.gov_may_read_pack, over one
 * definition of "serving", property.gov_serving_councillor_id. That definition is
 * four conditions ANDed:
 *
 *     property.councillor.is_active
 *     property.customer.is_councillor          <-- this one
 *     term_start IS NULL OR term_start <= today
 *     term_end   IS NULL OR term_end   >= today
 *
 * Three of the four live on property.councillor, the elected members register,
 * which only the governance module writes, behind governance.edit and (for
 * is_mayor, since migration 0269 made the Mayor ex officio everywhere) behind
 * governance.confidential as well. The fourth lives on property.customer and was
 * written by the CUSTOMER module, behind customers.edit, which is an ordinary
 * front counter permission:
 *
 *   PATCH /api/customers/:id/flags        CustomersService.setFlags
 *   POST  /api/customers/:id/merge        CustomersService.merge
 *
 * So an officer who may edit customer records, holding no governance permission
 * of any kind, could take a customer who already had a row in the elected
 * members register and make that person SERVING. That hands them the closed
 * session pack of every published meeting of the whole council, every committee
 * they are a member of, and (if their register row says is_mayor) every committee
 * constituted with the Mayor. On the roles this product ships, rates_officer
 * holds customers.edit and no governance permission at all, and records_officer
 * holds customers.* and governance.edit but NOT governance.confidential. Both
 * could do it. This is the same hole the adversarial pass closed on the
 * governance side (committee membership, a meeting's committee_id, and
 * councillor.is_mayor all now need governance.confidential as well as
 * governance.edit), in a different module.
 *
 * ================ THE FLAG DOES TWO JOBS OF DIFFERENT WEIGHT ================
 *
 * It is worth being exact about this, because the fix is shaped by it.
 *
 *   JOB 1, ORDINARY. The Councillor Requests catalogue. PortalService's
 *     assertCouncillor / assertCouncillorCustomer read this flag and nothing
 *     else, so an elected member lodges a request of kind 'councillor' instead of
 *     an ordinary service request, and the resident app shows them the section.
 *     A customers officer setting that is entirely reasonable, and it grants
 *     access to nothing but the person's own requests.
 *
 *   JOB 2, NOT ORDINARY AT ALL. One of the four conditions above.
 *
 * The product already depends on the two being separable, and says so out loud:
 * apps/mobile/src/auth/councillorAccess.ts explains that when a councillor is
 * deactivated it is is_active and term_end that change while the flag is
 * DELIBERATELY LEFT SET, so an ex member keeps their own past requests and loses
 * the papers. A fix that simply moved the whole flag behind
 * governance.confidential would break that separation from the other end.
 *
 * ========================= THE RULING, AND ITS PRICE ========================
 *
 * The NARROW answer is taken: setting property.customer.is_councillor needs
 * governance.confidential IN ADDITION to customers.edit exactly when the
 * customer has a row in the elected members register, and needs nothing extra
 * when they do not.
 *
 * WHY THE BOUNDARY IS THE REGISTER ROW AND NOT THE OTHER THREE CONDITIONS. It is
 * provable rather than approximate. gov_serving_councillor_id selects FROM
 * property.councillor, so with no row there the flag cannot contribute to the
 * entitlement however it is set: the narrow gate is not a judgement about
 * likelihood, it is the boundary of what the column can reach. Whereas testing
 * is_active and the term dates as WELL would be wrong, because all three are
 * governance's to change at governance.edit at any moment: a flag set today on a
 * dormant register row is a pack the instant governance reactivates it, with
 * nobody having asked anybody. So the gate ignores them, and property.councillor
 * is treated as one fact: this person is an elected member of this council.
 *
 * WHAT A COUNCIL LOSES. Four things, all of them small and all of them named
 * here so nobody has to discover them.
 *
 *   1. A customers officer can no longer restore the flag on somebody who is in
 *      the register and has had it cleared. In the ordinary course nobody needs
 *      to: MeetingService.saveCouncillor sets the flag itself when a register row
 *      is created against a customer, so the flag arrives with the appointment.
 *   2. An ex councillor whose flag was cleared by mistake cannot have it put back
 *      by the front counter, and so cannot be given their request catalogue back
 *      without governance.confidential, even though at that point the flag grants
 *      no papers (their term has ended). That is the one case where the narrow
 *      rule is stricter than it strictly has to be, and it is accepted because
 *      the alternative is a gate that reads the term dates and therefore has to
 *      be re-reasoned every time governance edits them.
 *   3. On the shipped roles, that leaves the administrator as the only role that
 *      can set the flag on a person in the register: governance_officer and
 *      general_manager hold governance.confidential but not customers.edit, so
 *      the route refuses them earlier, at the module permission. NO SHIPPED ROLE
 *      GAINS OR LOSES A PERMISSION IN THIS MIGRATION, deliberately: granting
 *      customers.edit to the governance roles would be a far wider change than
 *      the hole it closes, and the repair properly belongs in the governance
 *      module, next to the register it is about.
 *   4. A merge is refused outright in the two cases described below, rather than
 *      completed partially.
 *
 * CLEARING THE FLAG IS NOT GATED. Removing access is not the same act as
 * granting it, and a product in which revocation needs a rarer permission than
 * granting is worse than one that gates neither: the officer who notices at 4pm
 * that the wrong person is flagged must be able to act at 4pm. So customers.edit
 * alone clears it, on anybody, including a serving member. Two honest
 * consequences of that, recorded rather than hidden: clearing the flag shuts the
 * pack and the request catalogue while the register still says the person is
 * serving, which is a state the governance team should be told about rather than
 * left to find; and it removes the COUNCILLOR_OR_MAYOR block in
 * apps/api/src/privacy/erasure.rules.ts, which is overridable anyway, also tests
 * property.customer.is_mayor, and sits behind the privacy permissions.
 *
 * property.customer.is_mayor IS NOT GATED EITHER, and the reason is worth
 * writing down because it looks like it should be. The ex officio rule in
 * gov_may_read_pack reads property.councillor.is_mayor, the register's column,
 * which MeetingService already protects with governance.confidential. The
 * customer table's own is_mayor column is read only by the 360 degree view, the
 * customer screen's badge and the erasure rule above. It grants nothing. If a
 * later change ever makes gov_may_read_pack read the CUSTOMER column, that
 * change has to gate it here too.
 *
 * ===================== WHY THE PREDICATE IS IN THE DATABASE =================
 *
 * The permission check has to be in the API, because that is the only place that
 * knows what the signed-in officer holds. The QUESTION it asks does not, and for
 * the reason given at the top of migration 0269: a predicate written twice is a
 * predicate that can be right in one of them, and a TypeScript helper can be
 * forgotten by a new call site. So the two questions the customer module has to
 * ask are functions here, beside the entitlement they are about, and any writer
 * that reaches property.customer.is_councillor in future can ask them by name.
 * ------------------------------------------------------------------------- */

-- ---- 1. Would setting the flag on this customer reach the pack? -------------
/**
 * Is property.customer.is_councillor, for THIS customer, part of an entitlement
 * to closed session papers rather than just the request catalogue?
 *
 * True when the customer has a row in the elected members register. That is the
 * whole test, for the reason in the header: gov_serving_councillor_id starts
 * FROM property.councillor, so with no row there the flag reaches nothing, and
 * with a row there it reaches the pack as soon as the three register conditions
 * line up, which is governance's business and can change without warning.
 *
 * Does NOT test cr.is_active or the term dates, on the purpose stated in the
 * header.
 * Does NOT test the flag's current value: this answers "what is this column on
 * this record", not "what is being done to it". Whether a particular write is a
 * GRANT (and so gated) or a REVOCATION (and so not) is decided by the caller,
 * which is the only party that knows both the old value and the new one.
 *
 * LANGUAGE sql STABLE so the planner can inline it, which keeps the probe on
 * ux_councillor_customer / idx_councillor_customer rather than turning into a
 * scan of the chamber. Returns false, never NULL, for a customer that does not
 * exist, so a caller treating the answer as a boolean cannot be wrong-footed.
 */
CREATE OR REPLACE FUNCTION property.gov_flag_is_an_entitlement(p_customer_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM property.councillor cr WHERE cr.customer_id = p_customer_id);
$$;

COMMENT ON FUNCTION property.gov_flag_is_an_entitlement(uuid) IS
  'True when property.customer.is_councillor on this customer is half of the entitlement to closed session papers rather than only the Councillor Requests catalogue, i.e. when the customer sits in the elected members register. Asked by CustomersService.setFlags and by the customer merge before they write the flag. Migration 0271.';

-- ---- 2. What would a merge do to the entitlement? --------------------------
/**
 * A MERGE IS A WRITE TO THIS COLUMN TOO, AND IT IS THE ONE NOBODY SAW.
 *
 * CustomersService.merge asks Postgres which tables reference property.customer
 * and moves every row of every one of them onto the survivor (migration 0269's
 * property.councillor.customer_id is one of them, by foreign key, with nothing
 * naming it). It is performed by front counter staff under customers.merge as a
 * routine data quality action. Three separate things follow from that, and all
 * three were wrong:
 *
 *   A. THE REGISTER ROW MOVES. Merge a genuine councillor's customer record INTO
 *      some other customer record and property.councillor.customer_id is
 *      repointed at the survivor. If the survivor's flag is set, whoever signs in
 *      to the survivor's resident account is now a serving councillor. The flag
 *      is set on plenty of records for job 1 above, and setting it is an ordinary
 *      customers.edit act, so this was a two step escalation needing no
 *      governance permission at all.
 *
 *   B. THE FLAG MOVES THE OTHER WAY ROUND. It did not, and that was also wrong.
 *      With the register row on the survivor and the flag only on the source, the
 *      merge left the survivor in the register and unflagged, which is a
 *      councillor who has silently lost their papers and their request
 *      catalogue. The merge now carries the flag, which means a merge can GRANT,
 *      which is exactly why it is gated.
 *
 *   C. TWO REGISTER ROWS COLLIDE AND ONE IS DESTROYED. ux_councillor_customer is
 *      unique on customer_id, so when both records are in the register the
 *      generic mover takes a unique violation and resolves it the way it resolves
 *      a duplicate notification preference: it DELETES the source row. That row
 *      cascades to gov_vote, gov_meeting_attendance, gov_interest_declaration and
 *      property.committee_member. Migration 0269 is explicit that a membership is
 *      ended and never deleted, because the question a council has to answer
 *      later is "who was entitled to read this on the night" and a deleted row
 *      cannot answer it. Neither can a deleted vote answer how somebody voted.
 *
 * This function answers all three in ONE round trip, because the merge is
 * already a long transaction and a second question would only be a second
 * chance to ask a different one. It is deliberately a question about the
 * ENTITLEMENT and not about the merge: it says what the merge would do, and
 * CustomersService.merge decides what to do about it.
 *
 *   grants_pack        after the merge the survivor would hold BOTH halves that
 *                      this module controls (a register row and the flag) when
 *                      they did not hold both before. This is the escalation
 *                      test, and it covers A and B together: it does not matter
 *                      which half arrives from where.
 *   register_collision the survivor and at least one source both sit in the
 *                      register, so completing the merge would destroy one of
 *                      those rows and everything recorded against it. Case C.
 *   flag_moves         a source carries the flag and the survivor does not, so
 *                      the merge has to carry it across to keep the person's
 *                      request catalogue. Reported separately because when
 *                      grants_pack is false this is an ordinary thing to do.
 *
 * STABLE, and one statement, so it plans as index probes: the customers by
 * primary key and the register rows by idx_councillor_customer.
 */
CREATE OR REPLACE FUNCTION property.gov_merge_entitlement_effect(
  p_survivor uuid, p_sources uuid[],
  OUT grants_pack boolean, OUT register_collision boolean, OUT flag_moves boolean)
LANGUAGE sql STABLE AS $$
  WITH surv AS (
    SELECT COALESCE((SELECT cu.is_councillor FROM property.customer cu WHERE cu.id = p_survivor), false) AS flagged,
           property.gov_flag_is_an_entitlement(p_survivor) AS in_register
  ), src AS (
    SELECT bool_or(cu.is_councillor) AS flagged,
           bool_or(property.gov_flag_is_an_entitlement(cu.id)) AS in_register
      FROM property.customer cu
     WHERE cu.id = ANY(p_sources) AND cu.id <> p_survivor
  )
  SELECT
    /* grants_pack */
    ((s.in_register OR COALESCE(x.in_register, false))
     AND (s.flagged OR COALESCE(x.flagged, false)))
    AND NOT (s.in_register AND s.flagged),
    /* register_collision */
    s.in_register AND COALESCE(x.in_register, false),
    /* flag_moves */
    COALESCE(x.flagged, false) AND NOT s.flagged
  FROM surv s CROSS JOIN src x;
$$;

COMMENT ON FUNCTION property.gov_merge_entitlement_effect(uuid, uuid[]) IS
  'What merging these customer records would do to the closed session entitlement: grants_pack (the survivor would end up holding both a register row and the is_councillor flag when they held neither pair before), register_collision (both sides sit in the elected members register, so the generic mover would delete one row and cascade away its votes, attendance, interests and committee memberships), flag_moves (the flag has to be carried so the person keeps their Councillor Requests). Asked by CustomersService.merge before it moves anything. Migration 0271.';
