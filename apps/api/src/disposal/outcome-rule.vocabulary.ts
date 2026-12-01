/* =============================================================================
 * THE WORDS AND THE REFUSALS FOR AN OUTCOME RULE A COUNCIL WRITES ITSELF.
 *
 * ======================= WHY THIS FILE EXISTS AT ALL ========================
 *
 * Migration 0232 shipped six outcome rules and the two indexes that keep them
 * honest, and OutcomeController shipped `confirm` and `reorder`. That left a
 * council able to agree with LGERP and able to change its mind about the ORDER,
 * and able to do nothing else. In particular:
 *
 *   • `is_shipped = false` — "created by this council" — was UNREACHABLE. The
 *     rules screen printed that provenance for a row no council could ever
 *     produce, which is a label describing a state the product cannot enter.
 *   • A council that disagreed with a shipped rule had NO REMEDY but SQL. FA450
 *     is an instrument, not a fact: two councils reading "approved subdivision"
 *     against a consent that later lapsed genuinely disagree, and the seed's own
 *     header invites the disagreement ("Move this rule below the lapsed one if
 *     your council reads it the other way"). Inviting it and then refusing to
 *     record it is worse than not inviting it.
 *
 * So the editor. And because a rule decides how long a development file is kept
 * — twenty years, seven, or for ever as a State archive — every refusal it can
 * produce is written HERE, in the words a records officer reads, rather than
 * left to surface as `duplicate key value violates unique constraint
 * "uq_outcome_rule_catchall"`. A constraint violation is not an error message.
 * It names an index; it does not say what the person did, what the product will
 * not do, or what to do instead, and the person it is shown to is configuring a
 * destruction decision.
 *
 * ===================== THE SCHEMA IS STILL THE LAST WORD ====================
 *
 * NOTHING here replaces a constraint. 0232's CHECKs and its two partial unique
 * indexes are what actually hold, and they hold against SQL, a migration and a
 * future caller that forgets this file. These functions run FIRST so that the
 * normal path produces a sentence instead of a stack trace — belt over braces,
 * in that order, never instead of.
 *
 * =============== AND THE VOCABULARY IS STILL A VOCABULARY ===================
 *
 * 0232's header: a rule names a FACT the register publishes, and code resolves
 * it. There is no free text anywhere in a condition — not the fact, not the
 * operator, and not the value where the fact publishes a closed set. That is
 * what stops the rule editor being arbitrary SQL evaluated on the screen that
 * decides destructions, and it is why `validateRule` refuses a value outside a
 * published set rather than storing it: a rule built on a status code that
 * stopped existing matches nothing for ever, and a rule that matches nothing is
 * invisible — the records it would have caught fall to the catch-all and every
 * screen looks finished.
 * ===========================================================================*/

/** Mirrors `outcome_rule_operator_chk` in migration 0232. */
export type RuleOperator =
  'eq' | 'ne' | 'in' | 'not_in' | 'is_true' | 'is_false' | 'is_null' | 'not_null' | 'gte' | 'lte';

/**
 * THE OPERATORS, WITH THE WORDS THE SCREEN PRINTS AND THE KINDS EACH ONE MEANS
 * ANYTHING FOR.
 *
 * `kinds` is not decoration. "approved" is not greater than "refused", and a
 * rule that pretended it was would decide a retention on alphabetical order —
 * `testRule` in outcome-sentencing.service.ts already refuses to evaluate one
 * and REPORTS it, which is the right behaviour for a rule that already exists.
 * For a rule being WRITTEN the right behaviour is to refuse it at the point of
 * writing, so a council never saves a condition that can only ever come back as
 * a problem on the screen it was saved from.
 *
 * `needsValue` decides whether the editor shows a value control at all: asking
 * for a value beside "is not recorded" is asking a question with no answer.
 */
export const RULE_OPERATORS: Array<{
  code: RuleOperator; label: string; needsValue: boolean; multi: boolean;
  kinds: Array<'text' | 'boolean' | 'number' | 'date'>;
}> = [
  { code: 'eq',       label: 'is',                 needsValue: true,  multi: false, kinds: ['text', 'number', 'date'] },
  { code: 'ne',       label: 'is not',             needsValue: true,  multi: false, kinds: ['text', 'number', 'date'] },
  { code: 'in',       label: 'is one of',          needsValue: true,  multi: true,  kinds: ['text', 'number'] },
  { code: 'not_in',   label: 'is none of',         needsValue: true,  multi: true,  kinds: ['text', 'number'] },
  { code: 'is_true',  label: 'is true',            needsValue: false, multi: false, kinds: ['boolean'] },
  { code: 'is_false', label: 'is false',           needsValue: false, multi: false, kinds: ['boolean'] },
  { code: 'is_null',  label: 'is not recorded',    needsValue: false, multi: false, kinds: ['text', 'boolean', 'number', 'date'] },
  { code: 'not_null', label: 'is recorded',        needsValue: false, multi: false, kinds: ['text', 'boolean', 'number', 'date'] },
  { code: 'gte',      label: 'is that or later / greater', needsValue: true, multi: false, kinds: ['number', 'date'] },
  { code: 'lte',      label: 'is that or earlier / less',  needsValue: true, multi: false, kinds: ['number', 'date'] },
];

export const ruleOperator = (code: string | null | undefined) =>
  RULE_OPERATORS.find((o) => o.code === code) ?? null;

/** What a rule DOES, in the two words the screen uses for the two actions. */
export const RULE_ACTIONS: Array<{ code: 'sentence' | 'review'; label: string; description: string }> = [
  { code: 'sentence', label: 'File it under a class',
    description: 'The record and every document on its file move to the class this rule names, and the rules below it are not reached.' },
  { code: 'review', label: 'Ask a records officer',
    description: 'Nothing is assigned. The question goes to the outcome review queue and evaluation carries on, so the record still gets '
      + 'the best class the rules can give it without a judgement. Answering "yes" applies the class this rule names; "no" is recorded '
      + 'and never asked again.' },
];

/** What a caller sent, before any of it is believed. */
export interface RuleInput {
  label?: string | null;
  factCode?: string | null;
  operator?: string | null;
  value?: string | null;
  action?: string | null;
  classId?: string | null;
  question?: string | null;
  reason?: string | null;
}

/** What survived validation, in the shape the table holds. */
export interface RuleWrite {
  label: string;
  factCode: string | null;
  operator: RuleOperator | null;
  value: string | null;
  action: 'sentence' | 'review';
  classId: string | null;
  question: string | null;
  reason: string | null;
  /** True where this rule has no condition — it matches everything, so it must
   *  be last and there may be only one active one per register. */
  isCatchAll: boolean;
}

/** The published fact, as `facts()` returns it, for the checks below. */
export interface FactLike {
  factCode: string;
  label?: string | null;
  valueKind?: string | null;
  allowedValues?: string[] | null;
  isActive?: boolean | null;
}

/**
 * EVERYTHING THAT CAN BE WRONG WITH A RULE BEFORE IT REACHES THE DATABASE, IN
 * ENGLISH — and nothing that can be wrong with it in relation to the OTHER
 * rules, which needs the transaction and lives in the service.
 *
 * Returns the row to write, or throws a message. The message is the whole
 * product of this function: it names what was sent, why it will not work, and
 * what would work instead, because the alternative on this screen is a records
 * officer who cannot tell a rule they typed wrongly from a feature that is
 * broken.
 */
export function validateRule(
  input: RuleInput, facts: FactLike[],
  cls: { classNo?: string | null; authority?: string | null; isHeading?: boolean | null; isActive?: boolean | null } | null,
): RuleWrite {
  const fail = (m: string): never => { throw new Error(m); };

  const label = String(input.label ?? '').trim();
  if (!label) fail('Give the rule a name. It is what the rules screen, the review queue and the record’s own panel call it — "Approved subdivision", not "rule 4".');
  if (label.length > 120) fail('That name is too long for the screens it appears on. Keep it under 120 characters and put the detail in the reason.');

  const action = String(input.action ?? 'sentence').trim() as 'sentence' | 'review';
  if (action !== 'sentence' && action !== 'review') {
    fail(`A rule either files the record under a class ("sentence") or asks a records officer ("review"). "${input.action}" is neither.`);
  }

  /* ---- THE CONDITION ------------------------------------------------------
   * A rule with no fact is the CATCH-ALL: it matches everything. That is a real
   * and necessary rule — it is what catches an ordinary approval — but it is
   * also the one shape that makes every rule below it unreachable, so it is
   * named as such here and placed last by the caller. */
  const factCode = String(input.factCode ?? '').trim() || null;
  const opCode = String(input.operator ?? '').trim() || null;
  const isCatchAll = !factCode;

  if (!factCode && opCode) {
    fail('A rule with no fact is the catch-all — it matches every record, so it cannot also have a test. Choose a fact, or leave both empty.');
  }

  let operator: RuleOperator | null = null;
  let value: string | null = null;

  if (factCode) {
    const fact = facts.find((f) => f.factCode === factCode);
    if (!fact) {
      fail(`This register does not publish a fact called "${factCode}". A rule can only be built out of the facts the register genuinely `
        + `answers, so that it cannot match nothing for ever: ${facts.map((f) => f.factCode).join(', ') || 'none are published'}.`);
    }
    if (fact!.isActive === false) {
      fail(`"${fact!.label || factCode}" is no longer answered by this register, so a rule built on it would match nothing for ever.`);
    }
    if (!opCode) fail(`Choose what to test about "${fact!.label || factCode}". A fact with no test does not say anything.`);

    const op = ruleOperator(opCode);
    if (!op) {
      fail(`"${opCode}" is not a test LGERP knows how to make. The tests are: ${RULE_OPERATORS.map((o) => o.label).join(', ')}.`);
    }
    const kind = (String(fact!.valueKind ?? 'text') as 'text' | 'boolean' | 'number' | 'date');
    if (!op!.kinds.includes(kind)) {
      /* THE ONE THAT MATTERS: ordering a text fact. "approved" is not greater
       * than "refused" and a rule that pretended it was would decide a
       * retention on alphabetical order. Refused where it is written rather
       * than reported for ever afterwards on the screen it was written from. */
      fail(`"${fact!.label || factCode}" is ${kind}, and "${op!.label}" cannot mean anything about a ${kind} value. `
        + `For a ${kind} fact the tests are: ${RULE_OPERATORS.filter((o) => o.kinds.includes(kind)).map((o) => o.label).join(', ')}.`);
    }
    operator = op!.code;

    if (op!.needsValue) {
      const given = String(input.value ?? '').trim();
      if (!given) fail(`"${op!.label}" needs a value to compare against — "${fact!.label || factCode}" ${op!.label} what?`);
      value = given;

      const wanted: string[] = op!.multi
        ? given.split(',').map((v) => v.trim()).filter(Boolean)
        : [given];
      if (op!.multi && !wanted.length) fail(`Give at least one value for "${op!.label}", separated by commas.`);

      /* A CLOSED SET IS CLOSED. `allowed_values` is read from the council's own
       * catalogue when the facts are published, so a value outside it is not a
       * matter of taste — it is a rule that matches nothing, and a rule that
       * matches nothing is invisible. */
      const allowed = (fact!.allowedValues ?? []).map((v) => String(v));
      if (allowed.length) {
        const lower = new Set(allowed.map((v) => v.toLowerCase()));
        const bad = wanted.filter((v) => !lower.has(v.toLowerCase()));
        if (bad.length) {
          fail(`"${fact!.label || factCode}" can only be ${allowed.join(', ')}. ${bad.join(', ')} `
            + `${bad.length === 1 ? 'is not one of them' : 'are not among them'}, so this rule would match nothing for ever.`);
        }
        // Stored in the catalogue's own spelling, so the rule keeps matching if
        // a council changes the case of a status.
        value = wanted.map((v) => allowed.find((a) => a.toLowerCase() === v.toLowerCase()) ?? v).join(',');
      } else {
        value = wanted.join(',');
      }

      if (kind === 'date' && (operator === 'gte' || operator === 'lte') && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        fail(`A date is compared as a calendar date — 2026-07-01. "${value}" is not one, so the rule could never be evaluated.`);
      }
      if (kind === 'number' && wanted.some((v) => !Number.isFinite(Number(v)))) {
        fail(`"${fact!.label || factCode}" is a number, so the value has to be one. "${value}" is not.`);
      }
    }
  }

  /* ---- WHAT IT DOES ------------------------------------------------------
   * 0232's `outcome_rule_complete_chk` says a 'sentence' rule names a class and
   * a 'review' rule asks something, "either way a rule that does nothing is a
   * rule that reads like a decision". Both halves said here in words. */
  let classId = String(input.classId ?? '').trim() || null;
  let question = String(input.question ?? '').trim() || null;

  if (action === 'sentence') {
    if (!classId) {
      fail('A rule that files the record has to say WHERE. Choose the disposal class it files under — a rule that assigns nothing '
        + 'sentences nothing, while reading on the screen like a decision that has been made.');
    }
    if (question) {
      // Not an error worth refusing: a question on a sentencing rule is simply
      // never asked. Dropped rather than stored, so nothing on any screen shows
      // a question that will not be put to anybody.
      question = null;
    }
  } else {
    if (!question) {
      fail('A rule that asks has to say WHAT it asks. Write the question a records officer will answer — "Is this a significant '
        + 'application, one of precedent, substantial public interest, or affecting a heritage item?"');
    }
    if (!classId) {
      fail('A question needs to say what a "yes" DOES. Choose the class the record moves to when a records officer answers yes; '
        + 'answering no leaves the record on whatever the rules below give it.');
    }
  }

  if (classId) {
    if (!cls) fail('That disposal class no longer exists. Choose one from an authority whose classes have been loaded.');
    /* A HEADING IS NEVER SELECTABLE — anywhere in this product, and least of all
     * here. A heading is a function or an activity; it carries no retention
     * period and authorises nothing, so a rule pointed at one would sentence
     * nothing while looking completely configured on every screen. */
    if (cls!.isHeading) {
      fail(`${cls!.classNo} is a heading — a function or an activity — not a disposal class. It carries no retention period and `
        + 'authorises nothing, so a rule pointed at it would sentence nothing while looking configured. Choose one of the classes inside it.');
    }
    if (cls!.isActive === false) {
      fail(`${cls!.classNo} has been switched off, so nothing can be sentenced to it. Switch the class back on, or point this rule `
        + 'at the class that replaced it.');
    }
  } else {
    classId = null;
  }

  const reason = String(input.reason ?? '').trim() || null;

  return {
    label, factCode, operator, value, action, classId, question, reason, isCatchAll,
  };
}

/**
 * WHICH RULES CAN NEVER FIRE, AND WHY — computed over the rules as they stand.
 *
 * "First match wins" is the whole evaluation model, and its cost is that a rule
 * can be perfectly well-formed, marked active, drawn on the screen with a class
 * beside it, and completely dead: evaluation STOPS at the first rule that
 * assigns a class, so everything below the catch-all is never reached. Nothing
 * errors, nothing warns, and the applications that rule was written for are
 * quietly sentenced by the catch-all instead.
 *
 * That is the failure this function exists to make visible. It is the same
 * reasoning `evaluate` uses on one record ("Not reached — an earlier rule
 * already decided the class"), stated over the rule SET so it can be seen
 * without having to find a record to try it on.
 *
 * Only a rule with no condition is treated as unconditional. A condition that
 * happens to be true of every record a council holds today is not — it is a
 * fact about the data, it changes tomorrow, and calling it unreachable would be
 * a warning that comes and goes on its own.
 */
export function unreachableFrom(rules: Array<{
  id: string; seq: number; label: string; isActive?: boolean | null;
  factCode?: string | null; action?: string | null; classId?: string | null;
}>): Map<string, string> {
  const out = new Map<string, string>();
  const active = rules.filter((r) => r.isActive !== false).sort((a, b) => a.seq - b.seq);
  const catchAll = active.find((r) => !r.factCode && r.action === 'sentence' && !!r.classId);
  if (!catchAll) return out;
  for (const r of active) {
    if (r.seq <= catchAll.seq) continue;
    out.set(r.id, `This rule can never fire. "${catchAll.label}" above it (rule ${catchAll.seq}) matches every record and files it, `
      + 'and evaluation stops at the first rule that files. Move this rule above it, or the records it was written for will keep '
      + `being filed as "${catchAll.label}".`);
  }
  return out;
}
