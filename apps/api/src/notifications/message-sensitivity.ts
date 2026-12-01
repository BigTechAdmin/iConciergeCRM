import { hasPermission } from '../auth/auth.decorators';
import { HARDSHIP_CIRCUMSTANCES } from '../rates/hardship-access';

/* =============================================================================
 * THE BODY OF A NOTICE IS NOT ALWAYS READABLE BY EVERYBODY WHO MAY SEE THE
 * NOTICE.
 *
 * ========================== WHAT THIS EXISTS TO STOP =========================
 *
 * Deciding a rates hardship application writes the officer's own reason into the
 * notice the resident receives, because a refusal with no reason is the thing
 * people ring the council about. RatesService.decideHardship composes it:
 *
 *     "Your application for rates hardship assistance has not been approved.
 *      Reason: your partner's income is now above the household threshold and
 *      the medical certificate covers a period that has ended. Please contact
 *      the council if your circumstances change…"
 *
 * That sentence lands in `property.notification_message.body`, which the staff
 * notifications register reads on `notifications.view` alone. So the disclosure
 * `rates.hardship_read` was created to close — a resident's financial
 * circumstances, in the officer's own words — was readable through a second door,
 * by a population that overlaps the first hardly at all: `notifications.view` is
 * what a council gives a communications officer.
 *
 * AND IT IS NOT A PROPERTY OF HARDSHIP. It is a property of the REGISTER. Every
 * module in this product raises notices through NotificationsService
 * .notifyCustomer — a service request changing status, a permit approaching
 * expiry, an invoice falling due, a bin day moved by a public holiday — and every
 * one of those bodies sits in the same table, read by the same screen, on the
 * same permission. The next module to write something private into a notice body
 * would arrive exactly the same way, and a filter written about hardship would not
 * be looking.
 *
 * ================== THE THREE OPTIONS, AND WHY THIS ONE ======================
 *
 * They are different in kind rather than in degree, so each was taken as far as
 * it goes before it was dropped.
 *
 * 1. GATE THE BODY BY THE PERMISSION OF THE MODULE THAT PRODUCED IT.
 *    The register already knows which module that is: `module_code` has been on
 *    every row since migration 0183, written by `notifyCustomer` from the
 *    caller's `moduleCode`, and `source_record_id` names the record it is about.
 *    So this is buildable today with no new column at all, and it was the first
 *    thing tried.
 *
 *    IT DOES NOT CLOSE THE HOLE. The module here is `rates`, and the module
 *    permission is `rates.view` — which is precisely the permission that was
 *    measured as insufficient. Gating this body on `rates.view` would hand it to
 *    the shipped `read_only` and `records_officer` roles, which is where it
 *    started. Closing it properly would mean the notifications module keeping a
 *    map from module code to "the permission that module really uses", which is a
 *    SECOND COPY of every module's own access rule, in a module that has no
 *    business knowing any of them — the drift this codebase names by hand in
 *    records/register-record-rules.ts and refuses to create again. The module
 *    permission is not the whole rule, which is the lesson that file exists for.
 *
 * 2. DO NOT PUT THE REASON IN THE BODY AT ALL — "a decision has been made on your
 *    application, sign in to read it."
 *    Rejected, and it is the one that looks cleanest until it is followed
 *    through. Three things are wrong with it. It degrades the RESIDENT's notice
 *    to fix a STAFF-side disclosure: the resident is the one person entitled to
 *    that sentence, they read it in their own app scoped to their own
 *    customer_id, and taking it away makes the product worse for them so that a
 *    communications officer cannot see it. It does not even work: the same reason
 *    is carried in `merge` (captured at send time, migration 0259) so the
 *    council's own wording can fill it into the email, and it is in the rendered
 *    email body kept in the sent-message archive — so the decision would have to
 *    be stripped from the notice, the merge values and the email, which is to say
 *    the council would stop telling people why. And the sentence it leaves behind
 *    is worse than the disclosure: "sign in to read it" is what a council sends
 *    when it does not want to put something in writing.
 *
 * 3. MARK THE MESSAGE AT THE POINT OF WRITING. CHOSEN.
 *    The row carries `body_permission`: a permission the reader must hold before
 *    the register will show them the BODY. NULL on almost every row and on every
 *    row written before migration 0278, which means "ordinary council business"
 *    and is the behaviour every existing notice keeps.
 *
 *    The marking is decided HERE, from the event the notice was raised for, and
 *    written onto the row by `notifyCustomer` at the moment the notice is
 *    created. On the row rather than looked up at read time, deliberately: a sent
 *    notice is a record of what a council said and to whom, and a table of events
 *    edited next year must not retrospectively unmark — or re-mark — messages
 *    already sent. It is the same reason `merge` is captured at send time rather
 *    than resolved again.
 *
 * ========================== WHAT THIS GAVE UP ================================
 *
 * SILENCE STILL MEANS "NOT SENSITIVE", and there is no mechanism that catches a
 * module which writes a private sentence into a notice body and adds no row
 * below. That is the honest cost of this option and it is stated rather than
 * hedged: the register cannot know. It cannot be derived from `module_code`
 * (option 1 is why), and it cannot be derived from the body, because deciding
 * whether a sentence is private by reading it is the kind of guess that fails
 * open on the one it has not seen. The two things that narrow it:
 *
 *   • The table below is keyed on the EVENT, and the events are the catalogue
 *     db/messagingtest.js already asserts is complete, so a module adding a
 *     sensitive notice is already adding an event key and has a row to fill in
 *     next to it — with the reason written down, the way `ENTITY_ACCESS` and
 *     `REGISTER_READ_RULES` demand a written reason per row.
 *   • db/notificationtest.js asserts THE ONE WE KNOW ABOUT by name, so this
 *     cannot be quietly deleted or made to stop firing.
 *
 * AND ON THE TIMELINE IT IS NARROWER THAN THAT, which is worth writing down here
 * rather than only where it was done. The same table now answers for two more
 * screens — a resident's communications timeline and the stored copy of the email
 * — because both delivery channels write a marked notice's body into
 * `property.communication.body`. That read does NOT rely on a marking being
 * written onto the row: it takes the stronger of the marking stored on the row
 * and the marking on the notification_message the row's delivery belongs to, so a
 * future delivery path that inserts a timeline entry and forgets the column is
 * still caught. Silence on a MACHINE-WRITTEN row therefore no longer means "not
 * sensitive" on that row's own say-so. Silence on a hand-logged note still does,
 * and nothing here reaches an officer who types a household's circumstances into
 * a file note. See communications/body-marking.ts and migration 0280.
 *
 * THE OTHER THING GIVEN UP IS THE SEARCH. An officer without the permission can
 * search notices by title and not by body — `NotificationsService.messagesWhere`
 * excludes a marked row's body from the `q` predicate for a reader who may not
 * read it. Without that the count endpoint beside the register is an oracle: ask
 * for "redundan", read the number. The cost is real and small: the title is
 * still searched, and an officer who may read the body searches it as before.
 *
 * ===================== WHERE THE PERMISSION IS NAMED =========================
 *
 * Not here. `HARDSHIP_CIRCUMSTANCES` is imported from rates/hardship-access.ts,
 * which is the one place that string exists, for the same reason
 * records/register-record-rules.ts imports `governanceReadReach` rather than
 * naming `governance.confidential`. This file decides WHICH NOTICES are
 * sensitive; it never decides who may read one.
 * ===========================================================================*/

/** What the register needs to know about one kind of notice. */
export interface BodySensitivity {
  /** The permission a reader must hold before the staff register shows the body. */
  permission: string;
  /** WHY, in a sentence, for whoever adds the next row. */
  why: string;
}

/**
 * THE EVENTS WHOSE BODY IS MORE THAN THE NOTICE.
 *
 * Keyed on `notification_message.event_key` — the catalogue key a module passes
 * to `notifyCustomer` — because that is the finest-grained thing the register
 * records about where a notice came from, and because an event is what a module
 * already has to declare.
 *
 * A notice raised with no event key, or with an event not listed here, is
 * unmarked. See "WHAT THIS GAVE UP" above.
 */
export const SENSITIVE_MESSAGE_BODIES: Record<string, BodySensitivity> = {
  /* The decision on a rates hardship application. The body carries the officer's
     own reason for approving or refusing it, and their conditions where they set
     any — which is the household's circumstances in the words the council used
     about them. The TITLE is deliberately not covered: "Hardship application not
     approved" is the FACT of an application and its outcome, which is exactly the
     tier rates/hardship-access.ts keeps on `rates.view` so a counter can see that
     an arrangement is or is not in place. */
  'rates.hardship_decided': {
    permission: HARDSHIP_CIRCUMSTANCES,
    why: 'The body carries the decision reason and any conditions, in the officer’s own words — the household’s '
      + 'financial circumstances, which is what rates.hardship_read governs everywhere else. The title, which says '
      + 'only that an application was approved or not, stays readable: that is the “an arrangement exists” tier.',
  },
};

/**
 * Every distinct permission this table uses.
 *
 * A CLOSED VOCABULARY, and that is what lets the search predicate be one array
 * parameter instead of a second copy of `hasPermission` written in SQL. The
 * register computes which of these the reader holds — through the one
 * `hasPermission`, so `*` and `rates.*` are honoured exactly as they are
 * everywhere else — and asks the database only whether the row's marking is in
 * that set.
 */
export const BODY_MARKINGS: string[] =
  [...new Set(Object.values(SENSITIVE_MESSAGE_BODIES).map((s) => s.permission))].sort();

/** The marking a notice raised for this event carries, or null for most of them. */
export function bodyMarkingForEvent(eventKey: string | null | undefined): string | null {
  const k = String(eventKey ?? '').trim();
  return (k && SENSITIVE_MESSAGE_BODIES[k]?.permission) || null;
}

/**
 * The markings this reader may read, for the SQL predicate.
 *
 * Computed from the closed vocabulary above rather than from the values present
 * in the table, so it costs nothing and cannot be made to grow by a row. A
 * marking that somehow reached the column without being in this list is in
 * nobody's set and its body is searched by nobody, which is the safe direction
 * for that to fail in.
 */
export function readableBodyMarkings(permissions: string[] | undefined): string[] {
  return BODY_MARKINGS.filter((m) => hasPermission(permissions, m));
}

/** May this reader read the body of a message carrying this marking? */
export function mayReadMessageBody(permissions: string[] | undefined, marking: string | null | undefined): boolean {
  if (!marking) return true;
  return hasPermission(permissions, marking);
}

/**
 * WHERE THE SAME WORDS ARE READ, AND WHAT EACH OF THOSE SCREENS STILL SHOWS.
 *
 * The body of a marked notice is stored in THREE places and read on three
 * screens, and the sentence below has to be true on whichever one the officer is
 * standing on. Two clauses differ between them and nothing else does:
 *
 *   • THE BASE PERMISSION the marking is "as well as". The notice register opens
 *     on `notifications.view`; a resident's timeline opens on the permission of
 *     the module that owns the record it hangs off (`customers.view` for a
 *     customer, `property.view` for a property — see ENTITY_MODULE in
 *     communications/communications.controller.ts). Naming the wrong one sends an
 *     officer to an administrator to ask for a permission they already hold.
 *
 *   • WHAT STILL STANDS. The register still shows the title, the audience and
 *     every delivery figure; a timeline row still shows the subject, the channel,
 *     the date and whether it was delivered. Listing facts a screen does not have
 *     is how a refusal comes to read as a fault.
 *
 * A TABLE AND NOT THREE FUNCTIONS, because the alternative was three wordings —
 * and the whole argument for composing this sentence on the server, beside the
 * table that decides the marking, is that there is ONE of it. Three copies, two
 * of them written later by somebody reading the first, is exactly the drift the
 * marking itself was designed to avoid.
 */
const WITHHELD_SURFACE = {
  /** The staff notifications register and its compose drawer. */
  register: {
    base: 'notifications.view',
    noun: 'this notice',
    stands: 'its title, who it went to, which channels it went out on, when, and whether it was read',
    reassurance: 'Nothing is broken and the notice was not sent empty.',
  },
  /** A resident's or a property's communications timeline. */
  timeline: {
    base: 'the permission that opens this record',
    noun: 'this entry',
    stands: 'its subject, which channel it went out on, when, who logged it, and whether it was delivered',
    reassurance: 'Nothing is broken, the message was sent, and this entry is the record that the council wrote to them.',
  },
  /** The stored copy of the email as the resident received it. */
  sentCopy: {
    base: 'the permission that opens this record',
    noun: 'this message',
    stands: 'who it was sent to and from, its subject, when it was sent, whether it arrived, and what was attached to it',
    reassurance: 'Nothing is broken and the message was not sent empty.',
  },
} as const;

export type WithheldSurface = keyof typeof WITHHELD_SURFACE;

/**
 * WHAT A SCREEN SAYS WHERE THE WORDING WOULD HAVE BEEN.
 *
 * A sentence and not an empty field, for the reason every refusal in this product
 * is a sentence: an officer who opens a notice and finds the body blank concludes
 * the notice was sent blank, and the next thing they do is send it again. It is
 * composed HERE, beside the table that decides which notices are marked, and
 * printed verbatim by every screen that receives it — a lead-in written in the
 * browser as well would be a second decision about what an officer is told, taken
 * in the place least likely to be revisited.
 *
 * AND IT IS NOT AN ERROR. Nothing has gone wrong: the notice was composed, it was
 * sent, the resident read it, and this officer may not read its words. The
 * screens render it as `role="status"` in the brand wash and not in the error
 * styling, for the reason written at length above CappedRegisterNotice.tsx —
 * dressing a decision as a failure trains officers to ignore the red boxes that
 * do matter.
 */
export function bodyWithheldNote(marking: string, surface: WithheldSurface = 'register'): string {
  const s = WITHHELD_SURFACE[surface];
  return `The wording of ${s.noun} is withheld. It was raised by a module that marks its notices as carrying `
    + `personal circumstances, so reading what it said needs the ${marking} permission as well as ${s.base}. `
    + `Everything else about it stands: ${s.stands}. ${s.reassurance} If reading these is part of your job, an `
    + 'administrator can grant that permission in Administration → Users & Roles.';
}
