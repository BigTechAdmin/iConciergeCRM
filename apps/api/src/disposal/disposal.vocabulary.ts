/* =============================================================================
 * disposal.vocabulary.ts — the words, and the one sentence a records officer
 * actually reads.
 *
 * WHY A PHRASE BUILDER IS A REAL PIECE OF THIS MODULE
 * -----------------------------------------------------------------------------
 * A disposal class is five columns — an action, a number of years, a trigger, a
 * review flag and the authority's own wording. On screen those five columns are
 * a puzzle. As a sentence they are a check somebody can perform:
 *
 *      "Destroy 7 years after the property is sold"
 *
 * A records officer reading that against the published authority can tell in a
 * second whether the class was loaded correctly. Reading `retention_years: 7,
 * trigger_code: property_sold, disposal_action: destroy` they cannot, and the
 * one error this product must not make is the one nobody can see.
 *
 * That is why `disposal.trigger_kind.label` is stored as a phrase that reads
 * after a period ("after the property is sold") rather than as a dropdown
 * caption ("Property sold"). The dropdown caption is derived from the phrase
 * here; the phrase cannot be derived from the caption.
 * ===========================================================================*/

/** The five disposal actions 0215 allows, with the words a person uses. */
export const DISPOSAL_ACTIONS: Array<{ code: string; label: string; verb: string; description: string }> = [
  { code: 'destroy', label: 'Destroy', verb: 'Destroy',
    description: 'The record is destroyed once the retention period has run. The only action that consumes a record, and the only one that cannot be undone.' },
  { code: 'required_as_state_archive', label: 'Required as State archive', verb: 'Transfer to State Archives',
    description: 'The record is retained as a State archive and transferred to NSW State Archives. It is never destroyed by the council.' },
  { code: 'retain_in_agency', label: 'Retain in agency', verb: 'Retain',
    description: 'Kept by the council indefinitely. No date falls due, because there is nothing to fall due for.' },
  { code: 'transfer', label: 'Transfer', verb: 'Transfer',
    description: 'Custody passes to another body — an amalgamating council, a successor authority, or an agency taking over the function.' },
  { code: 'retain_permanently', label: 'Retain permanently', verb: 'Retain permanently',
    description: 'Never destroyed and never transferred. The disposal register itself is sentenced this way.' },
];

export const DISPOSAL_ACTION_CODES = DISPOSAL_ACTIONS.map((a) => a.code);

/** The states disposal.record_sentence.state can hold, in the order a record
 *  moves through them, with what each one MEANS to somebody looking at a list. */
export const SENTENCE_STATES: Array<{ code: string; label: string; description: string }> = [
  { code: 'unsentenced', label: 'Not sentenced',
    description: 'No disposal class applies yet — usually because the classification mapping this record falls under has no disposal class set.' },
  { code: 'awaiting_trigger', label: 'Awaiting trigger',
    description: 'Sentenced, but the event the retention period runs from has not happened. Normal, and often lasts years. It can never fall due from here.' },
  { code: 'sentenced', label: 'Sentenced',
    description: 'Sentenced and dated, and not yet due.' },
  { code: 'due', label: 'Due for disposal',
    description: 'The retention period has run. It appears on a disposal run — subject to every hold that covers it.' },
  { code: 'on_hold', label: 'On hold',
    description: 'Frozen by a GIPA application, litigation, an investigation or an audit. A hold beats a due date, always.' },
  { code: 'approved', label: 'Approved for disposal',
    description: 'On an authorised disposal run and waiting to be executed.' },
  { code: 'disposed', label: 'Disposed',
    description: 'Destroyed. What it was, and what authorised it, is in the disposal register.' },
  { code: 'retained_permanently', label: 'Retained permanently',
    description: 'Its class says it is never destroyed.' },
  { code: 'transferred', label: 'Transferred',
    description: 'Custody has passed to another body or to State Archives.' },
];

/** The states nothing may recompute, because a person decided them. Mirrors the
 *  first branch of disposal.sentence_state() in migration 0220 — if you change
 *  one, change the other, and db/disposaltest.js asserts they agree. */
export const DECIDED_STATES = ['on_hold', 'approved', 'disposed', 'transferred'];

/* ---------------------------------------------------------------------------
 * WHETHER AN AUTHORITY CAN AUTHORISE ANYTHING, IN WORDS.
 *
 * `class_load_state` has three values and only ONE of them lets a record fall
 * due. The other two both BLOCK disposal, and the dangerous one is 'partial':
 * it reads like a caveat on a working authority — "mostly loaded" — when what it
 * means is that rows of the class list were REFUSED and the register holds a
 * legal instrument with holes in it. The disposal run has always refused a
 * partial authority; the screens are what said nothing.
 *
 * So the three states carry their own wording, here, once, and both the
 * authority list and any screen that prints one use it rather than each deciding
 * what "partial" sounds like.
 * ------------------------------------------------------------------------- */
export const CLASS_LOAD_STATES: Array<{
  code: string; label: string; blocks: boolean; description: string;
}> = [
  { code: 'loaded', label: 'Classes loaded', blocks: false,
    description: 'The class list was loaded in full from the published authority. Records sentenced under it can fall due.' },
  { code: 'partial', label: 'Partly loaded — disposal blocked', blocks: true,
    description: 'Rows of the class list were refused, so LGERP holds a class list with holes in it. Nothing can be disposed of under this authority until the refused rows are corrected and the file loaded again.' },
  { code: 'not_loaded', label: 'No classes — disposal blocked', blocks: true,
    description: 'No class list has been loaded, so LGERP does not know a single retention period under this authority. Nothing can fall due and no record can be disposed of until the classes are loaded from the published authority.' },
];

export const classLoadState = (code: string | null | undefined) =>
  CLASS_LOAD_STATES.find((s) => s.code === code)
  ?? { code: String(code ?? ''), label: String(code ?? 'Unknown'), blocks: true,
       description: 'LGERP cannot tell whether this authority\'s class list was loaded, so it will not authorise a disposal under it.' };

/**
 * ONE AUTHORITY, READ AT A GLANCE: what it is, who issued it, whether it is in
 * force, whether its classes are loaded — and whether disposal is blocked under
 * it, which is the only one of those a records officer is really asking about.
 *
 * Composed on the server for the same reason every retention sentence is: two
 * apps composing it is two chances for one of them to call a half-loaded
 * authority good enough to dispose under.
 */
export function authorityStateSentence(a: {
  number?: string | null; status?: string | null; classLoadState?: string | null;
  classCount?: number | null; councilEdited?: number | null; supersededBy?: string | null;
  approvedOn?: string | Date | null; issuer?: string | null; sentencedRecords?: number | null;
}): string {
  const num = String(a.number ?? 'This authority');
  const load = classLoadState(a.classLoadState);
  const parts: string[] = [];

  if (a.status === 'in_force') parts.push(`${num} is IN FORCE`);
  else if (a.status === 'superseded') parts.push(`${num} has been SUPERSEDED${a.supersededBy ? ` by ${a.supersededBy}` : ''} and can no longer authorise a destruction`);
  else if (a.status === 'withdrawn') parts.push(`${num} has been WITHDRAWN and authorises nothing`);
  else parts.push(`${num} is a DRAFT and authorises nothing yet`);

  parts.push(a.classCount
    ? `${Number(a.classCount).toLocaleString('en-AU')} class(es) are loaded under it`
      + (a.councilEdited ? `, ${Number(a.councilEdited).toLocaleString('en-AU')} of which this council has corrected` : '')
    : 'no classes are loaded under it');

  parts.push(load.blocks ? `Disposal is BLOCKED under it: ${load.description}` : load.description);

  if (a.sentencedRecords) {
    parts.push(`${Number(a.sentencedRecords).toLocaleString('en-AU')} record(s) are sentenced under it`);
  }
  return parts.join('. ') + '.';
}

/* ---------------------------------------------------------------------------
 * A CLASS MAY HAVE MORE THAN ONE TRIGGER, AND THE SENTENCE HAS TO SAY SO.
 *
 * FA450-05.03 is "destroy 25 years after Date of Birth, OR 7 years after
 * Termination Date, whichever is the longer". Rendering that as one of its two
 * legs is not a shortened description — it is a screen showing a date eighteen
 * years earlier than the one the authority gives, next to a button that
 * destroys things. Thirty-six of the 1,048 classes in the ten published
 * authorities are like this, and they are the child, patient and
 * care-recipient ones.
 *
 * So the phrase builder folds the whole set, and where a leg's date is missing
 * the screen is told WHICH leg. See migration 0218 and 0220.
 * ------------------------------------------------------------------------- */
export type TriggerLeg = {
  seq: number;
  /** 'destroy' or 'state_archive', from the authority's own Destroyed/Archived. */
  action?: string | null;
  years: number;
  months: number;
  /** The authority's own field — 'UserDefined', 'DateClosed', or one of ours. */
  field?: string | null;
  /** The date's NOUN: 'Date of Birth', 'The property is sold or transferred'. */
  name: string;
  /** The same date written to read after a period: 'after Date of Birth'. */
  phrase: string;
  /** This record's date for this leg, and what it alone would fall due on.
   *  Absent on a class, present on a sentence. */
  date?: string | null;
  dueOn?: string | null;
};

export type ClassLike = {
  retentionYears?: number | null;
  retentionNote?: string | null;
  requiresReview?: boolean | null;
  disposalAction?: string | null;
  triggerCode?: string | null;
  triggerLabel?: string | null;
  triggers?: TriggerLeg[] | null;
  useEarliest?: boolean | null;
};

const actionOf = (code: string | null | undefined) =>
  DISPOSAL_ACTIONS.find((a) => a.code === code) ?? DISPOSAL_ACTIONS[0];

/**
 * The class as one sentence: "Destroy 7 years after the property is sold".
 *
 * The authority's own wording (`retention_note`) is never replaced by this — it
 * is shown beside it, because the authority's words are the legal text and this
 * is a rendering of what LGERP will actually DO. Where they disagree, the class
 * was loaded wrongly, and showing both is how somebody notices.
 */
/**
 * A period in words. Months are honoured because six classes in the published
 * authorities are 1, 3 or 6 months and `retention_years` truncated every one of
 * them to zero — which reads as "destroy immediately" and is a destruction up
 * to a year early.
 *
 * A GENUINE ZERO is a real instruction (FA367-01.06 destroys AT the Disposal
 * Date) and reads as "immediately". It must never be confused with NO PERIOD
 * RECORDED, which is not an instruction at all and reads as such — see
 * `retentionPhrase`, where the two produce different sentences.
 */
export function periodWords(years: number, months: number): string {
  const y = Math.max(0, Math.trunc(Number(years) || 0));
  const m = Math.max(0, Math.trunc(Number(months) || 0));
  if (!y && !m) return 'immediately';
  const parts: string[] = [];
  if (y) parts.push(`${y} year${y === 1 ? '' : 's'}`);
  if (m) parts.push(`${m} month${m === 1 ? '' : 's'}`);
  return parts.join(' ');
}

/** One leg as it is read: "25 years after Date of Birth". */
export function legPhrase(t: TriggerLeg): string {
  return `${periodWords(t.years, t.months)} ${String(t.phrase || '').trim()}`.trim();
}

/**
 * The whole trigger set as one sentence a records officer can check against the
 * published authority:
 *
 *   "Destroy 25 years after Date of Birth, or 7 years after Termination Date —
 *    whichever is later"
 *
 * The tail is not decoration. "Whichever is later" is the authority's own rule
 * and the reason the class is safe; without it a reader has no way to know
 * whether the two legs are alternatives, conditions or a mistake in the load.
 */
export function triggerSetPhrase(c: ClassLike): string | null {
  const legs = (c.triggers ?? []).filter(Boolean);
  if (legs.length < 2) return null;
  const act = actionOf(c.disposalAction);
  const tail = c.useEarliest ? 'whichever is earlier' : 'whichever is later';
  const body = legs.map(legPhrase).join(', or ');
  const lead = c.requiresReview ? `${act.verb} after review, no earlier than` : act.verb;
  return `${lead} ${body} — ${tail}`;
}

/**
 * THE LEGS, EACH AS A LINE A SCREEN CAN PRINT.
 *
 * The wording is built HERE and shipped to the client, rather than the client
 * being handed years and months and asked to compose it. Two apps composing the
 * same retention sentence is two chances to write "0 years" where the authority
 * said six months, and the staff app and the API would then disagree about what
 * a class says on the screen a council checks its legal instrument against.
 */
export function triggerLines(c: ClassLike): Array<{
  seq: number; name: string; text: string; date?: string | null; dueOn?: string | null;
}> {
  return (c.triggers ?? []).map((t) => ({
    seq: t.seq,
    name: t.name,
    text: legPhrase(t),
    date: t.date ?? null,
    dueOn: t.dueOn ?? null,
  }));
}

/** What a record with an undated leg is waiting for, named. "Awaiting a trigger"
 *  without saying which is how somebody signs off a destruction that is not
 *  due: on a two-leg class one of the legs may be decades past. */
export function awaitingPhrase(names: Array<string | null | undefined>): string | null {
  const n = (names ?? []).map((x) => String(x ?? '').trim()).filter(Boolean);
  if (!n.length) return null;
  const list = n.length === 1 ? n[0] : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
  return `Waiting on ${list}`;
}

export function retentionPhrase(c: ClassLike): string {
  const act = actionOf(c.disposalAction);
  const years = c.retentionYears == null ? null : Number(c.retentionYears);
  const permanent = c.disposalAction === 'retain_permanently';

  if (permanent) return 'Retain permanently — never destroyed';

  /* THE TRIGGER SET WINS WHENEVER THERE IS ONE. `disposal.class_trigger` is the
   * authority for a class's periods (0218); `retention_years` and
   * `trigger_code` beside it are a summary that is NULL for a multi-trigger
   * class precisely so nothing reads one leg of it as the whole class. Reading
   * the legs is also what makes months and a genuine zero visible, neither of
   * which survives the legacy integer. */
  const set = triggerSetPhrase(c);
  if (set) return set;
  const only = (c.triggers ?? [])[0];
  if (only) {
    return c.requiresReview
      ? `${act.verb} after review, no earlier than ${legPhrase(only)}`
      : `${act.verb} ${legPhrase(only)}`;
  }

  const phrase = (c.triggerLabel || '').trim();
  // "Required as State archive" with no period is the authority saying the
  // record goes to State Archives and is never destroyed by the council. Reading
  // that back as "Transfer to State Archives after the file is closed — no
  // retention period given" makes a complete class look like a broken one.
  if (c.disposalAction === 'required_as_state_archive' && years == null) {
    return `Required as State archive — transferred, never destroyed by the council`;
  }
  if (c.disposalAction === 'retain_in_agency' && years == null) {
    return 'Retain in agency — kept indefinitely, no date falls due';
  }
  if (c.triggerCode === 'never' && !years) return `${act.verb} — no retention period runs`;

  const period = years == null ? null
    : years === 0 ? 'immediately'
    : `${years} year${years === 1 ? '' : 's'}`;

  // A review class has no due date by design: a person decides. Saying "7 years
  // then review" where the authority gives both is honest; saying "destroy after
  // review" where it gives no period is the whole point of the review flag.
  if (c.requiresReview) {
    return period
      ? `${act.verb} after review, no earlier than ${period}${phrase ? ' ' + phrase : ''}`
      : `Review ${phrase || 'when it is next looked at'}, then ${act.verb.toLowerCase()}`;
  }
  if (!period) return `${act.verb}${phrase && phrase !== 'never — the record is retained permanently' ? ' ' + phrase : ''} — no retention period given`;
  return `${act.verb} ${period}${phrase ? ' ' + phrase : ''}`;
}

/** A trigger's phrase as a standalone caption for a dropdown: the stored label
 *  is written to read after a period, so the first letter is lifted here rather
 *  than a second wording being stored that could drift from the first. */
export function triggerCaption(label: string | null | undefined): string {
  const s = String(label ?? '').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

/* ---------------------------------------------------------------------------
 * The one validation that has to say the same thing in three places — the CSV
 * loader, the single-class editor, and (as a last line) the CHECK constraint in
 * migration 0215.
 * ------------------------------------------------------------------------- */

export type ClassInput = {
  classNo: string;
  disposalAction: string;
  retentionYears: number | null;
  requiresReview: boolean;
  triggerCode: string | null;
  /** How many triggers the class carries. A class with trigger rows says WHEN on
   *  them, not in `retentionYears` — which is NULL for every multi-trigger class
   *  by design (0218). Optional so a caller written before trigger sets existed
   *  is validated exactly as it was. */
  triggerCount?: number | null;
};

/**
 * Refuse a class that would compute a due date of "now".
 *
 * `class_destroy_needs_period_chk` in 0215 catches this too, but a constraint
 * violation surfacing out of a 4,000-row CSV load says
 * `new row for relation "class" violates check constraint` and names neither the
 * row nor the problem. An operator cannot act on that. This says which class and
 * what to do about it, and it runs identically for a dry run and a commit.
 *
 * Returns null when the class is fine, or the sentence the operator reads.
 */
export function classRefusal(c: ClassInput): string | null {
  if (!c.classNo) {
    return 'Class number is required — it is how the authority identifies this class, and how a record says what authorised its destruction.';
  }
  if (!DISPOSAL_ACTION_CODES.includes(c.disposalAction)) {
    return `Class ${c.classNo}: "${c.disposalAction}" is not a disposal action. We accept ${DISPOSAL_ACTION_CODES.join(', ')}.`;
  }
  if (c.retentionYears != null && (!Number.isInteger(c.retentionYears) || c.retentionYears < 0)) {
    return `Class ${c.classNo}: the retention period must be a whole number of years, not "${c.retentionYears}".`;
  }
  if (c.disposalAction === 'destroy' && c.retentionYears == null && !c.requiresReview
      && !Number(c.triggerCount ?? 0)) {
    return `Class ${c.classNo} says DESTROY but does not say when. Give it a retention period as a whole number of years, `
      + `or mark it as requiring review if the authority leaves the decision to a person. `
      + `LGERP will not read the period out of the wording ("retain minimum of 7 years after action completed"), `
      + `because a period read wrongly by one year is an unlawful destruction that nothing can undo — `
      + `put the number in its own column.`;
  }
  return null;
}

/* ---------------------------------------------------------------------------
 * ONE ROW OF CLASS COLUMNS, RENDERED — used by every screen that prints what a
 * record or a document is filed as.
 *
 * There is exactly one composer of a retention sentence in this product, and
 * this is the wrapper the three consumers of it share (the Records panel on a
 * record, the file view, and the per-document override dialog behind both). A
 * second wrapper would be a second chance to render a two-leg class as one of
 * its legs — "25 years after Date of Birth, or 7 years after Termination Date,
 * whichever is later" printed as the seven-year leg is a destruction date
 * eighteen years early, on a screen whose whole job is to be checked.
 *
 * A row with no `classId` is not an error: it is a document nothing has
 * sentenced yet. It comes back with a null phrase and no legs, so a screen can
 * say "not sentenced yet" rather than printing an empty sentence.
 * ------------------------------------------------------------------------- */
export function withClassPhrase<T extends Record<string, any>>(r: T): T & {
  phrase: string | null;
  legs: ReturnType<typeof triggerLines>;
} {
  if (!r?.classId) return { ...(r as any), phrase: null, legs: [] };
  return {
    ...(r as any),
    phrase: retentionPhrase({
      disposalAction: r.disposalAction, requiresReview: r.requiresReview,
      retentionYears: r.retentionYears, triggers: r.triggers, useEarliest: r.useEarliest,
    }),
    legs: triggerLines({ triggers: r.triggers }),
  };
}
