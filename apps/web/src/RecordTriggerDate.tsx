import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { BRAND_WASH, BRAND_EDGE, cssVars, cssPx } from './ui';
import { Drawer } from './Drawer';
/* THE PRODUCT'S OWN DIALOG, over this one. Recording a date that makes a record
 * destroyable today, and shortening a retention by deciding a review, are both
 * questions that have to be ASKED in the product's own words rather than saved
 * and explained afterwards. See Dialog.tsx. */
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* =============================================================================
 * RECORDING THE EVENT A RETENTION RUNS FROM.
 *
 * ---- Why this screen exists -------------------------------------------------
 *
 * The whole premise of the disposal module is that a retention period runs from
 * a TRIGGER and not from creation: a development file sentenced today may not be
 * triggered for a decade. The product could compute a due date, hold a date per
 * leg of a multi-trigger class, fold the set and refuse everything it should,
 * and there was NOWHERE to write the date down. `POST
 * /api/disposal/trigger-date/...` existed and its only callers were two test
 * suites.
 *
 * Measured against the shipped register: of 900 active destroy classes, seven
 * can produce a due date on their own for an ordinary document, 480 can for a
 * service request's attachment, and 420 need a person. 585 of the 1,087 shipped
 * trigger legs have no automatic source at all: Date Inactive, Date Superseded,
 * Expiry Date, Last Reference Date, Disposal Date, Date Closed, Date of Birth,
 * Termination Date. Without this screen a council with no EDRMS, which is the
 * council this module exists for, can never dispose of a planning document, a
 * rates notice, a property file or a personnel file.
 *
 * ---- The three things it must do --------------------------------------------
 *
 *  1. NAME THE EVENT, NOT ASK FOR "A DATE". On a class that runs from two or
 *     three dates the officer is recording WHICH EVENT HAPPENED, and a bare date
 *     box would make that choice invisible. So the legs are radio buttons
 *     carrying the authority's own words for each date, the field it comes from,
 *     and what that leg alone would fall due on.
 *
 *  2. STATE THE CONSEQUENCE BEFORE THE CLICK. Recording a date is the act that
 *     can make a record destroyable, sometimes immediately: a file closed in
 *     2009 on a seven-year class is due the moment the date is written down. The
 *     resulting due date is shown, live, before anything is saved, and where it
 *     has already passed the officer is asked to confirm in those words.
 *
 *  3. NOT COMPUTE ANYTHING. Every date on this screen comes from the server,
 *     from the same assembly the save runs (`disposal.preview_trigger_date`).
 *     There is one piece of due-date arithmetic in this product; a second one
 *     written in the browser for a preview is how the preview and the save come
 *     to disagree on the one screen where somebody is about to make records
 *     destroyable.
 *
 * ---- What it deliberately does not do ---------------------------------------
 * It does not compose a retention sentence, name a trigger or word a refusal.
 * All three come from disposal.vocabulary.ts on the server, already printed,
 * because a class with two triggers rendered as one of its legs is a due date
 * eighteen years early.
 * ========================================================================= */

/** The document being dated. Every caller has these three by the time it opens
 *  the dialog; `title` is only for the heading. */
export type TriggerTarget = {
  blobTable: string; blobColumn: string; rowId: string; title?: string | null;
};

type Leg = {
  seq: number; name: string; phrase?: string | null; field?: string | null;
  date?: string | null; dueOn?: string | null; years?: number | null; months?: number | null;
};

/** 14/08/2019 from a timestamp or a date, the way every other records screen
 *  prints one. Empty rather than a placeholder glyph: every call site here has a
 *  sentence around it that reads correctly without one. */
const dmy = (v: unknown): string => {
  const s = String(v ?? '').slice(0, 10);
  return s ? s.split('-').reverse().join('/') : '';
};

/** The amber the neighbouring records screens already warn in. A literal rather
 *  than a brand token on purpose, for the reason DisposalAuthorities gives: a
 *  council rebranding to an amber palette must not turn every warning into
 *  decoration. */
const WARN_BG = 'var(--lg-grey-50-2)', WARN_EDGE = 'var(--lg-orange-150)', WARN_INK = 'var(--lg-orange-700-9)';

/* ---------------------------------------------------------------------------
 * THE DIALOG.
 *
 * `onDone` carries the server's own sentence back to whichever screen opened
 * this, so the confirmation a records officer reads is the one the API wrote
 * rather than a second wording of it.
 * ------------------------------------------------------------------------- */
export function RecordTriggerDateDialog({ doc, onClose, onDone }: {
  doc: TriggerTarget; onClose: () => void; onDone: (message: string) => void;
}) {
  const [sentence, setSentence] = useState<any | null>(null);
  const [seq, setSeq] = useState<number | null>(null);
  const [date, setDate] = useState('');
  const form = useDialogForm();
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  const dateRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    api.recordSentenceFor(doc.blobTable, doc.blobColumn, doc.rowId)
      .then((s) => {
        if (!live) return;
        setSentence(s);
        /* THE LEG THE RECORD IS ACTUALLY WAITING ON, chosen for the officer
           rather than defaulting to the first. On a two-leg class the undated
           one is the one they have come here about, and preselecting leg 1 on a
           record whose leg 1 is already dated invites overwriting a date that
           was right. */
        const legs: Leg[] = (s?.triggers ?? []) as Leg[];
        const waiting = legs.find((t) => !t.date);
        setSeq(Number((waiting ?? legs[0])?.seq ?? 1));
      })
      .catch((e: any) => { if (live) setErr(String(e?.message || e)); });
    return () => { live = false; };
  }, [doc.blobTable, doc.blobColumn, doc.rowId]);

  /* THE CONSEQUENCE, LIVE, FROM THE SERVER.
   *
   * Debounced, because it fires on every keystroke in a date box and a native
   * date input emits partial values ("0002-01-01") while somebody types the
   * year. Nothing is written by it, so a stale answer is harmless, but a stale
   * answer must never be SHOWN as though it were current, which is why the
   * effect clears the preview the moment its inputs change. */
  useEffect(() => {
    if (seq == null) return;
    setPreview(null);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    let live = true;
    const t = setTimeout(() => {
      api.previewTriggerDate(doc.blobTable, doc.blobColumn, doc.rowId, { seq, triggerDate: date })
        .then((p) => { if (live) setPreview(p); })
        .catch(() => { /* the save states the refusal; a preview that failed says nothing */ });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [doc.blobTable, doc.blobColumn, doc.rowId, seq, date]);

  const legs: Leg[] = (sentence?.triggers ?? []) as Leg[];
  const chosen = legs.find((t) => Number(t.seq) === seq) ?? null;
  const multi = legs.length > 1;
  const dueNow = preview?.dueOn ? String(preview.dueOn).slice(0, 10) : null;
  const becomesDueToday = !!dueNow && dueNow <= new Date().toISOString().slice(0, 10);

  async function save() {
    if (!chosen) { setErr('Choose which event this date is.'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setErr('A trigger date is a calendar date. Type or pick the day the event happened.');
      dateRef.current?.focus();
      return;
    }
    /* THE CONSEQUENCE, ASKED RATHER THAN REPORTED. A date that makes the record
       destroyable the moment it is saved is the one case where "record it and
       see" is not good enough: the officer is agreeing to a destruction being
       possible, and the sentence they agree to is the server's own. */
    if (becomesDueToday && await ask({
      title: 'This makes the record destroyable now',
      consequence:
        `${preview?.consequence ?? ''}\n\n`
        + 'Nothing is destroyed by recording it. The record joins the due list, where a disposal run has to be proposed '
        + 'and authorised by a second officer before anything happens to it.',
      confirmLabel: 'Record the date',
    }) === null) return;

    setBusy(true); setErr(null);
    try {
      const r = await api.recordTriggerDate(doc.blobTable, doc.blobColumn, doc.rowId,
        { seq: chosen.seq, triggerDate: date, note: note.trim() || null });
      onDone(r?.dueOn
        ? `${chosen.name} recorded as ${dmy(date)}. The record falls due on ${dmy(r.dueOn)}.`
        : `${chosen.name} recorded as ${dmy(date)}. ${r?.awaiting ?? 'The record is still waiting on another date, so nothing about it is due.'}`);
    } catch (e: any) { setErr(String(e?.message || e)); }
    finally { setBusy(false); }
  }

  async function clear() {
    if (!chosen) return;
    if (await ask({
      title: `Remove the ${chosen.name} recorded here?`,
      consequence:
        'The record goes back to waiting for that event, and it STAYS there: the nightly recompute will not put the date '
        + 'back from the register. Nothing about the record is due while any of its dates is missing.\n\n'
        + 'This is the correction for a date recorded against the wrong record. Recording a date here again undoes it.',
      confirmLabel: 'Remove the date', danger: true,
    }) === null) return;
    setBusy(true); setErr(null);
    try {
      await api.recordTriggerDate(doc.blobTable, doc.blobColumn, doc.rowId,
        { seq: chosen.seq, triggerDate: null, note: note.trim() || null });
      onDone(`The ${chosen.name} is removed. The record is waiting on it again, and will stay waiting until somebody records one.`);
    } catch (e: any) { setErr(String(e?.message || e)); }
    finally { setBusy(false); }
  }

  return (
    <Drawer width={620} title="Record the date this retention runs from" onClose={onClose}
      footer={<>
        {chosen?.date && <button className="lg-btn--ghost" disabled={busy} onClick={() => { void clear(); }}>Remove the recorded date</button>}
        <button className="lg-btn--ghost" disabled={busy} onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        {/* `!chosen` is not a required field of its own: `chosen` is the leg the
            radio group above resolves to, and on a single-leg class it is always
            resolved. On a multi-leg class one radio is always checked, so this is
            only ever unset while the sentence is still loading, which the line in
            the body says. The DATE is the field, and it is the form's now. */}
        <button {...form.saveButton(() => { void save(); }, { busy: busy || !chosen })} className="lg-btn">
          {busy ? 'Recording…' : 'Record the date'}
        </button>
      </>}>
      {confirmNode}
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}

      {!sentence && !err && <div className="lg-text-muted lg-fs-md">Loading this record’s sentence…</div>}

      {sentence && (
        <>
          <div className="lg-fs-base lg-fw-700 lg-mb-1">
            {doc.title || sentence.title || 'This document'}
          </div>
          {/* WHAT THE CLASS ACTUALLY SAYS, WHOLE. The officer is about to start a
              period running; the period, its trigger and the fold rule are the
              thing they are checking against the published authority. */}
          <div className="lg-mb-4 lg-record-trigger-date__div-i2">
            <div className="lg-fw-700 lg-text-ink">
              {sentence.authorityNumber} {sentence.classNo}
              {sentence.classDescription ? ` · ${sentence.classDescription}` : ''}
            </div>
            <div className="lg-mt-1">{sentence.phrase}</div>
            {multi && (
              <div className="lg-text-muted lg-mt-1">
                {sentence.useEarliest ? 'Whichever falls earlier governs.' : 'Whichever falls later governs.'}{' '}
                While any of these dates is missing the record is not due, however long ago the others passed.
              </div>)}
          </div>

          {legs.length === 0 ? (
            /* NOT AN ERROR, AND NOT A RED BOX. A class whose period lives in the
               authority's wording rather than in a number of years has no date
               for anybody to record, and saying so is the answer. */
            <div className="lg-record-trigger-date__div-i3" style={cssVars({ '--lg-record-trigger-date-i3-background': cssPx(WARN_BG) })}>
              This class does not run from a date. Its period, if it has one, is in the authority’s own wording rather than
              in a number of years, so there is nothing here to record. If this record should be kept to a dated period,
              it is filed under the wrong class.
            </div>
          ) : (
            <>
              {multi ? (
                /* A RADIO GROUP, NOT A DATE BOX. On a class that runs from two or
                   three dates the officer is recording WHICH EVENT HAPPENED, and
                   a bare date box hides that choice completely. A termination
                   date written into the date-of-birth leg is a due date eighteen
                   years early with nothing on screen to show it. */
                <fieldset className="lg-record-trigger-date__dialog-fieldset">
                  <legend className="lg-label lg-mb-0 lg-record-trigger-date__dialog-legend">Which event has happened?</legend>
                  {legs.map((t) => (
                    <label key={t.seq} className="lg-flex lg-gap-2 lg-items-start lg-pointer lg-record-trigger-date__dialog-label">
                      <input type="radio" name="trigger-leg" checked={seq === Number(t.seq)} className="lg-mt-1"
                        onChange={() => { setSeq(Number(t.seq)); setDate(''); }} />
                      <span className="lg-fs-md lg-record-trigger-date__dialog-text">
                        <b className="lg-text-ink">{t.name}</b>
                        <span className="lg-text-muted">
                          {t.field && t.field !== 'UserDefined' ? ` · ${t.field}` : ''}
                          {t.phrase ? ` · ${t.years ?? 0} year(s) ${t.phrase}` : ''}
                        </span>
                        <span className={`lg-block ${(t.date) ? 'lg-record-trigger-date__span-i1--v1a' : 'lg-record-trigger-date__span-i1--v1b'}`}>
                          {t.date
                            ? `Recorded as ${dmy(t.date)}. This leg alone falls due ${dmy(t.dueOn)}`
                            : 'No date recorded yet. This is a leg the record is waiting on.'}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              ) : (
                <div className="lg-fs-md lg-text-muted lg-mb-3">
                  This class runs from one date: <b className="lg-text-ink">{legs[0].name}</b>
                  {legs[0].field && legs[0].field !== 'UserDefined' ? ` (${legs[0].field})` : ''}.
                  {legs[0].date ? ` It is currently recorded as ${dmy(legs[0].date)}.` : ' Nothing has been recorded against it yet.'}
                </div>
              )}

              <div className="lg-field">
                <label className="lg-label" htmlFor={form.id('date')}>
                  {chosen ? `${chosen.name}: the day it happened` : 'The day it happened'}
                  <RequiredMark />
                </label>
                {/* require()'s own `aria-describedby` is replaced rather than
                    dropped: this field already describes itself with two ids, and
                    the refusal region is added to them so the sentence a refused
                    press writes is read out alongside the two that were already
                    there. Keeping both is the point — losing either would be a
                    regression dressed up as a conversion. */}
                <DateInput {...form.require('date', 'The day it happened', date)} ref={dateRef} type="date" className="lg-input" wrapClassName="lg-record-trigger-date__dateinput-wrap-i4"
                  value={date} onChange={(e) => setDate(e.target.value)}
                  aria-describedby={`trigdate-h trigdate-effect ${form.errorId}`} />
                <div id="trigdate-h" className="lg-hint">
                  The date of the event itself, not the date you are writing it down. The retention period is counted from it.
                </div>
              </div>

              {/* THE CONSEQUENCE, IN A LIVE REGION. It changes as the date is
                  typed, and a records officer who is not looking at this corner
                  of the screen still has it announced. */}
              <div id="trigdate-effect" role="status" aria-live="polite" className="lg-mb-4">
                {preview && (
                  <div className={`lg-record-trigger-date__div-i5 ${((becomesDueToday ? 'warn' : 'brand') === 'warn') ? 'lg-record-trigger-date__div-i5--v1a' : 'lg-record-trigger-date__div-i5--v1b'}`} style={cssVars({ '--lg-record-trigger-date-i5-border': cssPx(`1px solid ${(becomesDueToday ? 'warn' : 'brand') === 'warn' ? WARN_EDGE : BRAND_EDGE}`), '--lg-record-trigger-date-i5-background': cssPx((becomesDueToday ? 'warn' : 'brand') === 'warn' ? WARN_BG : BRAND_WASH) })}>
                    {preview.consequence}
                    {becomesDueToday && (
                      <div className="lg-mt-2">
                        Nothing is destroyed by recording it: a disposal run still has to be proposed, and authorised by a
                        second officer, before anything happens to this record.
                      </div>)}
                  </div>)}
                {!preview && /^\d{4}-\d{2}-\d{2}$/.test(date) && (
                  <div className="lg-fs-md lg-text-muted">Working out what this would make the record due on…</div>)}
              </div>

              <div className="lg-field">
                <label className="lg-label" htmlFor="trignote">Where the date came from (kept with the sentence)</label>
                <input id="trignote" className="lg-input" value={note} onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g. settlement statement on the property file" />
                <div className="lg-hint">
                  For every trigger with no automatic source, a person asserting that the event happened on this date is the
                  evidence. This is where the council says what that assertion rests on.
                </div>
              </div>
            </>
          )}
        </>
      )}
    </Drawer>
  );
}

/* ===========================================================================
 * THE REVIEW DECISION.
 *
 * ---- The gap this closes ----------------------------------------------------
 * `disposal.due_is_suppressed` returns NULL unconditionally for a class marked
 * `requires_review`, and it is right to: no arithmetic can decide "until
 * administrative or reference use ceases". DISPOSAL.md then says what happens
 * next, "a records officer decides, and recording that decision as a due date
 * is what makes the record disposable", and nothing in the product wrote that
 * date. Sixteen shipped classes carry the flag, and every record sentenced to
 * one sat on a read-only list for ever. The only way out was to hand-override
 * each document onto a different class, which is a different act with different
 * evidence.
 *
 * ---- What makes it safe -----------------------------------------------------
 * It is a RECORDED decision: a date, the person, the moment and the reason, kept
 * together, because it is the only due date in the module that no arithmetic
 * stands behind. It survives a recompute (migration 0244) and it is pinned to
 * the class it was decided against, so anything that later moves the record onto
 * another class cancels it. And where the class DOES carry a period of its own,
 * a decision landing before that period ends is a retention shortened by a
 * person: the server answers with the comparison in its own words and the button
 * then confirms exactly what the message described. That is the same shape the
 * per-document override and the resentence both use.
 * ========================================================================= */
export function ReviewDecisionDialog({ doc, onClose, onDone }: {
  doc: TriggerTarget; onClose: () => void; onDone: (message: string) => void;
}) {
  const [sentence, setSentence] = useState<any | null>(null);
  const [dueOn, setDueOn] = useState('');
  const revForm = useDialogForm();
  const [reason, setReason] = useState('');
  const [warn, setWarn] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  useEffect(() => {
    let live = true;
    api.recordSentenceFor(doc.blobTable, doc.blobColumn, doc.rowId)
      .then((s) => {
        if (!live) return;
        setSentence(s);
        // An existing decision is shown as what it is, and can be corrected.
        if (s?.reviewDecisionApplies) {
          setDueOn(String(s.reviewDecisionDueOn ?? '').slice(0, 10));
          setReason(String(s.reviewDecisionReason ?? ''));
        }
      })
      .catch((e: any) => { if (live) setErr(String(e?.message || e)); });
    return () => { live = false; };
  }, [doc.blobTable, doc.blobColumn, doc.rowId]);

  const decided = !!sentence?.reviewDecisionApplies;
  const past = !!dueOn && dueOn <= new Date().toISOString().slice(0, 10);

  async function save(confirmShorter: boolean) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn)) { setErr('Choose the date from which this record may be destroyed.'); return; }
    if (!reason.trim()) { setErr('A review decision needs a reason. It is what the council answers "why was this destroyed?" with.'); return; }
    if (past && !confirmShorter && await ask({
      title: 'This record becomes destroyable immediately',
      consequence:
        `The date you have decided, ${dmy(dueOn)}, has already passed, so this record joins the due list as soon as you save.\n\n`
        + 'Nothing is destroyed by recording it: a disposal run still has to be proposed, and authorised by a second '
        + 'officer, before anything happens to it.',
      confirmLabel: 'Record the decision',
    }) === null) return;
    setBusy(true); setErr(null);
    try {
      const r = await api.recordReviewDecision(doc.blobTable, doc.blobColumn, doc.rowId,
        { dueOn, reason: reason.trim(), confirmShorter });
      /* THE SERVER'S OWN SENTENCE ON A REFUSAL, unchanged. It is the one that
         names what the class would have given and by how much this is shorter,
         and a second wording of "this is shorter" written here would be a second
         chance to describe it wrongly on the screen where somebody is about to
         make records destroyable sooner. */
      if (r?.applied === false) { setWarn(r.message || 'This decision needs confirmation.'); return; }
      onDone(r?.message || 'The decision is recorded.');
    } catch (e: any) { setErr(String(e?.message || e)); }
    finally { setBusy(false); }
  }

  async function withdraw() {
    if (await ask({
      title: 'Withdraw this review decision?',
      consequence:
        'The record goes back onto the review list with no due date at all, and nothing about it can be proposed for '
        + 'destruction until somebody decides again. Nothing is destroyed by withdrawing it.',
      confirmLabel: 'Withdraw the decision', danger: true,
    }) === null) return;
    setBusy(true); setErr(null);
    try {
      const r = await api.recordReviewDecision(doc.blobTable, doc.blobColumn, doc.rowId, { dueOn: null });
      onDone(r?.message || 'The decision is withdrawn.');
    } catch (e: any) { setErr(String(e?.message || e)); }
    finally { setBusy(false); }
  }

  return (
    <Drawer width={620} title="Record the review decision" onClose={onClose}
      footer={<>
        {decided && <button className="lg-btn--ghost" disabled={busy} onClick={() => { void withdraw(); }}>Withdraw the decision</button>}
        <button className="lg-btn--ghost" disabled={busy} onClick={onClose}>Cancel</button>
        {revForm.whyDisabled}
        <button {...revForm.saveButton(() => { void save(!!warn); }, { busy })} className="lg-btn">
          {warn ? 'Confirm and record it' : busy ? 'Recording…' : 'Record the decision'}
        </button>
      </>}>
      {confirmNode}
      {revForm.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!sentence && !err && <div className="lg-text-muted lg-fs-md">Loading this record’s sentence…</div>}

      {sentence && (
        <>
          <div className="lg-fs-base lg-fw-700 lg-mb-1">
            {doc.title || sentence.title || 'This record'}
          </div>
          <div className="lg-mb-4 lg-record-trigger-date__div-i2">
            <div className="lg-fw-700 lg-text-ink">
              {sentence.authorityNumber} {sentence.classNo}
              {sentence.classDescription ? ` · ${sentence.classDescription}` : ''}
            </div>
            <div className="lg-mt-1">{sentence.phrase}</div>
            <div className="lg-text-muted lg-mt-1">
              This class says a person decides. No date falls due on its own, however old the record is, so it will never
              appear on a disposal run until the decision below is recorded.
            </div>
          </div>

          {decided && (
            <div className="lg-mb-4 lg-record-trigger-date__div-i2" role="status">
              <b>Already decided.</b> Due from {dmy(sentence.reviewDecisionDueOn)}
              {sentence.reviewDecisionBy ? `, by ${sentence.reviewDecisionBy}` : ''}
              {sentence.reviewDecisionAt ? ` on ${dmy(sentence.reviewDecisionAt)}` : ''}.
              {sentence.reviewDecisionReason ? ` ${sentence.reviewDecisionReason}` : ''}
            </div>)}

          <div className="lg-field">
            <label className="lg-label" htmlFor={revForm.id('dueOn')}>
              Destroyable from<RequiredMark />
            </label>
            <DateInput {...revForm.require('dueOn', 'Destroyable from', dueOn)} type="date" className="lg-input" wrapClassName="lg-record-trigger-date__dateinput-wrap-i8"
              value={dueOn} onChange={(e) => { setDueOn(e.target.value); setWarn(null); }}
              aria-describedby={`revdue-h revdue-effect ${revForm.errorId}`} />
            <div id="revdue-h" className="lg-hint">
              The date from which the council accepts this record may be destroyed. It becomes the record’s due date, and
              it is the only due date in this module that no arithmetic stands behind.
            </div>
          </div>

          <div role="status" aria-live="polite" className="lg-mb-4">
            {past && dueOn && (
              <div className="lg-record-trigger-date__div-i9" style={cssVars({ '--lg-record-trigger-date-i9-background': cssPx(WARN_BG) })}>
                {dmy(dueOn)} has already passed, so recording this puts the record onto the due list straight away. Nothing
                is destroyed by it: a run still has to be proposed and authorised by a second officer.
              </div>)}
          </div>

          <div className="lg-field">
            <label className="lg-label" htmlFor={revForm.id('reason')}>Why (kept with the decision)<RequiredMark /></label>
            <input {...revForm.require('reason', 'Why (kept with the decision)', reason)} className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. reference use ceased when the scheme closed in 2018" />
            <div className="lg-hint">
              Kept permanently with the sentence, with your name and today’s date. This is what the council answers an audit
              with when asked why a record its authority gave no period for was destroyed.
            </div>
          </div>

          {warn && (
            <div className="lg-mb-3 lg-record-trigger-date__div-i10" style={cssVars({ '--lg-record-trigger-date-i10-background': cssPx(WARN_BG) })} role="alert">
              {warn}
              <div className="lg-mt-2 lg-fw-700">
                Press “Confirm and record it” to accept the shorter retention, or change the date above.
              </div>
            </div>)}

          <div className="lg-fs-sm lg-text-muted lg-record-trigger-date__review-decision-dialog-text">
            A decision recorded here survives the nightly recompute, and it stops applying by itself if this record is ever
            moved onto a different class: a decision about one class’s words says nothing about another’s.
          </div>
        </>
      )}
    </Drawer>
  );
}
