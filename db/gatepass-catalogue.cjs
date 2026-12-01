/* The catalogue the gate pass drives. One entry per guarantee somebody could
 * plausibly break in a refactor, and the suite that is supposed to notice.
 *
 * ADDING ONE: write the mutation first and watch it come back NOT CAUGHT, then
 * write the assertion, then watch the same mutation come back CAUGHT. An
 * assertion written before a failing mutation is an assertion nobody has ever
 * seen fail, which is the state this whole file exists to get out of.
 *
 * `find` must match EXACTLY ONCE. The harness refuses a mutation whose anchor
 * matches zero times or twice, because both of those are a mutation that did not
 * do what it said and a verdict that means nothing.
 */
const P = 'apps/api/dist/portal/portal.service.js';
const C = 'apps/api/dist/governance/councillor.service.js';
const A = 'apps/api/dist/auth/auth.service.js';

module.exports = [
  // ---------------------------------------------------------------- PRIVACY
  {
    id: 'p1-request-scope',
    what: 'A resident can open ANY service request, not only their own',
    breaks: 'the one place resident request ownership is decided (ownRequestRow)',
    suite: 'portaltest.js',
    edits: [{ file: P,
      find: "const row = (await this.sr.list(council, { customerId: p.customerId, id, deidentifyForeign: true, limit: 1, kind }))[0];",
      replace: "const row = (await this.sr.list(council, { id, deidentifyForeign: true, limit: 1, kind }))[0];" }],
  },
  {
    id: 'p2-request-scope-security',
    what: 'The same break, measured by the security suite instead',
    breaks: 'resident request ownership',
    suite: 'securitytest.js',
    edits: [{ file: P,
      find: "const row = (await this.sr.list(council, { customerId: p.customerId, id, deidentifyForeign: true, limit: 1, kind }))[0];",
      replace: "const row = (await this.sr.list(council, { id, deidentifyForeign: true, limit: 1, kind }))[0];" }],
  },
  {
    id: 'p3-property-ownership',
    what: 'Every property is treated as belonging to the signed-in resident',
    breaks: 'ownsProperty, which gates lodging against a property, booking waste on it and claiming it',
    suite: 'securitytest.js',
    edits: [{ file: P,
      find: "    async ownsProperty(council, p, propertyId) {\n        if (!propertyId)\n            return false;",
      replace: "    async ownsProperty(council, p, propertyId) {\n        if (propertyId)\n            return true;\n        if (!propertyId)\n            return false;" }],
  },
  {
    id: 'p4-rates-scope',
    what: 'A resident sees the rate account of every property they are linked to in any way, including as a tenant, and including after they have sold',
    breaks: 'the current-and-ratepaying filter on myAssessments',
    suite: 'portaltest.js',
    edits: [{ file: P,
      find: "                   AND pr.is_current AND pr.role = ANY($2::text[])\n                UNION",
      replace: "                   AND pr.role = ANY($2::text[])\n                UNION" }],
  },
  {
    id: 'p5-venue-ownership',
    what: 'A resident can open, edit and cancel a venue booking that is not theirs',
    breaks: 'the customer check on the resident venue paths',
    suite: 'portaltest.js',
    edits: [{ file: P,
      find: "        if (!b || b.customerId !== p.customerId)\n            throw new common_1.NotFoundException('That booking is not on your account');\n        if (['cancelled', 'completed', 'declined'].includes(b.status))",
      replace: "        if (!b)\n            throw new common_1.NotFoundException('That booking is not on your account');\n        if (['cancelled', 'completed', 'declined'].includes(b.status))" }],
  },
  {
    id: 'p6-waste-ownership',
    what: 'A resident can open, edit and cancel a waste booking that is not theirs',
    breaks: 'ownWasteBooking',
    suite: 'portaltest.js',
    edits: [{ file: P,
      find: "    async ownWasteBooking(council, p, id) {\n        const b = await this.waste.getBooking(council, id).catch(() => null);\n        if (!b || b.customerId !== p.customerId)",
      replace: "    async ownWasteBooking(council, p, id) {\n        const b = await this.waste.getBooking(council, id).catch(() => null);\n        if (!b)" }],
  },
  {
    id: 'p7-councillor-pack',
    what: 'Every serving councillor may read every committee’s closed session, member or not',
    breaks: 'gov_may_read_pack, the one predicate behind the pack entitlement',
    suite: 'governancetest.js',
    edits: [{ file: C,
      find: "              property.gov_may_read_pack(m.id, $2) AS \"mayReadConfidential\"\n",
      replace: "              true AS \"mayReadConfidential\"\n" }],
  },
  {
    id: 'p8-draft-only-edit',
    what: 'A resident can edit a LIVE request, not only their own draft',
    breaks: 'the is_draft condition on the resident edit path',
    suite: 'portaltest.js',
    edits: [{ file: P,
      find: "`SELECT id FROM property.service_request WHERE id=$1 AND customer_id=$2 AND is_draft=true AND deleted_at IS NULL`",
      replace: "`SELECT id FROM property.service_request WHERE id=$1 AND customer_id=$2 AND deleted_at IS NULL`" }],
  },
  {
    /* Added when the resident permit payment path was built, written the way the
       rule at the top of this file demands: the mutation was applied first and
       watched come back NOT CAUGHT, because at that moment there was no
       assertion for it — then the two assertions in portaltest section 6 were
       written, and the same mutation came back CAUGHT.

       It is worth saying what this one would cost, because it is the only
       mutation in the catalogue that moves money. ownPermit is the single place
       a permit is decided to be this resident's, and both new routes go through
       it. Without it a permit id — which is the sort of thing that appears in a
       URL, a notification and a screenshot — is enough to read what a neighbour
       owes the council, and enough to put a card payment onto their permit. */
    id: 'p9-permit-ownership',
    what: 'A resident can read what is owing on ANY permit, and pay a card onto it',
    breaks: 'ownPermit, the one place a permit is decided to be this resident’s',
    suite: 'portaltest.js',
    edits: [{ file: P,
      find: "         FROM property.permit WHERE id=$1 AND applicant_customer_id=$2`, [id, p.customerId]))[0];",
      replace: "         FROM property.permit WHERE id=$1`, [id]))[0];" }],
  },

  {
    /* Written in the catalogue's own order: the mutation first, watched coming
       back NOT CAUGHT, then the assertions in portaltest section 5c-iii, then
       the same mutation CAUGHT.

       What it would cost. An applicant may correct their own permit while the
       council has not decided it and the fee is unpaid. Remove the PAID half and
       somebody can pay for one permit and then hold another: the fee is
       receipted against a description, a place and a set of answers, and all
       three become editable again afterwards, with the file showing only the new
       version. This is the half that is easy to lose, because the status check
       below it looks like it is doing the whole job. */
    id: 'p10-permit-edit-after-paying',
    what: 'A resident can rewrite a permit they have ALREADY PAID for',
    breaks: 'the unpaid half of the applicant edit window, inside the transaction that enforces it',
    suite: 'portaltest.js',
    edits: [{ file: 'apps/api/dist/permits/permits.service.js',
      find: "            if (Number(row.paid_fees) > 0) {\n                throw new common_1.BadRequestException('This permit has been paid for, so it can no longer be changed here. Contact the council if something on it is wrong and they will amend it for you.');\n            }",
      replace: "            if (false) {\n                throw new common_1.BadRequestException('This permit has been paid for, so it can no longer be changed here. Contact the council if something on it is wrong and they will amend it for you.');\n            }" }],
  },
  {
    /* The other half of the same window: the council's decision. An approval is
       given on the words that were in front of the officer, so a file showing an
       approval of something nobody approved is a records failure rather than an
       inconvenience. */
    id: 'p11-permit-edit-after-decision',
    what: 'A resident can rewrite a permit the council has already APPROVED or REFUSED',
    breaks: 'the decided half of the applicant edit window',
    suite: 'portaltest.js',
    edits: [{ file: 'apps/api/dist/permits/permits.service.js',
      find: "APPLICANT_EDITABLE_STATUSES = ['draft', 'lodged', 'under_review'];",
      replace: "APPLICANT_EDITABLE_STATUSES = ['draft', 'lodged', 'under_review', 'approved', 'issued', 'active', 'refused', 'cancelled', 'expired'];" }],
  },
  {
    /* THE DEFECT THIS RELEASE FIXES, written as a mutation so it cannot come
       back. property.venue.requires_approval has existed since migration 0113
       and the resident booking path simply did not consult it: every
       non-tentative resident booking was approved on creation regardless. A
       council that ticked the box got pay-now anyway and had no way to tell,
       because the only thing the flag changed was confirming a tentative hold.

       The mutation restores exactly that: approve regardless of the policy. It
       is caught by the approve-first section, which is the half a council on
       that process would have discovered in production. */
    id: 'v1-resident-booking-ignores-approval',
    what: 'A resident booking is auto-approved even at a venue the council says must be approved first',
    breaks: 'the approval policy check on the resident booking path',
    suite: 'portaltest.js',
    edits: [{ file: P,
      find: "        if (!base.tentative && !policy.requiresApproval) {",
      replace: "        if (!base.tentative) {" }],
  },
  {
    /* The per-venue override, from the other direction: a venue's own answer
       must beat the council's default. Collapsing the rule to the council
       setting alone is the plausible refactor (it reads like a simplification)
       and would quietly take away the one control a council uses for the single
       hall that is different from the rest. */
    id: 'v2-venue-override-ignored',
    what: 'A venue’s own approval setting is ignored and the council default decides everything',
    breaks: 'the per-venue override in VenueService.resolveApproval',
    suite: 'portaltest.js',
    edits: [{ file: 'apps/api/dist/venue/venue.service.js',
      find: "    static resolveApproval(venueValue, councilDefault) {\n        return venueValue == null ? !!councilDefault : !!venueValue;\n    }",
      replace: "    static resolveApproval(venueValue, councilDefault) {\n        return !!councilDefault;\n    }" }],
  },

  {
    /* An applicant may withdraw their APPLICATION, right up to the moment the
       council issues the permit. Past that it is a live permission, policed
       against, possibly with conditions, an inspection booked or a bond held,
       and handing it back is a council action rather than a self-service one.

       The mutation widens the window to every status, which is the plausible
       refactor ("why not let them cancel it whenever?") and the one that would
       let a resident cancel a food business registration from their phone. */
    id: 'p12-withdraw-an-issued-permit',
    what: 'A resident can withdraw a permit the council has already ISSUED, not just an application',
    breaks: 'the window on the applicant withdrawal',
    suite: 'portaltest.js',
    edits: [{ file: 'apps/api/dist/permits/permits.service.js',
      find: "APPLICANT_WITHDRAWABLE_STATUSES = ['draft', 'lodged', 'under_review', 'approved'];",
      replace: "APPLICANT_WITHDRAWABLE_STATUSES = ['draft', 'lodged', 'under_review', 'approved', 'issued', 'active', 'expired', 'refused'];" }],
  },
  {
    /* The other half of a refund: what it means for the fee. A refund of the
       WHOLE payment reopens the fees it settled, so the permit owes again and
       the resident can pay it again. Without it a council that refunds a permit
       in full has a permit that still says it is paid for, and nothing on the
       screen or in the register says otherwise — which is the state an audit
       finds and nobody can explain. */
    id: 'p13-refund-leaves-the-fee-paid',
    what: 'A permit refunded in full still shows as paid, so the council cannot collect it again',
    breaks: 'the fee being reopened when the whole payment is refunded',
    suite: 'permittest.js',
    edits: [{ file: 'apps/api/dist/permits/permits.service.js',
      find: "        if (whole) {\n            await this.tenant.withUser(council, user, async (c) => {",
      replace: "        if (false) {\n            await this.tenant.withUser(council, user, async (c) => {" }],
  },

  {
    id: 's1-staff-session-never-expires',
    what: 'An expired STAFF session keeps working',
    breaks: 'the expiry on the staff session lookup',
    suite: 'authtest.js',
    edits: [{ file: A,
      find: "          WHERE s.token_hash=$1 AND s.expires_at > now() AND u.is_active`, [hash]);",
      replace: "          WHERE s.token_hash=$1 AND u.is_active`, [hash]);" }],
  },
  {
    id: 's2-deactivated-officer',
    what: 'A deactivated officer’s session keeps working',
    breaks: 'the is_active check on the staff session lookup',
    suite: 'authtest.js',
    edits: [{ file: A,
      find: "          WHERE s.token_hash=$1 AND s.expires_at > now() AND u.is_active`, [hash]);",
      replace: "          WHERE s.token_hash=$1 AND s.expires_at > now()`, [hash]);" }],
  },
  {
    id: 's3-resident-token-opens-staff',
    what: 'A RESIDENT session token is accepted on the staff surface',
    breaks: 'the separation between the staff session store and the resident one — the single sentence this product is built on',
    suite: 'securitytest.js',
    edits: [{ file: A,
      find: "        const row = cache_service_1.CACHE_TTL.session > 0",
      replace: "        let row0 = await load();\n        if (!row0) {\n            const pr = await this.tenant.query(council, `SELECT a.customer_id AS id, 'resident' AS username, c.full_name AS \"displayName\", true AS \"isActive\", false AS \"mustChange\", NULL AS \"passwordChangedAt\", 'admin' AS \"roleCode\", 'Resident' AS \"roleName\", '[\"*\"]'::jsonb AS permissions, s.id AS \"sessionId\" FROM property.portal_session s JOIN property.portal_account a ON a.id=s.account_id JOIN property.customer c ON c.id=a.customer_id WHERE s.token_hash=$1 AND s.expires_at > now()`, [hash]);\n            if (pr[0]) return { ...this.publicUser(pr[0]), permissions: ['*'] };\n        }\n        const row = cache_service_1.CACHE_TTL.session > 0" }],
  },
  {
    id: 's4-expired-resident-session',
    what: 'An expired RESIDENT session keeps working',
    breaks: 'the expiry on the resident session lookup',
    suite: 'securitytest.js',
    edits: [{ file: P,
      find: "        WHERE s.token_hash=$1 AND s.expires_at > now() AND pa.is_active AND cu.is_active`, [this.hashToken(token)]);",
      replace: "        WHERE s.token_hash=$1 AND pa.is_active AND cu.is_active`, [this.hashToken(token)]);" }],
  },

  {
    id: 'r1-staff-path-in-resident-source',
    what: 'The resident app’s source names a STAFF API path',
    breaks: 'the client-side half of "a resident cannot reach the staff interface"',
    suite: 'residentboundarytest.js',
    edits: [{ file: 'apps/mobile/src/api/portal.ts',
      find: "export const portal = {",
      replace: "export const portal = {\n  _leak: () => '/api/sr/requests'," }],
  },
  {
    id: 'r2-staff-path-in-shipped-bundle',
    what: 'The SHIPPED resident bundle contains a staff API path, with the source left clean',
    breaks: 'the half of the boundary suite that reads the artefact rather than the intention — the one that would catch a stale or hand-edited dist',
    suite: 'residentboundarytest.js',
    edits: [{ file: 'apps/mobile/dist/index.html',
      find: '<div id="root">',
      replace: '<div id="root" data-x="/api/sr/requests">' }],
  },
  {
    id: 'r3-uncovered-route',
    what: 'A new HTTP route arrives that nothing in db/ names',
    breaks: 'the route-coverage ratchet, which is the only thing standing between this product and an untested write',
    suite: 'routecoveragetest.js',
    edits: [{ file: 'apps/api/src/rates/rates.controller.ts',
      find: "  @Get('years')",
      replace: "  @Post('a-brand-new-untested-write') brandNewUntestedWrite() { return { ok: true }; }\n  @Get('years')" }],
  },
  {
    id: 'r4-brand-copies-drift',
    what: 'The three copies of brand.ts drift apart',
    breaks: 'the assertion that a council gets ONE palette across the staff app, the resident app and the rate notice in the post',
    suite: 'residentmoduletest.js',
    edits: [{ file: 'apps/web/src/brand.ts',
      find: "export const DEFAULT_BRAND = '#0b5e56';",
      replace: "export const DEFAULT_BRAND = '#0b5e57';" }],
  },
];
