/* =============================================================================
 * WHY A COUNCILLOR IS NOT BEING SERVED THEIR OWN PAPERS, IN WORDS.
 *
 * The STATES are decided in the database — property.gov_councillor_block and
 * property.gov_seat_portal_state, migration 0288 — and the SENTENCES are here.
 * That split is the one the governance module already keeps (see
 * CouncillorService.withheldReason): the rule in one place where every query
 * plans through it, the wording in another where it can be read and argued
 * about, so that neither is ever mistaken for the other.
 *
 * WHY A FILE OF ITS OWN rather than a static on one of the services: both ends
 * need it. CouncillorService answers the councillor, MeetingService answers the
 * officer looking at the register, and a sentence imported from a sibling
 * service is how two modules end up importing each other.
 *
 * FOUR CONDITIONS DECIDE IT, all four tested by
 * property.gov_serving_councillor_id (migration 0269): a register row linked to
 * a customer, the row active, the customer's own is_councillor flag, and today
 * inside the term. Fail one and the resident app shows nothing and says
 * nothing — which is correct for a resident who is not a councillor, because
 * saying anything would tell them the section exists, and useless to the
 * officer who has just created the seat. Hence two audiences and two voices for
 * the same six states.
 * ===========================================================================*/

/** What property.gov_councillor_block and property.gov_seat_portal_state return. */
export type SeatPortalState =
  | 'ok'
  | 'no_session'
  | 'no_seat'
  | 'no_customer'
  | 'not_serving'
  | 'term_not_started'
  | 'term_ended'
  | 'not_flagged';

/**
 * What the COUNCILLOR is told, in the resident app.
 *
 * Until migration 0288 there was one sentence for all of this and it was true
 * for only one case: "ask the governance team to add you to the elected members
 * register". A member whose term had ended, a member whose term had not started
 * and a member whose seat had been marked not serving are all ON the register
 * already, so that sentence sent three of the four to the governance team with
 * the wrong question. The resident app prints the server's own sentence where
 * the menu entry would have been (apps/mobile/src/auth/councillorAccess.ts), so
 * it is the only thing they get to read about it.
 *
 * Each one names what has to change and who changes it, because the person
 * reading it cannot see the register. `not_flagged` is the one nobody would
 * guess: the seat and the term are both right, and the customer record's own
 * councillor flag is off — which happens when it is cleared in the customers
 * module after the seat was created.
 */
export const COUNCILLOR_BLOCK_SENTENCE: Record<string, string> = {
  no_session: 'You are not signed in.',
  no_seat: 'This area is for serving councillors. If you have been elected recently, ask the governance team to '
    + 'add you to the elected members register and to link the seat to this sign-in.',
  no_customer: 'This area is for serving councillors. If you have been elected recently, ask the governance team to '
    + 'add you to the elected members register and to link the seat to this sign-in.',
  not_serving: 'Your seat on the elected members register is marked as not serving, so your papers are not being '
    + 'shown. If that is wrong, ask the governance team to make the seat active again.',
  term_not_started: 'Your term has not started yet, so your papers are not being shown. They appear on the first '
    + 'day of the term recorded against your seat. If that date is wrong, ask the governance team to correct it.',
  term_ended: 'The term recorded against your seat has ended, so your papers are no longer being shown. If you are '
    + 'still a serving councillor, ask the governance team to update the term on the elected members register.',
  not_flagged: 'Your seat is on the elected members register, but this sign-in is not marked as an elected '
    + 'member\'s, so your papers are not being shown. Ask the governance team to re-link the seat to your '
    + 'customer record.',
};

export function councillorBlockSentence(state: string | null | undefined): string {
  return COUNCILLOR_BLOCK_SENTENCE[state ?? ''] ?? COUNCILLOR_BLOCK_SENTENCE.no_seat;
}

/**
 * What the OFFICER is told, on the elected members register.
 *
 * Same six states, different subject: the seat rather than the reader, and
 * phrased as something they can act on from the screen they are already on.
 *
 * `no_customer` only ever appears here. From the resident's end an unlinked seat
 * is indistinguishable from no seat at all, and it has to stay that way — the
 * app does not even ask the server about an account that is not flagged, because
 * asking would reveal that the section exists. So this screen is the only place
 * an inert seat can be reported, and `null` means the seat is fine: the register
 * says nothing about a seat that works, because a badge on every row is a badge
 * nobody reads.
 */
export function seatPortalSentence(state: string | null | undefined): string | null {
  switch (state) {
    case 'no_customer':
      return 'Not linked to a sign-in, so this member cannot read their own papers in the resident app. '
        + 'Open the seat and link it to their customer record.';
    case 'not_serving':
      return 'Marked as not serving, so the confidential packs have stopped.';
    case 'term_not_started':
      return 'The term has not started yet, so the papers begin on the first day of the term.';
    case 'term_ended':
      return 'The term has ended, so the papers have stopped.';
    case 'not_flagged':
      return 'The linked customer record is no longer marked as an elected member\'s, so the papers have stopped. '
        + 'Re-link the seat to their customer record.';
    default:
      return null;   // 'ok', 'no_seat' (not reachable from a row), and anything a later migration adds.
  }
}
