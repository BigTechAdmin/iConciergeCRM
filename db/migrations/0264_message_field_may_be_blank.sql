/* ---------------------------------------------------------------------------
 * A FIELD THAT IS NOT ALWAYS THERE HAS TO SAY SO.
 *
 * Every field on the Notices to residents screen looks identical in the picker,
 * and a council reasonably assumes that a field the product offers is a field the
 * product fills in. Several are not, and they are not by design:
 *
 *   rates.hardship_decided       decisionReason is empty on a refusal where the
 *                                officer typed no reason, which is the ordinary
 *                                case. conditions is empty on any approval without
 *                                conditions. amount is empty on a deferral or an
 *                                extension, because no money is being remitted.
 *   rates.arrangement_activated  amount, frequency and nextDueDate are each empty
 *                                on an arrangement that carries no per-period
 *                                figure, which a target-amount arrangement does
 *                                not.
 *   rates.payment_receipted      balanceAfter is deliberately WITHHELD when the
 *                                person paying is not the ratepayer of record, so
 *                                that paying somebody's rates does not disclose
 *                                what they owe.
 *   property_claim.reviewed      note is empty unless staff wrote a review note.
 *   ar / certificate / document  message is the officer's optional covering note.
 *
 * The wording built into the product guards every one of these with a
 * conditional. A council's own wording cannot, because nothing told the person
 * writing it. So "Reason: {{decisionReason}}" arrives as "Reason:" on the most
 * carefully read email a rates office sends, and the author had no way to know.
 *
 * Two columns rather than one. `always_present` is what the picker and the gate
 * read; `blank_when` is the sentence shown to the author, written per field,
 * because "may be blank" is not useful and "may be blank when the officer did not
 * type a reason" tells them exactly what to write around it.
 *
 * Note what this deliberately does NOT do: it does not make the renderer invent a
 * value, and it does not drop a paragraph that comes out short. Both would be the
 * product guessing at what a council meant to say. Telling the author the truth
 * while they are writing is the only honest option.
 * ------------------------------------------------------------------------- */

ALTER TABLE platform.message_field
  ADD COLUMN IF NOT EXISTS always_present boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS blank_when text;

COMMENT ON COLUMN platform.message_field.always_present IS
  'False when the code that sends this event does not always supply this field. '
  'The field picker marks it and the preview can render the message as it looks '
  'with every one of them empty.';
COMMENT ON COLUMN platform.message_field.blank_when IS
  'The sentence shown to whoever is writing the wording, saying WHEN this field '
  'comes out blank. Required whenever always_present is false.';

/* A marked field with no explanation is worse than no mark: the author is told
 * something is wrong and not what. Enforced rather than documented. */
ALTER TABLE platform.message_field
  DROP CONSTRAINT IF EXISTS message_field_blank_when_chk;
ALTER TABLE platform.message_field
  ADD CONSTRAINT message_field_blank_when_chk
  CHECK (always_present OR (blank_when IS NOT NULL AND btrim(blank_when) <> ''));
