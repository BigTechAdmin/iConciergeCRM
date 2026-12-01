import { useEffect, useState } from 'react';
import { api } from './api';
import { useFlash } from './ui';
/* THE ONE CONTROL. This panel used to carry its own inline search list — a
 * second picker, with its own ordering and its own idea of what a heading is.
 * It is gone; the override uses the same control as the mapping screen and the
 * type screens, because a records specialist asked for exactly that: "it doesn't
 * matter where you are in the system, the way you map to the
 * disposal/classification must be the same and clear." */
import { ClassificationChooser } from './ClassificationChooser';
/* THE PRODUCT'S OWN DIALOG. Removing a per-document override used to ask through
 * `window.confirm`, inside a drawer — a browser strip over an LGERP screen, on
 * the control that hands a document back to whatever the mapping says today.
 * See Dialog.tsx. */
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
/* RECORDING THE EVENT THE RETENTION RUNS FROM. The same dialog the due list
 * opens, because "which of this class's dates happened, and when" must be asked
 * the same way wherever it is asked: a termination date put into the
 * date-of-birth leg is a due date eighteen years early, and two dialogs is two
 * chances to allow it. See RecordTriggerDate.tsx. */
import { RecordTriggerDateDialog, TriggerTarget } from './RecordTriggerDate';
import { holdsPermission } from './permissions';
/* THE WAY BACK TO THE DECISION. The provenance line below used to NAME
 * Administration → Records Mapping in prose, which is a dead end on the one
 * screen where somebody has just read that their record is not mapped. It is now
 * a control that opens that screen at this record's own register and record
 * type. See RecordsMapping.tsx for why the opener is published rather than
 * threaded through eight components that have nothing to do with records. */
import { canOpenRecordsMapping, openRecordsMapping } from './RecordsMapping';
import './styles/screens/batch6.css';

/* ===========================================================================
 * WHAT THIS RECORD IS FILED AS — the panel that goes ON the record.
 *
 * ---- Why it exists ---------------------------------------------------------
 * The mapping worked and was invisible. A records specialist opened
 * DA-2026/0001 and there was nothing anywhere on the record saying what it is
 * filed as or how long it is kept: the only screen that showed it was
 * Administration → Records Mapping, which is the right place to SET the decision
 * and the wrong place for it to be the only place you can SEE it. Nobody opens
 * Administration to answer "what happens to this file".
 *
 * ---- What it says, in this order -------------------------------------------
 *   1. THE SENTENCE, in English:
 *        "450.28.03 Abandoned vehicles · destroy 7 years after the Completed Date"
 *      A class number is not something anybody can check against a legal
 *      instrument; a sentence is.
 *   2. WHERE THAT CAME FROM — this record type's mapping, the register's
 *      mapping, the classification map, or nothing — and where to go and change
 *      it. "Unmapped" without saying what happens in the meantime is how a
 *      council assumes the worst; "unmapped" without saying where to fix it is a
 *      dead end.
 *   3. THE DOCUMENTS, and what each one actually carries. Not the same question:
 *      a file uploaded before the mapping was set has not been through a
 *      sentencing pass, and one somebody overrode belongs somewhere else ON
 *      PURPOSE. A panel that showed only the rule would be right about the rule
 *      and wrong about the documents.
 *
 * ---- What it does NOT do ---------------------------------------------------
 * It does not compose a retention sentence. Every phrase on it is built by
 * disposal.vocabulary.ts on the server and shipped ready to print, because a
 * class with two triggers ("25 years after Date of Birth, or 7 years after
 * Termination Date — whichever is later") rendered as one of its legs is a
 * screen showing a date eighteen years early. The legs are printed too, whole,
 * for the same reason.
 *
 * It also does not have a search box, a second toolbar or a rule above a header
 * row: it is a section inside a record, not a register of its own.
 *
 * ---- 4. AND WHICH SYSTEM IS ANSWERABLE FOR EACH DOCUMENT --------------------
 * A council with an EDRMS sends its documents there (the drop folder, migration
 * 0238), and the moment a record number comes back LGERP stands back: the
 * sentence above stops applying to that document, the disposal run will not
 * propose it, and what is left here is a cache. That is the single most
 * consequential thing that can happen to a document on this record, and until
 * now it appeared on no screen an officer opens — only on the records officer's
 * own drop-folder screen, which a planning officer neither opens nor can read.
 *
 * So each row says it, and says it honestly: WRITTEN IS NOT CAPTURED. A document
 * in the outbox has left; it has not arrived, and a line that let those two read
 * the same way would be this panel making the claim migration 0238 spends its
 * first rule refusing to make. Nothing is drawn at all for a council that has
 * never switched the adapter on.
 * ========================================================================= */


/** 14/08/2019 from a timestamp or a date, the way the Due column already does
 *  it. A records officer reads dates the way the rest of the product prints
 *  them. */
const dmy = (v: unknown): string => String(v ?? '').slice(0, 10).split('-').reverse().join('/');

/** One row's custody, as a lead a person cannot miss and a sentence saying what
 *  to do about it. `lead` is bold; `brand` marks the one state that is a normal
 *  outcome rather than something to chase. */
type CustodyLine = { lead: string; rest: string; brand: boolean };

/**
 * WHAT THIS DOCUMENT'S CUSTODY LINE SAYS, OR NOTHING AT ALL.
 *
 * Null is the common answer and the important one: a council that does not feed
 * an EDRMS has no capture row and `custodian` of 'lgerp' on every document, and
 * this panel must then look exactly as it did before — no empty cell, no "not
 * applicable", nothing to read past. A status line that is blank on nine
 * councils in ten is a line nobody reads on the tenth.
 *
 * The words are composed here rather than taken from the server because the
 * server's own sentences (EdrmsDropService.describeOpen) are written for the
 * records officer working the queue — "put it back on the queue once the cause
 * is fixed" is an instruction for somebody who has that screen and that
 * permission. The person reading THIS panel usually has neither, and what they
 * need to know is what has happened to their document and who to tell.
 */
function custodyLine(row: any): CustodyLine | null {
  // CUSTODY HAS PASSED. Nothing else on the row matters once this is true: the
  // retention printed beside it is no longer the rule that governs the document.
  if (row.custodian === 'edrms') {
    return {
      lead: `Held in the council’s records system as ${row.edrmsRecordNumber || 'an EDRMS record'}.`,
      rest: 'That system is now the record for this document and owns its disposal — the classification above no longer decides '
        + 'what happens to it, and what iConciergeCRM still holds is a copy. Ask the records team for anything to do with this document.',
      brand: true,
    };
  }
  switch (row.captureStatus) {
    case 'written':
      // RULE 1 OF MIGRATION 0238, ON A RECORD. "Sent" and "captured" must never
      // read the same: writing a document into the drop folder proves it left,
      // not that the records system took it. A line here that implied custody
      // had passed would take the document out of BOTH systems' disposal in the
      // reader's head, which is the failure the whole module is built against.
      return {
        lead: `Sent to the council’s records system on ${dmy(row.captureWrittenAt)}; it has not answered yet.`,
        rest: 'iConciergeCRM still holds this document and the classification above still applies to it. Nothing needs doing unless it stays '
          + 'unanswered, which the records team can see on their own screen.',
        brand: false,
      };
    case 'pending':
      // Rule 3: a marking with no mapping WAITS and says why, rather than going
      // to the EDRMS with whatever access its ingestion defaults to.
      return row.captureStatusDetail
        ? {
            lead: 'Held before being sent to the council’s records system.',
            rest: `${row.captureStatusDetail} The records team can clear this in Administration → Records system drop folder.`,
            brand: false,
          }
        : {
            lead: 'Waiting to be sent to the council’s records system.',
            rest: 'It goes on the next pass. iConciergeCRM holds it until then.',
            brand: false,
          };
    case 'failed':
      return {
        lead: 'This document could not be sent to the council’s records system.',
        rest: `${row.captureLastError || 'No reason was recorded.'} iConciergeCRM still holds it, so nothing has been lost — tell the records team so it can be sent again.`,
        brand: false,
      };
    case 'rejected':
      return {
        lead: 'The council’s records system refused this document.',
        rest: `${row.captureLastError || 'No reason was given.'} iConciergeCRM still holds it. The records team has to deal with the reason before it can be sent again.`,
        brand: false,
      };
    case 'skipped':
      return {
        lead: 'Taken off the queue for the council’s records system by a records officer.',
        rest: `${row.captureStatusDetail || 'No reason was recorded.'} It stays here, classified as above.`,
        brand: false,
      };
    default:
      // No capture row at all — the adapter has never been switched on, or this
      // document predates it. Neither is something to report on a record.
      return null;
  }
}

/* ===========================================================================
 * THE RECORD-LEVEL ANSWER, AS ONE COMPONENT.
 *
 * "It doesn't matter where you are in the system, the way you map to the
 * disposal/classification must be the same and clear."
 *
 * This panel is rendered on two registers. The Documents list (FileDocuments
 * .tsx) is rendered on twelve, and until now it could show what each DOCUMENT
 * was filed under and nothing at all about what the RECORD is classified as: a
 * rates officer on a rate assessment, or an HR officer on a position file, could
 * not see how the record is classified or how long it is kept.
 *
 * Both now draw this. Not two components that agree today, and not two copies of
 * the same paragraph: ONE component, over the four fields both endpoints return
 * under the same four names because one function on the server composes them
 * (disposal/record-headline.ts). A records officer who reads "Will be destroy 7
 * years after Completed Date" on one screen reads exactly that on the other,
 * because there is only one place either sentence can come from.
 * ========================================================================= */


export function RecordClassificationHeadline({ mapping, outcome, route, recordType }: {
  /** What governs the record. Null on a part's file, where there is no
   *  record-level answer and the honest thing is to draw nothing. */
  mapping: any | null;
  outcome?: any | null;
  route?: any[] | null;
  recordType?: { typeKey: string; typeLabel: string } | null;
}) {
  if (!mapping) return null;
  const m = mapping;
  const o = outcome || null;
  const r0 = (route || [])[0] || null;
  /* Offered only where BOTH are true: the app has published a way to open the
   * mapping screen (App does, on sign-in) and this officer may read it. A link
   * that answers 403 reads as a broken product rather than as a boundary, and a
   * link with nothing behind it is worse than the prose it replaced. */
  const mayOpenMapping = !!r0 && canOpenRecordsMapping() && holdsPermission('disposal.view');

  /* THE NAMED FACTS UNDER THE HEADLINE, BUILT ONCE AND DRAWN ONCE.
   *
   * The classification and the disposal class are one sentence in the headline
   * above, which is the right headline (a class number is not something anybody
   * can check against a legal instrument and a sentence is), but they are TWO
   * DECISIONS to a records officer and the sentence runs them together. Where a
   * record files (the thesaurus term, 450.17.02) and how long it is then kept
   * (the schedule class behind it, FA450-17.02) are set separately, can be
   * changed separately, and are asked about separately.
   *
   * "WHEN IT FALLS DUE" IS THE THIRD, and it is the question a records officer
   * asks the instant they have read the first two. "Destroy 2 years after
   * Completed Date" is the rule; "so when is that, for THIS record" is the
   * answer, and until now the screen made her work it out from a table of
   * documents that were all showing a dash. It is composed on the server
   * (disposal/record-headline.ts) so the Documents list prints exactly the same
   * words about exactly the same record.
   *
   * The list is assembled here rather than inside the mapped branch because the
   * due answer can exist where the mapping has no class of its own: an outcome
   * that filed the record somewhere else governs it, and the officer still needs
   * the date. A second <dl> for that case would be a second wording of it.
   *
   * A <dl>, because that is what a list of name/value facts is: a screen reader
   * announces the label with the value instead of reading four numbers in a row.
   * Each pair is wrapped in a <div> and the <dl> keeps its own display, rather
   * than the <dl> itself being the grid: `display: grid` on a definition list
   * drops the list semantics outright in some browsers, which would throw away
   * the only reason for using one. */
  const facts: Array<[string, string | null, string | null]> = [];
  if (m.classId) {
    facts.push(['Classification', m.classificationNumber
      ? `${m.classificationNumber}${m.classificationName ? ` ${m.classificationName}` : ''}`
      /* NOT A GAP TO FILL IN. A council can sentence straight off the retention
         schedule with no classification scheme loaded at all, and an empty value
         here would send a records officer looking for a decision nobody has to
         make. */
      : null, null]);
    facts.push(['Disposal class', `${m.classRef}${m.className ? ` ${m.className}` : ''}`, null]);
  }
  if (m.due) facts.push(['When it falls due', String(m.due.label), String(m.due.detail || '') || null]);

  return (
    <div>
      <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-2 lg-record-sentence__record-classification-headline-text">Records classification &amp; disposal</div>

      {o && (o.classId || o.heldForReview > 0 || (o.questions || []).length > 0) && (
        <div className="lg-mb-3 lg-record-sentence__record-classification-headline-card">
          <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-record-sentence__record-classification-headline-text">
            Sentenced by its outcome
          </div>
          {o.classId && (
            <>
              <div className="lg-fs-base lg-fw-700 lg-text-ink lg-mt-1 lg-record-sentence__record-classification-headline-text-2">
                {o.classRef}{o.className ? ` ${o.className}` : ''}
              </div>
              <div className="lg-fs-md lg-text-ink lg-mt-1">{o.phrase}</div>
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                {o.ruleLabel
                  ? <>Decided by rule {o.ruleSeq} — <b className="lg-text-ink lg-fw-600">{o.ruleLabel}</b></>
                  : 'Decided by a records officer'}
                {o.decidedBy ? ` · answered by ${o.decidedBy}` : ''}
              </div>
              {o.reason && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-record-sentence__record-classification-headline-text-2">{o.reason}</div>}
            </>
          )}
          {/* SAFETY RULE 1, ON THE RECORD. A file whose outcome would have made
              it destroyable immediately is sentenced correctly and held out of
              the due list until a person looks — and the reason has to be HERE,
              not only in the review queue, because this is the screen an officer
              is on when they wonder why nothing is due. */}
          {o.heldForReview > 0 && (
            <div className="lg-fs-md lg-text-ink lg-mt-2 lg-record-sentence__record-classification-headline-text-3" role="status">
              <b>{o.heldForReview} document{o.heldForReview === 1 ? '' : 's'} held for an outcome review.</b>{' '}
              {o.heldNote}
            </div>
          )}
          {(o.questions || []).map((q: any) => (
            <div key={q.id} className="lg-fs-md lg-text-ink lg-mt-2 lg-record-sentence__record-classification-headline-text-3">
              <b>Waiting on a records decision:</b> {q.question}
            </div>
          ))}
        </div>
      )}

      {/* ---- The sentence, and where it came from ---------------------- */}
      <div className="lg-record-sentence__record-classification-headline-card">
        {m.classId ? (
          <>
            <div className="lg-fs-base lg-fw-700 lg-text-ink lg-record-sentence__record-classification-headline-text-2">{m.sentence}</div>
          </>
        ) : (
          /* ---- ONE SENTENCE, NOT TWO NEARLY-IDENTICAL ONES ----------------
             This said "Not mapped yet — documents on this record are counted
             as unsentenced rather than filed under something nobody chose",
             and six lines below it `m.sourceLabel` said "Nothing is mapped
             yet, so these documents are counted as unsentenced rather than
             filed under something nobody chose" (disposal/record-headline.ts).
             The same sentence twice, one bold and one grey, on thirteen
             registers. An officer reading them looks for the difference,
             because two statements in two weights are two statements, and
             there is none.
             The headline keeps the status. The explanation stays in the
             provenance line below, which is also where the way out of it is. */
          <div className="lg-fs-base lg-fw-600 lg-text-ink">
            Not filed under a records class yet.
          </div>
        )}
        {facts.length > 0 && (
          <dl className="lg-fs-md lg-record-sentence__record-classification-headline-list">
            {facts.map(([label, value, hint]) => (
              <div key={label} className="lg-flex lg-gap-3 lg-mt-1">
                <dt className="lg-text-muted lg-record-sentence__dt-i1">{label}</dt>
                <dd className={`lg-m-0 ${(value) ? 'lg-record-sentence__dd-i2--v1a' : 'lg-record-sentence__dd-i2--v1b'}`}>
                  {value ?? 'None (sentenced straight against the retention schedule)'}
                  {/* The sentence under the value, and only where there is one.
                      "When it falls due" is the one fact here a reader cannot
                      act on from the value alone: "When this request is
                      completed" has to be followed by whether anybody has to do
                      anything about that, and the answer is usually no. */}
                  {hint && <div className="lg-text-muted lg-mt-0 lg-record-sentence__record-classification-headline-col">{hint}</div>}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {/* A MULTI-TRIGGER CLASS SHOWS ITS WHOLE RULE, under the facts and above
            the provenance, exactly where it was. One leg of "25 years after Date
            of Birth, or 7 years after Termination Date, whichever is later" is a
            due date eighteen years out. It is also what "Waiting on a date" in
            the table below refers a reader to, because neither endpoint says
            WHICH leg of a two-leg class is the undated one. */}
        {m.classId && (m.legs || []).length > 1 && (
          <ul className="lg-p-0 lg-fs-md lg-text-ink lg-record-sentence__record-classification-headline-list-2">
            {(m.legs || []).map((l: any) => <li key={l.seq}>{l.text}</li>)}
          </ul>
        )}
        <div className="lg-fs-md lg-text-muted lg-mt-2">
          {o?.classId ? 'At lodgement: ' : ''}{m.sourceLabel}
          {/* "Set in" IS THE WRONG VERB WHERE NOTHING IS SET. On an unmapped
              record the same words described a decision that has not been made,
              so the one line that was supposed to be the way out of "not mapped
              yet" read as a description of where it already was. */}
          {r0 && <>
            {' · '}{m.classId ? 'Set in ' : 'Map it in '}
            <b className="lg-text-ink lg-fw-600">{r0.configuredAt}</b>, or{' '}
            {/* THE ROUTE OUT, AS A ROUTE. Naming the screen in prose left an
                officer to find it for themselves, from a record, having just
                been told the record is not mapped. This opens that screen at
                THIS register and THIS record type, so the row they need is the
                row in front of them rather than one of fifty. Where the app has
                published no way to navigate, or the officer may not read that
                screen, the words stay exactly as they were and still say where
                to go. */}
            {mayOpenMapping
              ? <button type="button" className="lg-p-0 lg-pointer lg-text-brand lg-record-sentence__record-classification-headline-btn"
                  aria-label={`Open Administration, Records Mapping, at the ${recordType?.typeLabel || r0.label} mapping that decides how this record is classified and how long it is kept`}
                  onClick={() => openRecordsMapping({ entityCode: r0.entityCode, typeKey: recordType?.typeKey ?? null })}>
                  Administration → Records Mapping
                </button>
              : 'Administration → Records Mapping'}
          </>}
        </div>
        {recordType && (
          <div className="lg-fs-md lg-text-muted lg-mt-1">
            Record type: <b className="lg-text-ink lg-fw-600">{recordType.typeLabel}</b>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * "3 will inherit it once the next records pass runs", in the ONE place those
 * words are written.
 *
 * Both screens print this clause about the same documents, and the two are one
 * tab apart. Mapping a record type does not sentence what is already on the file
 * at the moment it is saved: the catch-up pass does, and until it runs the
 * honest report is that the mapping HAS reached the document and is waiting to
 * be applied. Two wordings of that one state is how an officer comes to believe
 * they are looking at two states.
 */
export function willInheritClause(n: number): string {
  return `${n} will inherit it once the next records pass runs`;
}

/* ===========================================================================
 * THE DUE COLUMN, WHICH USED TO BE A DASH.
 *
 * ------------------------------- THE REPORT --------------------------------
 * A records officer opened a pothole request, read "450.21.08 Routine
 * management of infrastructure, destroy 2 years after Completed Date" at the
 * top, and found two documents underneath it with an em dash in the column
 * headed DUE. She asked:
 *
 *      "why is the date due empty? The system should be able to calculate the
 *       correct date due from the metadata of the record"
 *
 * She was right about the metadata and there were TWO reasons for the dash,
 * neither of which the screen said:
 *
 *   1. The documents were not sentenced yet ("Will inherit"), so there is no
 *      row in disposal.record_sentence for a date to live in.
 *   2. Even once sentenced, the retention runs from the Completed Date and the
 *      request had not been completed. A blank there is the product working: an
 *      unknown trigger date must stay NULL so the record can never fall due.
 *
 * Both are correct behaviour and both read, in a dash, as a broken column. An
 * officer cannot act on a dash: they cannot tell "nothing has happened yet"
 * from "something has gone wrong", and the two need opposite responses.
 *
 * --------------------- WHY THE WORDS ARE COMPOSED HERE ----------------------
 * On the client, and in this file, for the same reason `willInheritClause` is:
 * two screens print this about the same document, one tab apart, and both are
 * fed by services that already return every field the answer turns on. The
 * record-level answer above it needs the DATABASE (the record's own date, and
 * disposal.sentence_due_on to turn it into a due date) and is therefore composed
 * on the server; this one needs nothing the row does not already carry, and a
 * second server field would have had to be added to two services independently,
 * which is how the two screens came to disagree in the first place.
 *
 * NOTHING HERE DOES ARITHMETIC. It never adds a period to a date: it prints the
 * due date the disposal register holds, or says why there is not one yet.
 * ========================================================================= */

/** The fields of a document row the due answer turns on. Both endpoints return
 *  every one of them, under these names, from the same shared column list. */
export interface DocumentDueRow {
  /** The class the document CARRIES, or the one the mapping would give it. */
  classId?: string | null;
  /** True where that class is a promise rather than a sentence. */
  prospective?: boolean | null;
  /** disposal.record_sentence.state, or null where nothing has sentenced it. */
  state?: string | null;
  dueOn?: string | null;
  disposalAction?: string | null;
  requiresReview?: boolean | null;
  authorityLoadState?: string | null;
  custodian?: string | null;
  /** The class's legs, so an undated one can be named rather than counted. */
  legs?: Array<{ seq: number; name: string; text: string }> | null;
}

/** What the Due column says about one document. */
export interface DueAnswer {
  /** The date the disposal register holds, where it holds one. */
  date: string | null;
  /** What the cell says instead of a date. Never blank and never a dash. */
  short: string;
  /** The whole reason as one sentence, for the cell's title. Meaning is carried
   *  by `short` on its own, so nothing depends on a reader hovering. */
  detail: string;
}

export function documentDueAnswer(row: DocumentDueRow): DueAnswer {
  const say = (short: string, detail: string, date: string | null = null): DueAnswer =>
    ({ date, short, detail });
  const legs = row.legs || [];

  /* CUSTODY FIRST. Once the council's records system holds the document, the
     classification on this screen has stopped deciding anything about it and a
     date printed here would be LGERP answering for a disposal it no longer
     runs. The row's custody line says the same thing at length. */
  if (row.custodian === 'edrms') {
    return say('Not decided here',
      'The council’s records system holds this document and decides when it is destroyed. What iConciergeCRM still holds is a copy.');
  }
  if (!row.classId) {
    return say('Nothing yet',
      'Nothing has classified this document, so there is no retention period for a date to fall due on.');
  }
  /* THE FIRST OF THE TWO REASONS SHE WAS LOOKING AT. A promised class has no row
     in the disposal register, so there is nowhere for a due date to be held yet.
     The same words as the count above the table, because they are one state. */
  if (row.prospective) {
    return say('After the next records pass',
      'This document is not sentenced yet, so the disposal register holds no date for it. The next records pass files it under the class '
      + 'above and works the date out then.');
  }

  /* DECIDED STATES BEAT THE CALENDAR, exactly as disposal.sentence_state has it:
     a hold placed for a GIPA application is not lifted because a date passed, so
     the cell must not read as though a date were still governing. */
  const dated = row.dueOn ? ` The date on the sentence is ${dmy(row.dueOn)}.` : '';
  if (row.state === 'on_hold') return say('On hold', `Frozen by a hold, and a hold beats a due date.${dated}`);
  if (row.state === 'approved') return say('Approved for disposal', `On an authorised disposal run, waiting to be executed.${dated}`);
  if (row.state === 'disposed') return say('Disposed', 'Destroyed. What it was, and what authorised it, is in the disposal register.');
  if (row.state === 'transferred') return say('Transferred', 'Custody has passed to another body or to State Archives.');

  /* THE CLASSES WHERE NO DATE MAY EVER FALL DUE, in the order
     disposal.due_is_suppressed applies them. Neither of these is a gap and
     neither may read as one. */
  if (row.state === 'retained_permanently' || row.disposalAction === 'retain_permanently') {
    return say('Never', 'This class is retained permanently. No date falls due and the document is never destroyed.');
  }
  if (row.requiresReview) {
    return say('A records officer decides',
      'This class is only disposed of after a person has looked at the record, so no date falls due by itself. It goes on the review list.');
  }
  if (row.disposalAction === 'retain_in_agency') {
    return say('No date falls due', 'The council keeps these indefinitely, so there is nothing for a date to fall due for.');
  }
  /* A STATE ARCHIVE WITH NO PERIOD IS A COMPLETE CLASS, NOT A BROKEN ONE. The
     authority is saying the record goes to NSW State Archives and the council
     never destroys it, and "no retention period" would send a records manager to
     correct a class that is already right. */
  if (row.disposalAction === 'required_as_state_archive' && !legs.length) {
    return say('Never destroyed by the council',
      'Required as a State archive: the record is transferred to NSW State Archives rather than destroyed, and this class sets no date for that.');
  }
  if (!legs.length) {
    return say('No date to run from',
      'This class carries no retention period, so there is nothing to work a date out of. A records manager corrects it against the published authority.');
  }

  /* THE SECOND REASON, AND THE ONE THAT NEEDED A NAME. "Awaiting trigger" said
     that a date was missing and never which one, so an officer had no way to
     know what they were waiting for or whether anybody had to do anything.
     One leg is named outright. Several legs are not, deliberately: neither
     endpoint returns which leg of a multi-trigger class is the undated one, and
     naming a leg that already has a date would send somebody looking for an
     event that has happened. Thirty-six of the thousand-odd published classes
     have two legs, and the full rule is printed above the table for all of them. */
  if (row.state === 'awaiting_trigger') {
    /* The name goes after a COLON. `disposal.trigger_name` answers with the
       authority's own noun where it gave one ('Completed Date') and with a
       clause where the vocabulary did ('The record becomes inactive'), and
       grafting either into the middle of a sentence gets one of them wrong. */
    return legs.length === 1
      ? say(`Waiting on: ${legs[0].name}`,
          'Sentenced, and it cannot fall due until that date is known. That is normal and often lasts years.')
      : say('Waiting on a date',
          'Sentenced, and at least one of the dates this class runs from is not known yet. The whole rule is above the table.');
  }

  /* A LOADING PROBLEM, NOT A RECORDS ONE. Nothing under a partly loaded
     authority may fall due, and that is a fact about the authority the officer
     cannot fix on this record.

     AND IT IS ASKED BEFORE THE DATE IS PRINTED, which is the whole point of it.
     disposal.recompute writes due_on whatever the authority's load state is and
     then disposal.sentence_state refuses to call the record 'due' under one that
     is not fully loaded, so a date in the past sitting on such a record is
     normal and means nothing. Printed on its own it read as "this was
     destroyable last year", which is the one thing it is not. The state the
     officer can act on is the authority's, so the authority answers first and
     the date it cannot license goes in the detail where it belongs. */
  if (String(row.authorityLoadState || '') !== 'loaded') {
    return say('Nothing can fall due yet',
      'The class list for this authority is not loaded in full, so iConciergeCRM will not let anything sentenced under it fall due. '
      + `A records manager loads it.${dated}`);
  }

  if (row.dueOn) return say(dmy(row.dueOn), `Due ${dmy(row.dueOn)}, worked out by the disposal register.`, row.dueOn);

  return say('Not worked out',
    'This document is sentenced and iConciergeCRM has not produced a due date for it. Ask a records manager to check the class against the published authority.');
}

/** A record's sentence, its provenance and its documents. `canEdit` is the
 *  screen's own "this record may be edited from here"; the per-document override
 *  needs that AND `admin.config`, which is what the endpoint behind it requires.
 *  Reading is not an administrative act. */
export function RecordSentencePanel({ register, recordId, canEdit = false, compact }: {
  register: string; recordId: string; canEdit?: boolean; compact?: boolean;
}) {
  /* `disposal.edit`, AND A SEPARATE QUESTION FROM `canEdit`.
   *
   * Filing a document under a different class is `admin.config`: it decides
   * where a record lives in the scheme, and `canEdit` is what the two screens
   * that draw this panel pass for it. Recording that the file was closed on the
   * 14th of August is not configuration at all: it is the ordinary records work
   * db/seed/0097_disposal_roles.sql says a records officer should be able to do
   * without the keys to the machine. Two different permissions, so two different
   * answers.
   *
   * Asked of the published set rather than taken as a prop because this panel is
   * a leaf reached through several intermediate components from a development
   * application, a service request and a customer's screen. See
   * permissions.ts. An officer holding neither permission sees the panel exactly
   * as they did before: read-only, with no action column at all. */
  const canRecordTrigger = holdsPermission('disposal.edit');
  /* AND THE OTHER HALF OF THAT SENTENCE, ASKED THE SAME WAY.
   *
   * `canEdit` is what the screens above this panel pass, and what they pass is
   * their OWN edit permission: requests.edit from a service request, planning.edit
   * from a development application. The endpoint behind "File elsewhere…"
   * (POST /api/disposal/record-document/…/override and its /inherit twin,
   * record-disposal.controller.ts) requires `admin.config`, which of all the
   * shipped roles only the System Administrator holds. So the button was drawn
   * for a planning officer who could not use it, and the dialog came back 403
   * after they had already chosen a class: a refusal arriving after the work,
   * which is the worst place for one.
   *
   * Both, rather than admin.config alone, because `canEdit` is also the screen
   * saying whether this record may be edited from here at all, and a read-only
   * view of a record should not sprout a write control for an administrator. */
  const canFileElsewhere = canEdit && holdsPermission('admin.config');
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     The drawers below used to each pass their own timer length back with the
     sentence (9 seconds here, 6 there), so the same "that saved" was shown for
     two different lengths of time on one screen. */
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const [editing, setEditing] = useState<any | null>(null);
  /** The document whose trigger date is being recorded. */
  const [dating, setDating] = useState<TriggerTarget | null>(null);

  const load = () => api.recordSentence(register, recordId)
    .then((r) => { setD(r); setErr(null); })
    /* A 403 here is ORDINARY: an officer without the records permissions simply
     * does not see this section. Rendering an error where a panel would be would
     * turn a permission boundary into something that looks broken. */
    .catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { setD(null); load(); }, [register, recordId]);

  if (err) return null;
  if (!d) return <div className="lg-text-muted lg-fs-md">Loading records classification…</div>;

  const t = d.totals || {};
  /* Counted here rather than taken from `totals`: the API's counts are about
     SENTENCING (inherited, overridden, unsentenced), and "nothing has described
     this document" is a different fact that none of them carries. */
  const notDescribed = (d.documents || []).filter((row: any) => !row.described).length;
  /* `willInherit` is a SUBSET of `unsentenced` on the server: both are true of
     the same document, so the two are subtracted here rather than printed side
     by side. One document must never be reported as two. */
  const willInherit = Number(t.willInherit ?? 0);
  const stillUnsentenced = Math.max(Number(t.unsentenced ?? 0) - willInherit, 0);

  return (
    <div>
      {flashRegion}

      {/* THE RECORD-LEVEL ANSWER, from the one component that draws it. This
          panel and the Documents list on eleven other registers print the same
          words because they print the same component over the same four fields,
          which the server composes once. */}
      <RecordClassificationHeadline mapping={d.mapping} outcome={d.outcome} route={d.route} recordType={d.recordType} />

      {/* ---- What the documents are actually doing --------------------- */}
      <div className="lg-fs-md lg-text-muted lg-record-sentence__panel-block">
        {t.documents === 0
          ? 'No documents on this record yet. Anything attached inherits the classification above.'
          : <>
              {t.documents} document{t.documents === 1 ? '' : 's'} on this record ·{' '}
              {t.inheriting} inherit{t.inheriting === 1 ? 's' : ''} this classification
              {/* THE CLAUSE THAT ANSWERS "I MAPPED IT AND NOTHING HAPPENED".
                  Mapping a record type does not sentence documents already on
                  the file at the moment it is saved; the catch-up pass does, on
                  the maintenance tick. Without this, the line over a request
                  whose type had just been mapped read "0 inherit this
                  classification · 1 not sentenced yet", which is the same words
                  a council sees when nothing is mapped at all. */}
              {willInherit > 0 && <> · {willInheritClause(willInherit)}</>}
              {t.overridden > 0 && <> · <b className="lg-text-ink lg-fw-700">{t.overridden} filed elsewhere by hand</b></>}
              {stillUnsentenced > 0 && <> · {stillUnsentenced} not sentenced yet</>}
              {/* Said here as well as on the row, because it changes what the
                  sentence above this line MEANS: a retention printed over four
                  documents, two of which the EDRMS now holds, is a rule LGERP
                  will apply to two of them. Absent entirely where no document on
                  the record has passed. */}
              {t.inEdrms > 0 && <> · <b className="lg-text-brand lg-fw-700">
                {t.inEdrms} now held in the council’s records system</b></>}
            </>}
      </div>

      {t.documents > 0 && (
        /* The table scrolls inside itself rather than widening the record it
         * sits in — a file name is as long as somebody's file name. */
        <div className="lg-record-sentence__panel-scroll">
          <table className="lg-table lg-fs-md" >
            <thead>
              <tr>
                <th className="lg-th lg-record-sentence__panel-head-cell">Document</th>
                <th className="lg-th lg-record-sentence__panel-head-cell">Filed under</th>
                <th className="lg-th lg-record-sentence__panel-head-cell">How</th>
                <th className="lg-th lg-record-sentence__panel-head-cell">Due</th>
                {(canFileElsewhere || canRecordTrigger) && <th className="lg-th lg-record-sentence__panel-head-cell" />}
              </tr>
            </thead>
            <tbody>
              {(d.documents || []).map((row: any) => {
                /* Drawn under the file NAME rather than in a column of its own:
                   a column would be a wide empty stripe down every panel in
                   every council that does not feed an EDRMS, and this sentence
                   is too long to sit in a cell in the ones that do. */
                const cust = custodyLine(row);
                const due = documentDueAnswer(row);
                return (
                <tr key={`${row.blobTable}|${row.blobColumn}|${row.rowId}`}>
                  <td className="lg-td lg-record-sentence__panel-head-cell">
                    {row.fileName || row.title || '—'}
                    {cust && (
                      /* role="note" and not "alert": none of these states is an
                         error, and the one that matters most — the EDRMS holds
                         it — is the normal, correct outcome of the adapter
                         working. The lead carries the meaning in words, so the
                         brand colour on it is emphasis and never the message. */
                      <div className="lg-fs-sm lg-mt-1 lg-record-sentence__panel-col" role="note">
                        <b className={`lg-fw-700 ${(cust.brand) ? 'lg-record-sentence__b-i3--v1a' : 'lg-record-sentence__b-i3--v1b'}`}>{cust.lead}</b>{' '}
                        <span className="lg-text-muted">{cust.rest}</span>
                      </div>
                    )}
                  </td>
                  <td className="lg-td lg-record-sentence__panel-head-cell">
                    {row.classId
                      ? <><span className="lg-fw-600">{row.classRef}</span>
                          <div className="lg-fs-sm lg-text-muted">
                            {/* "Will be" and "is" are not the same evidence, and
                                the words are the Documents list's words on
                                purpose: the two sections sit one above the other
                                on a service request, over the same document, and
                                two wordings for one state is how an officer comes
                                to believe they are looking at two states. */}
                            {row.prospective
                              ? `Will be ${String(row.phrase || '').replace(/^(\w)/, (ch: string) => ch.toLowerCase())}`
                              : row.phrase}
                          </div></>
                      : <span className="lg-text-muted lg-italic">
                          {row.described ? 'Not sentenced yet' : 'Not described yet'}
                        </span>}
                  </td>
                  <td className="lg-td lg-record-sentence__panel-head-cell">
                    {row.overridden
                      ? <span className="lg-fw-700 lg-text-brand" title={`Set by ${row.sentencedBy || 'a records officer'}`}>
                          Set by hand
                        </span>
                      /* "Inherited" is past tense and it was being printed over
                         documents nothing had sentenced. The two are separated
                         because only one of them means the disposal register
                         holds anything for this document today. */
                      : row.prospective ? 'Will inherit'
                      : row.classId ? 'Inherited' : '—'}
                  </td>
                  {/* THE COLUMN THAT USED TO BE A DASH. The words are
                      documentDueAnswer's and the Documents list prints the same
                      ones over the same document, one tab away. The title is a
                      convenience and never the message: the phrase in the cell
                      says which state this is on its own. */}
                  <td className="lg-td lg-record-sentence__panel-head-cell">
                    {due.date
                      ? <span title={due.detail}>{dmy(due.date)}</span>
                      : <span className="lg-text-muted" title={due.detail}>{due.short}</span>}
                  </td>
                  {(canFileElsewhere || canRecordTrigger) && (
                    <td className="lg-td lg-text-right lg-nowrap lg-record-sentence__panel-head-cell">
                      {/* THE ACTION THIS PANEL HAD NO WAY OF OFFERING.
                          A document sentenced under a class that runs from a
                          date nothing in the product can supply (a Disposal
                          Date, a Date Closed, an Expiry Date) showed "Awaiting
                          trigger" in the Due column for ever, with no control
                          anywhere in LGERP to say when the event happened.
                          Offered only where there is a sentence for a date to
                          belong to, and never where the EDRMS has taken custody:
                          that system owns the disposal and this one is a cache.

                          `!row.prospective` for the first of those reasons. A
                          document showing the class its mapping WILL give it has
                          no row in disposal.record_sentence, and the trigger date
                          is written into that row's `trigger_dates` array
                          (SentencingService.setTriggerDate), so the button would
                          open, take a date, and change nothing anybody could
                          find. It comes back the moment the pass sentences the
                          document. */}
                      {canRecordTrigger && row.classId && !row.prospective && row.custodian !== 'edrms' && (
                        <button className={`lg-btn--sm lg-fs-sm ${(canFileElsewhere) ? 'lg-record-sentence__button-i4--v1a' : 'lg-record-sentence__button-i4--v1b'}`}
                          onClick={() => setDating({
                            blobTable: row.blobTable, blobColumn: row.blobColumn, rowId: row.rowId,
                            title: row.fileName || row.title,
                          })}>
                          Record the date…
                        </button>)}
                      {canFileElsewhere && (
                        <button className="lg-btn--sm lg-fs-sm" onClick={() => setEditing(row)}>
                          {row.overridden ? 'Change…' : 'File elsewhere…'}
                        </button>)}
                    </td>
                  )}
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!compact && t.documents > 0 && t.overridden > 0 && (
        <div className="lg-fs-sm lg-text-muted lg-mt-2">
          A document set by hand keeps its class when this record type’s mapping changes. Removing the override puts it back.
        </div>
      )}

      {/* THE WAY OUT OF "NOT DESCRIBED YET", which this panel printed and then
          left an officer standing in. The words name a state (nothing has written
          that document's records description), and until the Documents tab could
          correct one there was nowhere at all to go from here, so the
          only honest thing the panel could do was say it. Now there is
          somewhere, and a records officer reading the phrase on the screen that
          uses it should be told where. No control of its own: the description is
          corrected in one place, and a second button here would be a second
          place to maintain and a second one to get wrong. */}
      {!compact && notDescribed > 0 && (
        <div className="lg-fs-sm lg-text-muted lg-mt-2">
          <b className="lg-text-ink lg-fw-600">
            {notDescribed} document{notDescribed === 1 ? ' has' : 's have'} no records description at all
          </b>{' '}
          (no title, no document type, no date, no security marking), so the classification map has nothing about them
          to key on. A records manager reconstructs the missing ones in one pass on Administration → Records &amp;
          Classification; once a document has a description, it is corrected on this record’s Documents tab.
        </div>
      )}

      {editing && (
        <OverrideDialog doc={editing} register={register} onClose={() => setEditing(null)}
          onDone={(m2: string) => { setEditing(null); setFlash(m2); load(); }} />
      )}

      {dating && (
        <RecordTriggerDateDialog doc={dating} onClose={() => setDating(null)}
          onDone={(m2: string) => { setDating(null); setFlash(m2); load(); }} />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * FILING ONE DOCUMENT SOMEWHERE ELSE.
 *
 * A single document on a request genuinely can belong to a different class —
 * one piece of legal advice on an otherwise ordinary request. It is saved as a
 * MANUAL sentence, with who and when, because "the map did it" and "a records
 * officer decided" are not the same evidence at audit.
 *
 * The shortening guard is the server's and is shown, not paraphrased: the API
 * answers `applied: false` with the comparison's own words, and the button then
 * confirms exactly what the message described. A second wording of "this is
 * shorter" written here would be a second chance to describe it wrongly on the
 * screen where somebody is about to make records destroyable sooner.
 * ------------------------------------------------------------------------- */
export function OverrideDialog({ doc, register, onClose, onDone }: {
  doc: any; register: string; onClose: () => void; onDone: (m: string) => void;
}) {
  const [pick, setPick] = useState<any | null>(null);
  /* A REQUIRED FIELD WITH NOWHERE TO PUT A CURSOR, and that is the whole reason
     this is worth a note. The classification is chosen from ClassificationChooser
     — a browse tree with a search tab — so there is no single control to focus:
     in browse mode the search box is not even on screen. require() is still the
     right answer for the other three quarters of the rule, and it degrades
     exactly as it should: the press is REFUSED rather than silently ignored, the
     field is NAMED in the red sentence and in the "Still needed" line beside the
     button, and the marker beside the label says it is required. Only the cursor
     move is absent, because `document.getElementById` finds nothing and
     `el?.focus()` is a no-op. That is strictly more than a dead button told
     anybody, and it is honest about what this control is. */
  const form = useDialogForm();
  const [note, setNote] = useState('');
  const [warn, setWarn] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  async function save(confirmShorter: boolean) {
    if (!pick) { setErr('Choose the classification this document belongs under.'); return; }
    setBusy(true); setErr(null);
    try {
      const r: any = await api.overrideDocumentClass(doc.blobTable, doc.blobColumn, doc.rowId,
        { classificationId: pick.id, note: note.trim() || null, confirmShorter });
      if (r?.applied === false) { setWarn(r.message || 'This change needs confirmation.'); return; }
      onDone(r?.message || 'The document was filed under the class you chose.');
    } catch (e: any) { setErr(String(e?.message || e)); }
    finally { setBusy(false); }
  }

  async function inherit() {
    /* THE CONSEQUENCE, BEFORE THE CLICK. "Remove the override" says what the
       button undoes, not what happens: the document goes back to whatever the
       record type's mapping says today, which may be a SHORTER retention than
       the one a records officer deliberately gave it — and the reason they gave
       it is on the sentence and goes with it. */
    if (await ask({
      title: 'Remove the override?',
      consequence:
        'This document goes back to the class its record type is mapped to. That may be a shorter retention than the one '
        + 'it has now, and the note explaining why it was filed here is removed with it.\n\n'
        + 'Nothing is destroyed by this, and you can file it elsewhere again afterwards.',
      confirmLabel: 'Remove the override', danger: true,
    }) === null) return;
    setBusy(true); setErr(null);
    try {
      const r: any = await api.inheritDocumentClass(doc.blobTable, doc.blobColumn, doc.rowId);
      onDone(r?.message || 'The override is removed.');
    } catch (e: any) { setErr(String(e?.message || e)); }
    finally { setBusy(false); }
  }

  /* DECLARED HERE rather than in the JSX, because ClassificationChooser takes no
     spread of props and the ones require() returns have nowhere to go. The hook
     clears its list in its own body, which runs above this line, so a call here
     is in the same render and in reading order — see the long note above
     `require()` in Dialog.tsx. */
  form.require('classification', 'Records classification', pick);

  return (
    <div className="lg-overlay" onClick={onClose}>
      {/* The product's own confirmation dialog, drawn over this drawer. See
          Dialog.tsx — it makes everything it covers, this drawer included,
          inert while it is open. */}
      {confirmNode}
      <div className="lg-drawer lg-record-sentence__override-dialog-col" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <span>File this document elsewhere</span>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {form.banner}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-fs-base lg-mb-1"><b>{doc.fileName || doc.title}</b></div>
          <div className="lg-fs-md lg-text-muted lg-mb-4">
            {/* "Currently" over a class the document has only been PROMISED would
                describe a sentence that does not exist yet, on the one screen
                where somebody is about to replace it by hand. */}
            {doc.classId
              ? (doc.prospective
                  ? <>Not sentenced yet. Left alone it will be filed under {doc.classRef}, {doc.phrase}</>
                  : <>Currently {doc.classRef} — {doc.phrase}</>)
              : 'Not sentenced yet.'}
          </div>

          <div className="lg-field">
            <label className="lg-label">Records classification<RequiredMark /></label>
            {/* THE SAME CONTROL AS EVERYWHERE ELSE — browse first, search
                second, and the register it belongs to so the authorities are
                ranked for THIS kind of record rather than by how many entries
                each instrument happens to have. */}
            <ClassificationChooser value={pick} register={register}
              onPick={(c) => { setPick(c); setWarn(null); }} />
            <div className="lg-hint">
              The scheme your council loaded. A heading cannot be chosen — it carries no retention period and
              authorises nothing.
            </div>
          </div>

          <div className="lg-field">
            <label className="lg-label" htmlFor="ovnote">Why (kept with the sentence)</label>
            <input id="ovnote" className="lg-input" value={note} onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. legal advice, not an ordinary request document" />
          </div>

          {warn && (
            <div className="lg-fs-md lg-mb-3 lg-record-sentence__override-dialog-card" role="alert">
              {warn}
            </div>
          )}
        </div>
        <div className="lg-drawer-foot">
          {doc.overridden && <button className="lg-btn--ghost" disabled={busy} onClick={inherit}>Remove the override</button>}
          <button className="lg-btn--ghost" disabled={busy} onClick={onClose}>Cancel</button>
          {form.whyDisabled}
          <button {...form.saveButton(() => save(!!warn), { busy })} className="lg-btn">
            {warn ? 'Confirm and file it there' : 'File it here'}
          </button>
        </div>
      </div>
    </div>
  );
}
