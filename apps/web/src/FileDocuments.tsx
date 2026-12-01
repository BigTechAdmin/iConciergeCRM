import { useEffect, useMemo, useRef, useState } from 'react';
import { DIcon } from './DashKit';
import {
  api, recordsMetadata,
  type RecordMetadata, type RecordMetadataPatch, type RecordSecurityMarking,
} from './api';
import { RegisterHead, RegisterScroll, type HeadCol } from './GridChrome';
import { Attachments } from './Attachments';
/* THE PRODUCT'S OWN DIALOG. Correcting a record's description is an action
 * screen like any other, so it gets the wrapper every action screen uses:
 * role="dialog", the title as the accessible name, focus into the dialog,
 * a focus trap, Escape to close, everything underneath made inert, and focus
 * put back on the row's button when it closes. See Dialog.tsx and Drawer.tsx. */
import { Drawer } from './Drawer';
/* `admin.config`, asked of the published set rather than threaded through eight
 * signatures, which is the same reason RecordSentence asks for `disposal.edit`
 * there.
 * This component is a leaf reached from a development application, a service
 * request, a property, a rate assessment and a customer. See permissions.ts. */
import { holdsPermission } from './permissions';
/* THE RECORD-LEVEL ANSWER, AND THE TWO CONTROLS THAT GO WITH IT.
 *
 * Not a copy of them. A records specialist's standing rule is that "it doesn't
 * matter where you are in the system, the way you map to the
 * disposal/classification must be the same and clear", and this list is drawn on
 * twelve registers where the Records classification & disposal panel is drawn on
 * two. So this screen renders that panel's OWN headline component and opens that
 * panel's OWN override dialog, over the same fields, from the same server-side
 * composer. Two components that agreed on the day they were written would not
 * have satisfied the rule for long. See RecordSentence.tsx. */
import { OverrideDialog, RecordClassificationHeadline, documentDueAnswer, willInheritClause } from './RecordSentence';
/* RECORDING THE EVENT THE RETENTION RUNS FROM, through the one dialog that asks
 * it. A class may run from two or three dates and putting a termination date in
 * the date-of-birth leg is a due date eighteen years early, so there is one
 * place that question is asked. See RecordTriggerDate.tsx. */
import { RecordTriggerDateDialog, TriggerTarget } from './RecordTriggerDate';
import { BRAND_WASH, BRAND_EDGE, useFlash, cssVars, cssPx } from './ui';
/* The product's ONE disclosure, the same one the tab pass used to put a screen's
   explanatory paragraph away without deleting it. A second kind of "show more"
   grown here would be the thing that component exists to stop. */
import { Explainer, Lead } from './ScreenTabs';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';
/* ===========================================================================
 * THE FILE — every document on this record, including everything raised on it.
 *
 * ---- What a council loses without an EDRMS ---------------------------------
 * A container. A development application is not a row with four documents
 * stapled to it: it is a FILE, and the lodged plans, the owner's consent, six
 * referral responses, the neighbour submissions, the notification letters, the
 * inspection reports and the determination are records ON that file. A records
 * specialist asked the question in exactly those terms — "how do they access
 * those documents if they don't have an existing EDRMS where there is
 * integration?" This screen is the answer: open, download, and search within the
 * file, on the record itself.
 *
 * ---- The mistake this screen must not make ---------------------------------
 * Listing only what is attached to the application ROW. The referral response
 * lives on the referral, the submission on the submission, the inspection report
 * on the inspection. A tab showing four documents on a file of eleven is worse
 * than no tab at all, because nothing looks wrong: an officer would open it,
 * count, and answer a subpoena with what they saw. So the list comes from
 * `records.file_members` (migration 0227) and every row says WHAT RAISED IT.
 *
 * ---- The chrome ------------------------------------------------------------
 * One header row, and it IS the search — the same band as every register in the
 * product (GridChrome's RegisterHead), with the filters wired to the server so
 * what they narrow is the file and not the page. Nothing is drawn above it: no
 * second search box, no rule, no toolbar band. The upload control sits above the
 * band as ordinary content and draws no boundary of its own.
 *
 * ---- Correcting what a document SAYS it is ---------------------------------
 * Every row here is drawn out of platform.record_metadata, and much of that
 * table is a GUESS: the backfill reconstructs a title and a date from a file
 * name and a timestamp, marks the row `derived`, and says so precisely because a
 * records officer reviewing four hundred thousand documents has to be able to
 * tell a guess from somebody's deliberate entry. Until now nothing in LGERP
 * could correct one. `PATCH /api/records/metadata/...` existed and had no caller
 * anywhere, so the `edited` state the whole capture design protects (the state
 * no backfill and no re-derivation ever touches again) was unreachable.
 *
 * That is not a cosmetic gap. A mis-derived title or document type is indexed
 * (the filter box above searches both), so the document is hard to find on its
 * own file. A wrongly-derived security marking holds the document out of the
 * council's EDRMS drop folder indefinitely, because a marking with no access
 * mapping is deliberately never sent. And the document date is what several
 * disposal classes count their retention from.
 *
 * ---- What it does NOT do ---------------------------------------------------
 * It does not compose a retention sentence and it does not have an uploader of
 * its own. The sentence is built by disposal.vocabulary.ts on the server and
 * shipped ready to print (a two-leg class rendered as one leg is a destruction
 * date years early); the upload is Attachments.tsx, told which part of the file
 * to attach to. One uploader means one place that seals the bytes, checksums the
 * plaintext, refuses active content and describes the result as a record.
 *
 * ---- The record-level answer, and the two controls that go with it ---------
 * "It doesn't matter where you are in the system, the way you map to the
 * disposal/classification must be the same and clear."
 *
 * This list is drawn on TWELVE registers. The Records classification & disposal
 * panel is drawn on two, so on the other ten a document's own "Filed under" was
 * visible and the record-level answer was nowhere: a rates officer on a rate
 * assessment, or an HR officer on a position file, could not see how the record
 * is classified, how long it is kept, where that came from, or which documents
 * somebody had filed elsewhere by hand. This screen now draws that panel's own
 * headline component, opens that panel's own override dialog, and asks for a
 * trigger date through the one dialog that asks for one. Not copies of them: the
 * same components, over the same fields, composed once on the server
 * (disposal/record-headline.ts). Two implementations that agreed on the day they
 * were written would not have satisfied the rule for long.
 *
 * ---- And what the drawer below still will not offer -------------------------
 * A box for the disposal class. That class comes from the document's SENTENCE,
 * for the reason drop-writer.service.ts states in its own words:
 * `record_metadata.disposal_class` is only the text a description carries and
 * the fallback for a document nothing has sentenced. A text box there would let
 * an officer type a class reference, be told it saved, and change neither the
 * retention, the due date nor the disposal run. "File elsewhere…" on the row is
 * the control that actually sentences it.
 * ========================================================================= */


/** Exported so the knowledge base's customer-facing document list reads sizes
 *  the same way this one does, rather than becoming a third private copy of the
 *  same four lines (Attachments.tsx has the other). */
export const fmtSize = (n: any) => {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  return v < 1024 ? `${v} B` : v < 1048576 ? `${(v / 1024).toFixed(0)} KB` : `${(v / 1048576).toFixed(1)} MB`;
};
const fmtDate = (v: any) => {
  const s = String(v ?? '');
  if (!s) return '';
  const d = s.slice(0, 10).split('-');
  return d.length === 3 ? `${d[2]}/${d[1]}/${d[0]}` : s;
};

/* The amber the neighbouring records screens already warn in, as literals rather
 * than brand tokens for the reason DisposalAuthorities gives: a council
 * rebranding to an amber palette must not turn every warning into decoration.
 * Every panel painted with them also says what it means in words, so nothing
 * here is carried by the colour alone. */
const WARN_BG = 'var(--lg-grey-50-2)', WARN_EDGE = 'var(--lg-orange-150)', WARN_INK = 'var(--lg-orange-700-9)';

/**
 * The file view.
 *
 * `register` is the record's register ('planning_application') or a part's
 * entity code; the server folds the spellings, so a caller passing 'da' and one
 * passing 'planning_application' get the same file.
 *
 * ---- Who gets the upload control, and who decides --------------------------
 * THE SERVER DECIDES. `file.canFile` on the response is the owning module's own
 * `.edit`, answered out of the same map `POST /api/attachments` enforces, so the
 * control is drawn exactly where the upload will succeed. An upload control that
 * answers 403 reads as a broken product rather than as a permission boundary;
 * one withheld from somebody who holds the permission is a screen that can show
 * documents and not receive them — which is what a rate assessment did, because
 * this component was called with `canEdit={false}` written into the screen.
 *
 * `canEdit` remains, and can only TIGHTEN: a screen that is deliberately
 * read-only for reasons of its own passes false and gets no uploader whatever
 * the permission says. It cannot loosen — a screen cannot grant what the server
 * would refuse — which is the only direction that is safe to leave to a caller.
 */
export function FileDocuments({ register, recordId, canEdit, title = 'Documents on this file' }: {
  register: string; recordId: string; canEdit?: boolean;
  /** `null` where the caller already drew a heading for this block. The permit
   *  screen wrapped it in a Section called "Documents" and then passed
   *  "Documents on this permit" as well, so the block carried two headings for
   *  one thing, one of them inside the other. */
  title?: string | null;
}) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [part, setPart] = useState('');
  const [classId, setClassId] = useState('');
  /** What the last save said, announced rather than only printed. */
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     The drawers below used to each pass their own timer length back with the
     sentence (9 seconds here, 6 there), so the same "that saved" was shown for
     two different lengths of time on one screen. */
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  /** The document whose records description is being corrected. */
  const [describing, setDescribing] = useState<DescribeTarget | null>(null);
  /** The document being filed under a different class by hand. */
  const [filing, setFiling] = useState<any | null>(null);
  /** The document whose trigger date is being recorded. */
  const [dating, setDating] = useState<TriggerTarget | null>(null);
  const live = useRef(0);

  /* The filters run in the DATABASE, which is why they are debounced and why the
   * whole response is replaced rather than the rows being filtered here: the
   * facet counts beside them are counts over the WHOLE file, and a facet
   * computed from a filtered list is a filter nobody can get back out of.
   *
   * `live` is a sequence number, not a boolean: typing in the filter box starts
   * several requests and they can come back out of order, and a slower earlier
   * one landing last would leave the screen showing the results of a search the
   * officer has already changed. */
  const load = () => {
    const seq = ++live.current;
    return api.recordFile(register, recordId, { q: q.trim() || null, part: part || null, classId: classId || null })
      .then((r) => { if (seq === live.current) { setD(r); setErr(null); } })
      /* A 403 is ORDINARY here: an officer without the module's view permission
       * simply does not see this section. Drawing an error where a panel would
       * be turns a permission boundary into something that looks broken. */
      .catch((e: any) => { if (seq === live.current) setErr(String(e?.message || e)); });
  };
  useEffect(() => {
    const t = setTimeout(load, q ? 250 : 0);
    return () => clearTimeout(t);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [register, recordId, q, part, classId]);

  const targets = useMemo(() => (d?.attachTo || []).map((t: any) => ({
    entityCode: t.entityCode, recordId: t.recordId, label: t.label,
  })), [d]);

  if (err) return null;
  if (!d) return <div className="lg-text-muted lg-fs-md">Loading the file…</div>;

  const t = d.totals || {};
  const rows = d.documents || [];
  const filtered = !!(q.trim() || part || classId);
  /* The server's answer, which a screen may tighten and cannot loosen. See the
   * component's doc-block: `canEdit === false` is a screen saying "read-only
   * here whatever the permission is"; anything else defers to the permission. */
  const mayFile = canEdit !== false && d.file?.canFile === true;
  /* WHAT THE ROUTE ACTUALLY REQUIRES, which is not what the uploader requires.
   *
   * `GET` and `PATCH /api/records/metadata/...` are both `admin.config`
   * (records.controller.ts), and that is deliberate on the server's part: a
   * record's description decides how long the council keeps a document and who
   * may see it, which is the same weight as the field designer and the numbering
   * formats. So it is asked separately from `d.file.canFile`, which answers the
   * owning module's own `.edit` and is the uploader's question. A planning
   * officer who may file a document on a DA may not redescribe it as a record,
   * and drawing them a button that comes back 403 reads as a broken product.
   *
   * `canEdit === false` still tightens, exactly as it does for the uploader: a
   * screen that is deliberately read-only stays read-only whatever the
   * permission says. */
  const mayDescribe = canEdit !== false && holdsPermission('admin.config');
  /* FILING ONE DOCUMENT SOMEWHERE ELSE, which is the same permission and a
   * different act. `POST /api/disposal/record-document/.../override` is
   * `admin.config` because it decides how long the council keeps a document, so
   * the test is the same expression as the description one above; they are named
   * apart because they are two decisions the server could sensibly move apart,
   * and one constant doing both jobs is how the day it moved would be missed.
   *
   * It was on the Records classification & disposal panel and nowhere else,
   * which meant that on the ten registers with no such panel this screen's own
   * drawer pointed an officer at a control that was not on their screen. */
  const mayFileElsewhere = canEdit !== false && holdsPermission('admin.config');
  /* Recording the event a retention runs from is `disposal.edit`, deliberately
   * NOT `admin.config`: db/seed/0097_disposal_roles.sql says in terms that a
   * records officer should not need the keys to the machine to write down that a
   * file was closed on the 14th of August. Same rule as the panel applies. */
  const mayRecordTrigger = canEdit !== false && holdsPermission('disposal.edit');
  const hasActions = mayDescribe || mayFileElsewhere || mayRecordTrigger;

  const cols: HeadCol[] = [
    {
      key: 'doc', label: 'Document',
      filter: (
        <input value={q} onChange={(e) => setQ(e.target.value)} className="lg-filter-input"
          aria-label="Filter the file by document name, title or what raised it"
          placeholder="Name, title or what raised it" />
      ),
    },
    {
      key: 'part', label: 'Raised on',
      filter: (
        <select value={part} onChange={(e) => setPart(e.target.value)} className="lg-filter-input"
          aria-label="Narrow the file to one kind of thing that raised a document">
          <option value="">Everything on the file</option>
          {(d.facets?.parts || []).map((p: any) => <option key={p.key} value={p.key}>{p.label} ({p.count})</option>)}
        </select>
      ),
    },
    { key: 'added', label: 'Added', width: 110 },
    { key: 'by', label: 'Added by', width: 150 },
    { key: 'size', label: 'Size', align: 'right' as const, width: 80 },
    {
      key: 'class', label: 'Filed under',
      filter: (
        <select value={classId} onChange={(e) => setClassId(e.target.value)} className="lg-filter-input"
          aria-label="Narrow the file to one records classification">
          <option value="">Every classification</option>
          {(d.facets?.classes || []).map((c: any) => <option key={c.key} value={c.key}>{c.label} ({c.count})</option>)}
        </select>
      ),
    },
  ];
  /* A control column: no visible label, an announced one. A bare empty <th>
     leaves a screen-reader user hearing nothing at all for the column their
     cursor is in. */
  if (hasActions) cols.push({ key: 'act', srLabel: 'What you can do with this document', width: 300, align: 'right' });

  /* ========================================================================
   * THE ORDER OF THIS BLOCK, WHICH IS THE WHOLE OF WHAT WAS WRONG WITH IT.
   *
   * It is drawn on thirteen registers, and the person who meets it most often
   * is not a records officer. It is a health officer with a food-business
   * registration open who wants to attach an inspection report. What they met,
   * in this order, was:
   *
   *   1. a heading, "Records classification & disposal";
   *   2. "Not mapped yet — documents on this record are counted as unsentenced
   *      rather than filed under something nobody chose";
   *   3. the same sentence again in grey underneath;
   *   4. where to go and map it, which is not their screen and not their job;
   *   5. "Record type: Food business registration";
   *   6. a second heading;
   *   7. "Nothing has been filed on this record yet", plus a sentence about
   *      what inherits what;
   *   8. the upload control, at last;
   *   9. a six-column table whose header is a row of filter boxes;
   *  10. "No documents on this file yet" — the third time of saying it.
   *
   * Three empty states and two statements of the same warning, before the
   * button they came for. Reported as "quite confusing for an end user", which
   * is generous.
   *
   * WHAT CHANGED, AND WHAT DELIBERATELY DID NOT.
   *
   * The order now follows what the person is doing: what is here, how to add
   * one, the list, and the records answer last. The records answer is NOT
   * removed — a records specialist's standing rule is that the way a record
   * maps to its disposal must be the same and clear everywhere, and this is
   * twelve of the places it is drawn. It is put UNDER the documents and its
   * detail behind a disclosure that names what is inside it, so the one line
   * that matters is readable and the classification numbers, the provenance
   * and the route to the mapping screen are one click away.
   *
   * On a file with NO documents the records panel goes inside the disclosure
   * entirely. There is nothing filed for the classification to govern yet, so
   * leading with a warning about how nothing would be classified is a warning
   * about nothing.
   *
   * And the table is not drawn at all when the file is empty. An empty
   * six-column grid under a sentence that already says the file is empty is a
   * second answer to a question that has been answered.
   * ===================================================================== */
  const empty = t.documents === 0;
  const records = d.mapping
    ? <RecordClassificationHeadline mapping={d.mapping} outcome={d.outcome} route={d.route} recordType={d.recordType} />
    : null;

  return (
    <div>
      {title && <div className="lg-file-documents__head-style">{title}</div>}

      {/* THE SAVE RESULT, ANNOUNCED. The region is always in the document rather
          than appearing with its first message: a live region inserted at the
          same moment as its text is one several screen readers never announce. */}
      <div role="status" aria-live="polite">
        {flashRegion}
      </div>

      {/* ---- What is on the file, in one sentence -------------------------
          Both halves are said, because "6 documents" on a DA whose referral
          responses are not counted is the number somebody quotes in a discovery
          response. */}
      <div className="lg-file-documents__card">
        <div className="lg-fs-base lg-fw-700 lg-text-ink">
          {empty
            ? 'No documents yet.'
            : <>{t.documents} document{t.documents === 1 ? '' : 's'} on this file
                {t.onParts > 0 && <> — {t.onTheRecord} on the {String(d.file?.registerLabel || 'record').toLowerCase()} itself, {t.onParts} raised on it</>}</>}
        </div>
        <div className="lg-fs-md lg-text-muted lg-mt-1">
          {empty
            ? 'Anything added here, or to a referral, a submission or an inspection on this record, becomes part of the same file.'
            : <>
                {fmtSize(t.bytes)}{t.bytes ? ' · ' : ''}
                {t.unclassified > 0
                  ? <b className="lg-text-ink lg-fw-700">{t.unclassified} not classified yet</b>
                  : 'every document classified'}
                {/* THE CLAUSE THAT ANSWERS "I MAPPED IT AND NOTHING HAPPENED",
                    in the words the record's own panel uses, from the one
                    function that writes them (RecordSentence.tsx). Saving a
                    mapping does not sentence what is already on the file; the
                    records pass does. Two wordings of that one state, on two
                    screens a tab apart over the same documents, is how an
                    officer comes to believe they are looking at two states. */}
                {Number(t.willInherit ?? 0) > 0 && <> · {willInheritClause(Number(t.willInherit))}</>}
                {t.overridden > 0 && <> · <b className="lg-text-ink lg-fw-700">{t.overridden} filed elsewhere by hand</b></>}
              </>}
        </div>
      </div>

      {/* ---- Adding one ---------------------------------------------------
          Ordinary content above the register band, drawing no boundary of its
          own: the band's own fill is what separates the two. */}
      {mayFile && (
        <div className="lg-file-documents__padding-sp-3-0-sp-3">
          <Attachments entityCode={d.file?.entity || register} recordId={recordId}
            targets={targets} hideList onUploaded={load} />
        </div>
      )}

      {/* ---- The file ------------------------------------------------------
          NOT DRAWN AT ALL ON AN EMPTY FILE, and `empty` rather than
          `rows.length` is the test: `rows` is what survived the filter boxes,
          so a file with six documents and a search that matches none of them
          still shows the grid, with the row that says to clear the boxes. What
          is suppressed is the grid on a file that holds nothing, where the
          header band, six column labels, six filter boxes and a row reading
          "No documents on this file yet" are a second answer to a question the
          sentence above has already answered. */}
      {!empty && (
      <RegisterScroll minWidth={860}>
        <RegisterHead cols={cols} />
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td className="lg-td lg-empty" colSpan={cols.length}>
                Nothing on this file matches. Clear the boxes above to see all of it.
              </td>
            </tr>
          )}
          {rows.map((r: any) => (
            <tr key={`${r.blobTable}|${r.blobColumn}|${r.rowId}`}>
              <td className="lg-td">
                <span className="lg-flex lg-items-center lg-gap-2">
                  <span className="lg-text-muted lg-inline-flex" aria-hidden="true"><DIcon k={r.isImage ? 'image' : 'doc'} size={15} /></span>
                  {r.downloadPath
                    ? <a href={api.fileDocumentUrl(r.downloadPath)} target="_blank" rel="noreferrer" className="lg-text-brand lg-fw-600">{r.fileName || r.title || 'Document'}</a>
                    : <span className="lg-fw-600">{r.fileName || r.title || 'Document'}</span>}
                </span>
                {(r.documentType || (r.title && r.title !== r.fileName)) && (
                  <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.documentType || r.title}</div>
                )}
                {/* A document nobody can open is said so in place, rather than
                    being given a link that cannot work. */}
                {!r.downloadPath && <div className="lg-fs-sm lg-text-muted lg-mt-1">Held in {r.blobTable.replace('property.', '')} — opened from its own screen.</div>}
              </td>
              <td className="lg-td">
                {r.depth === 0
                  ? <span className="lg-text-muted">The {String(d.file?.registerLabel || 'record').toLowerCase()} itself</span>
                  : <>
                      <div className="lg-fw-600">{r.partLabel}</div>
                      {r.partName && <div className="lg-fs-sm lg-text-muted">{r.partName}</div>}
                    </>}
              </td>
              <td className="lg-td">{fmtDate(r.raisedAt)}</td>
              <td className="lg-td">{r.raisedBy || <span className="lg-empty">—</span>}</td>
              <td className="lg-td lg-text-right" >{fmtSize(r.byteSize) || <span className="lg-empty">—</span>}</td>
              <td className="lg-td">
                {r.classId ? (
                  <>
                    <div className="lg-fw-600">
                      {r.classRef}
                      {r.overridden && <span className="lg-text-brand lg-fw-700" title={`Set by ${r.sentencedBy || 'a records officer'}`}> · set by hand</span>}
                    </div>
                    <div className="lg-fs-sm lg-text-muted">
                      {/* "Will be" and "is" are not the same evidence. A document
                          that has not been through a sentencing pass carries no
                          class yet; saying so is what stops somebody reading a
                          promise as a fact. */}
                      {r.prospective ? `Will be ${String(r.phrase || '').replace(/^(\w)/, (m: string) => m.toLowerCase())}` : r.phrase}
                      {/* AND WHEN, WHICH USED TO APPEAR ONLY WHEN THERE WAS A
                          DATE. A document waiting on an event that has not
                          happened, or one under a class that is never
                          destroyed, said nothing at all here and nothing at all
                          in the Due column of the panel a tab away, so the two
                          screens agreed on a silence a records officer could not
                          read. The words are documentDueAnswer's, which is where
                          that panel's Due column gets them, so the two cannot
                          drift apart. Lower-cased after the separator the same
                          way the retention phrase above it is. */}
                      {(() => {
                        const due = documentDueAnswer(r);
                        return due.date
                          ? <> · due {fmtDate(due.date)}</>
                          : <span title={due.detail}> · {due.short.replace(/^(\w)/, (m: string) => m.toLowerCase())}</span>;
                      })()}
                    </div>
                  </>
                ) : (
                  <span className="lg-empty">{r.described ? 'Not classified yet' : 'Not described yet'}</span>
                )}
              </td>
              {hasActions && (
                <td className="lg-td lg-text-right lg-nowrap" >
                  {/* RECORDING THE EVENT THE RETENTION RUNS FROM.
                      Offered only where there is a sentence for a date to belong
                      to, and never where the EDRMS has taken custody: that
                      system owns the disposal and this one is a cache.

                      `!r.prospective` because a document showing the class its
                      mapping WILL give it has no row in
                      disposal.record_sentence, and the date is written into that
                      row's `trigger_dates` array, so the button would open,
                      take a date, and change nothing anybody could find. It
                      comes back the moment the records pass sentences it. */}
                  {mayRecordTrigger && r.classId && !r.prospective && r.custodian !== 'edrms' && (
                    <button className="lg-btn--sm lg-fs-sm lg-mr-2" onClick={() => setDating({ blobTable: r.blobTable, blobColumn: r.blobColumn, rowId: r.rowId, title: r.fileName || r.title,
                      })}>
                      Record the date…
                    </button>)}
                  {/* Never where the EDRMS holds it, for the same reason: filing
                      a cache under a different class changes nothing about the
                      document the council actually keeps. */}
                  {mayFileElsewhere && r.custodian !== 'edrms' && (
                    <button className={`lg-btn--sm lg-fs-sm ${(mayDescribe) ? 'lg-file-documents__button-i1--v1a' : 'lg-file-documents__button-i1--v1b'}`}
                      onClick={() => setFiling(r)}>
                      {r.overridden ? 'Change…' : 'File elsewhere…'}
                    </button>)}
                  {/* Offered on EVERY row, including one the list says is not
                      described yet. The drawer asks the server itself and gives
                      that state its own answer, which is the honest thing: this
                      list is a snapshot, a backfill pass can have described the
                      document since it loaded, and a button that is sometimes
                      there and sometimes not is a screen an officer cannot
                      learn. */}
                  {mayDescribe && (
                    <button className="lg-btn--sm lg-fs-sm" onClick={() => setDescribing({ blobTable: r.blobTable, blobColumn: r.blobColumn, rowId: r.rowId, fileName: r.fileName, title: r.title, classId: r.classId, classRef: r.classRef, phrase: r.phrase, prospective: r.prospective,
                      })}>
                      Edit details…
                    </button>)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </RegisterScroll>
      )}

      {filtered && t.documents > t.showing && (
        <div className="lg-fs-sm lg-text-muted lg-mt-2">
          Showing {t.showing} of {t.documents} documents on this file.
        </div>
      )}

      {/* ---- HOW THIS RECORD IS FILED, LAST AND PUT AWAY -------------------
          It used to be first, above everything, with its own heading. See the
          long note at the top of this return for why that was wrong and what
          it cost an officer who only wanted to attach a report.
          It is still HERE, on all thirteen registers, because the rule is that
          the way a record maps to its disposal reads the same everywhere. What
          has changed is that it no longer stands between somebody and the
          thing they came to do. The summary names what is inside rather than
          saying "more", so nobody has to open it to find out whether it is
          what they want. */}
      {records && (
        <div className="lg-mt-5 lg-pt-3 lg-file-documents__border-top-1px-solid-bd">
          {empty ? (
            /* Nothing is filed yet, so there is nothing for a classification to
               govern and no reason to lead with one. */
            <Explainer summary="How documents on this record will be filed and how long they are kept">
              {records}
            </Explainer>
          ) : (
            <>
              <div className="lg-fs-md lg-text-muted">
                {d.mapping?.classId
                  ? <>Filed under <b className="lg-text-ink lg-fw-600">{d.mapping.classRef}</b>{d.mapping.className ? ` ${d.mapping.className}` : ''}.</>
                  : <>These documents are <b className="lg-text-ink lg-fw-600">not filed under a records class yet</b>.</>}
              </div>
              <Explainer summary="How this record is filed, and how long its documents are kept">
                {records}
              </Explainer>
            </>
          )}
        </div>
      )}

      {describing && (
        /* Closing restores focus to the "Edit details…" button that opened it
           (useDialog), so the row a person was on is the row they come back to.
           The button survives the reload below because the row's key is the
           document's own identity and does not change. */
        <RecordDescriptionDrawer doc={describing} onClose={() => setDescribing(null)}
          onSaved={(m: string) => {
            setDescribing(null); setFlash(m); load();
          }} />
      )}

      {/* THE PRODUCT'S ONE OVERRIDE DIALOG, not a second one grown here. It
          carries the server's own shortening refusal in the server's own words,
          and a second wording of "this is shorter" would be a second chance to
          describe it wrongly on the screen where somebody is about to make
          records destroyable sooner. */}
      {filing && (
        <OverrideDialog doc={filing} register={d.file?.register || register} onClose={() => setFiling(null)}
          onDone={(m: string) => { setFiling(null); setFlash(m); load(); }} />
      )}

      {dating && (
        <RecordTriggerDateDialog doc={dating} onClose={() => setDating(null)}
          onDone={(m: string) => { setDating(null); setFlash(m); load(); }} />
      )}
    </div>
  );
}

/* ===========================================================================
 * CORRECTING WHAT ONE DOCUMENT SAYS IT IS.
 *
 * ---- The act, and why it is not an ordinary edit form -----------------------
 * Saving here does two things. It replaces what the officer typed, and it sets
 * `metadata_source = 'edited'`, which is the state the whole capture design
 * protects: from then on no backfill and no re-derivation touches this row
 * again, including the "apply the map to existing documents" pass a records
 * manager runs after correcting the classification map. That is a durable
 * decision about one document, so it is said BEFORE the save, not reported
 * after it.
 *
 * ---- What it will not let a person believe ---------------------------------
 *  1. THAT AN EMPTY BOX CLEARS A VALUE. The server COALESCEs every column
 *     (record-metadata.service.ts), which is the draft-preservation rule the
 *     rest of the product follows and is right: a form that sends three fields
 *     must not blank the other nine. The consequence on one screen is that
 *     emptying a box does nothing at all. An officer who deletes a wrong author,
 *     saves, and is told it saved would have the wrong author still there and no
 *     way of knowing. So a blanked box is refused by name, with what to do
 *     instead.
 *  2. THAT FOUR OF THESE FIELDS ARE HIS TO SET. `custodian`,
 *     `edrms_record_number`, `edrms_uri` and `edrms_record_type` are readable
 *     and silently ignored on write. Shown as facts, never as boxes: a box that
 *     accepts a value, reports success and changes nothing is worse than no box.
 *  3. THAT THIS IS WHERE A DOCUMENT IS FILED UNDER A DIFFERENT CLASS. It is
 *     not. See the file header.
 * ========================================================================= */

/** One stored file's identity, which is exactly what platform.record_metadata is
 *  keyed by, plus what the drawer prints about it. */
type DescribeTarget = {
  blobTable: string; blobColumn: string; rowId: string;
  fileName?: string | null; title?: string | null;
  classId?: string | null; classRef?: string | null; phrase?: string | null; prospective?: boolean;
};

/** The council's own words for a marking, the same four Administration →
 *  Records & Classification uses. Two spellings of "Council internal" across two
 *  screens is two markings as far as anybody reading them is concerned. */
const MARKING_LABEL: Record<RecordSecurityMarking, string> = {
  public: 'Public',
  council: 'Council internal',
  confidential: 'Confidential',
  closed_session: 'Closed session',
};
const MARKINGS: RecordSecurityMarking[] = ['public', 'council', 'confidential', 'closed_session'];

/** Only what the officer types; the eight writable fields less the disposal
 *  class, which belongs to the sentence and is shown here as a fact. */
type Form = {
  title: string; documentDate: string; author: string; documentType: string;
  recordClass: string; externalContainer: string; securityMarking: '' | RecordSecurityMarking;
};
const FORM_KEYS: (keyof Form)[] = [
  'title', 'documentDate', 'author', 'documentType', 'recordClass', 'externalContainer', 'securityMarking',
];
const BLANK_FORM: Form = {
  title: '', documentDate: '', author: '', documentType: '',
  recordClass: '', externalContainer: '', securityMarking: '',
};
/** Named the way the field is labelled on screen, because these names are read
 *  back to the officer in the refusal and a second vocabulary for the same box
 *  is a refusal nobody can act on. */
const FIELD_LABEL: Record<keyof Form, string> = {
  title: 'Title', documentDate: 'Document date', author: 'Author', documentType: 'Document type',
  recordClass: 'Records term', externalContainer: 'Business reference', securityMarking: 'Security marking',
};

const formOf = (m: RecordMetadata): Form => ({
  title: m.title ?? '',
  // A date input speaks yyyy-mm-dd and the column may arrive as a timestamp.
  documentDate: String(m.documentDate ?? '').slice(0, 10),
  author: m.author ?? '',
  documentType: m.documentType ?? '',
  recordClass: m.recordClass ?? '',
  externalContainer: m.externalContainer ?? '',
  securityMarking: (m.securityMarking ?? '') as '' | RecordSecurityMarking,
});

/**
 * HOW THIS DESCRIPTION CAME TO SAY WHAT IT SAYS, which is the first thing an
 * officer needs and the thing no screen has ever shown them.
 *
 * Correcting a guess and overwriting somebody's deliberate entry are not the
 * same act, and they look identical in a form. `guess` is what tips the panel
 * amber; the words carry the meaning either way, so nothing depends on seeing
 * the colour.
 */
function sourceLine(source: string | null, updatedAt: string | null): { lead: string; rest: string; guess: boolean } {
  switch (source) {
    case 'derived':
      return {
        lead: 'This description is a guess.',
        rest: 'The backfill reconstructed it from the file’s name and the moment the file was stored. Nobody has checked '
          + 'it, and the document type it guessed is what the classification map keyed on.',
        guess: true,
      };
    case 'migrated':
      return {
        lead: 'This description came off the cutover manifest.',
        rest: 'The council supplied it when the documents were loaded, so it is as right as the system they came out of.',
        guess: false,
      };
    case 'edited':
      return {
        lead: `A person has already corrected this description${updatedAt ? ` on ${fmtDate(updatedAt)}` : ''}.`,
        rest: 'It is already pinned against re-derivation. What is below is their deliberate entry, not a guess, so read '
          + 'it before you change it.',
        guess: false,
      };
    case 'captured':
      return {
        lead: 'This description was written when the document was uploaded.',
        rest: 'It is what the uploader and the classification map said at the time, rather than a reconstruction.',
        guess: false,
      };
    default:
      return {
        lead: 'Nothing recorded how this description came to say what it says.',
        rest: 'Treat it as unchecked.',
        guess: true,
      };
  }
}

/** A read-only fact: something true of this document that this screen may show
 *  and must not offer to change. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="lg-flex lg-gap-3 lg-fs-md lg-file-documents__fact-box">
      <span className="lg-text-muted lg-shrink-0 lg-file-documents__span-i2">{label}</span>
      <span className="lg-text-ink lg-file-documents__word-break-break-word lg-file-documents__span-i3">{children}</span>
    </div>
  );
}

export function RecordDescriptionDrawer({ doc, onClose, onSaved }: {
  doc: DescribeTarget; onClose: () => void; onSaved: (message: string) => void;
}) {
  /* Three states, not two. `undefined` is still loading; `null` is the server's
     honest answer that NOTHING HAS DESCRIBED THIS FILE (a 200 with no body, not
     a 404), and it needs its own screen rather than an empty form that would save
     nothing. */
  const [meta, setMeta] = useState<RecordMetadata | null | undefined>(undefined);
  const [initial, setInitial] = useState<Form>(BLANK_FORM);
  const [form, setForm] = useState<Form>(BLANK_FORM);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    recordsMetadata.get(doc.blobTable, doc.blobColumn, doc.rowId)
      .then((m) => {
        if (!alive) return;
        setMeta(m ?? null);
        const f = m ? formOf(m) : BLANK_FORM;
        setInitial(f); setForm(f);
      })
      /* A FAILED READ IS NOT AN UNDESCRIBED DOCUMENT. `meta` stays undefined so
         the "nothing has described this yet" answer below is never given on the
         strength of a request that did not arrive: the two states look identical
         to a caller and mean opposite things, and the wrong one here would send a
         records manager off to run a backfill over a corpus that is already
         described. */
      .catch((e: unknown) => { if (alive) setErr(String((e as Error)?.message || e)); });
    return () => { alive = false; };
  }, [doc.blobTable, doc.blobColumn, doc.rowId]);

  const set = (k: keyof Form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  /* A box the officer has emptied that had something in it. The server will
     leave the old value there, so this is refused rather than saved. */
  const blanked = FORM_KEYS.filter((k) => initial[k].trim() !== '' && form[k].trim() === '');
  /* A box with something new in it. Empty is never "changed"; see `save`. */
  const changed = FORM_KEYS.filter((k) => form[k].trim() !== '' && form[k].trim() !== initial[k].trim());
  const name = doc.fileName || doc.title || 'this document';
  const src = meta ? sourceLine(meta.metadataSource, meta.updatedAt) : null;
  const lgerpHolds = meta?.custodian !== 'edrms';

  async function save() {
    if (!meta) return;
    if (blanked.length > 0) {
      /* NOT SAVED, AND NAMED. The API preserves anything a caller omits, which
         is what stops a three-field form blanking the other nine, so an empty box
         reaches the database as "leave it alone". Saving and reporting
         success here would tell an officer their correction went through while
         the wrong value stayed on the record. */
      setErr(
        `${blanked.map((k) => FIELD_LABEL[k]).join(', ')} ${blanked.length === 1 ? 'is' : 'are'} now empty, and emptying a `
        + 'box does not remove what is on the record: the save replaces what you type and leaves everything you do not. '
        + 'Type the right value over it, or put the old one back and leave it alone.');
      return;
    }
    const patch: RecordMetadataPatch = {};
    if (changed.includes('title')) patch.title = form.title.trim();
    /* Only ever sent with a real date in it. The column is written as
       `COALESCE($::date, document_date)`, and an empty string cast to a date is
       not a no-op, it is a Postgres error on the officer's save. */
    if (changed.includes('documentDate')) patch.documentDate = form.documentDate.trim();
    if (changed.includes('author')) patch.author = form.author.trim();
    if (changed.includes('documentType')) patch.documentType = form.documentType.trim();
    if (changed.includes('recordClass')) patch.recordClass = form.recordClass.trim();
    if (changed.includes('externalContainer')) patch.externalContainer = form.externalContainer.trim();
    if (changed.includes('securityMarking') && form.securityMarking) patch.securityMarking = form.securityMarking;

    setBusy(true); setErr(null);
    try {
      const r = await recordsMetadata.update(doc.blobTable, doc.blobColumn, doc.rowId, patch);
      if (!r?.ok || r.updated === 0) {
        /* A REFUSAL WOULD HAVE THROWN. `updated: 0` means there was no row to
           correct (it has been removed since this drawer opened), so the state
           below is the truth again, and saying "saved" would be a lie. */
        setMeta(null);
        setErr('There is no longer a records description for this document, so nothing was changed. It may have been '
          + 'removed while this was open.');
        return;
      }
      onSaved(changed.length === 0
        ? `${name} is confirmed as correctly described, and pinned: no backfill or re-derivation will change it.`
        : `${name} is corrected, and pinned: no backfill or re-derivation will change it.`);
    } catch (e: unknown) { setErr(String((e as Error)?.message || e)); }
    finally { setBusy(false); }
  }

  return (
    <Drawer width={640} title="Edit this document’s records details" onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" disabled={busy} onClick={onClose}>Cancel</button>
        {meta && (
          /* TWO ACTS, ONE BUTTON, NAMED HONESTLY FOR WHICH ONE IT IS. Saving
             with nothing changed is not a wasted click: it is an officer saying
             "I have read this guess and it is right", and it pins the row
             exactly as a correction does. A button reading "Save the correction"
             over a form nobody changed would hide the thing it actually did. */
          <button className="lg-btn" disabled={busy} onClick={() => { void save(); }}>
            {busy ? 'Saving…'
              : changed.length === 0 && blanked.length === 0 ? 'Confirm it is right'
              : 'Save the correction'}
          </button>
        )}
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}

      {meta === undefined && !err && <div className="lg-text-muted lg-fs-md">Loading this document’s records description…</div>}

      {meta === null && (
        /* NOT AN ERROR, AND NOT A RED BOX. A document stored before the records
           register existed, or one a backfill pass has not reached, simply has
           nothing to correct yet. Saying where it gets described is the answer;
           an empty form that saved nothing would not be. */
        <div className="lg-file-documents__div-i5" style={cssVars({ '--lg-file-documents-i5-background': cssPx(WARN_BG) })}>
          <b>Nothing has described this document as a record yet.</b> There is no description to correct, so this screen
          has nothing to show. A stored file gets one when it is uploaded, when a cutover manifest supplies one, or when
          the records backfill reaches it. A records manager can start that pass on Administration → Records &amp;
          Classification, and this document can be corrected here afterwards.
        </div>
      )}

      {meta && (
        <>
          <div className="lg-fs-base lg-fw-700 lg-mb-2">{name}</div>

          {/* 1. WHAT KIND OF DESCRIPTION THIS IS, before anything is changed. */}
          {src && (
            <div className={`lg-mb-4 lg-file-documents__div-i6 ${((src.guess ? 'warn' : 'brand') === 'warn') ? 'lg-file-documents__div-i6--v1a' : 'lg-file-documents__div-i6--v1b'}`} style={cssVars({ '--lg-file-documents-i6-border': cssPx(`1px solid ${(src.guess ? 'warn' : 'brand') === 'warn' ? WARN_EDGE : BRAND_EDGE}`), '--lg-file-documents-i6-background': cssPx((src.guess ? 'warn' : 'brand') === 'warn' ? WARN_BG : BRAND_WASH) })}>
              <b>{src.lead}</b> {src.rest}
            </div>
          )}

          <div className="lg-field">
            <label className="lg-label" htmlFor="rd-title">Title</label>
            <input id="rd-title" className="lg-input" value={form.title} onChange={(e) => set('title', e.target.value)}
              aria-describedby="rd-title-h" />
            <div id="rd-title-h" className="lg-hint">
              What this document is called as a record, which is not always its file name. The search at the top of this
              file looks in it, so a title nobody would type is a document nobody finds on its own file.
            </div>
          </div>

          <div className="lg-field">
            <label className="lg-label" htmlFor="rd-type">Document type</label>
            <input id="rd-type" className="lg-input" value={form.documentType} onChange={(e) => set('documentType', e.target.value)}
              placeholder="e.g. Notice of Determination" aria-describedby="rd-type-h" />
            <div id="rd-type-h" className="lg-hint">
              The council’s own term for this kind of document. Searched with the title, and it is what the
              classification map keyed on when this document was first filed.
            </div>
          </div>

          <div className="lg-field">
            <label className="lg-label" htmlFor="rd-date">Document date</label>
            <DateInput id="rd-date" type="date" className="lg-input" wrapClassName="lg-file-documents__dateinput-wrap-i7"
              value={form.documentDate} onChange={(e) => set('documentDate', e.target.value)}
              aria-describedby="rd-date-h" />
            <div id="rd-date-h" className="lg-hint">
              The date on the document itself, not the day it was stored. Several disposal classes count their retention
              from it, so a wrong one is a destruction date in the wrong year.
            </div>
          </div>

          <div className="lg-field">
            <label className="lg-label" htmlFor="rd-author">Author</label>
            <input id="rd-author" className="lg-input" value={form.author} onChange={(e) => set('author', e.target.value)}
              aria-describedby="rd-author-h" />
            <div id="rd-author-h" className="lg-hint">Who wrote the document, where the document says so.</div>
          </div>

          <div className="lg-field">
            <label className="lg-label" htmlFor="rd-marking">Security marking</label>
            <select id="rd-marking" className="lg-input lg-file-documents__max-width-280px" value={form.securityMarking}
              onChange={(e) => set('securityMarking', e.target.value)} aria-describedby="rd-marking-h">
              {/* Offered only while the document HAS no marking. Once it has one
                  there is no blank option to fall back to, because choosing the
                  blank would be understood as "no marking" and the server would
                  leave the old one exactly where it was. */}
              {form.securityMarking === '' && <option value="">Not marked</option>}
              {MARKINGS.map((m) => <option key={m} value={m}>{MARKING_LABEL[m]}</option>)}
            </select>
            <div id="rd-marking-h" className="lg-hint">
              Who inside the council may see this document. It also decides whether it can be captured into the
              council’s records system: a marking the council has not mapped to an EDRMS access is held out of the drop
              folder and stays there until somebody maps it, rather than arriving with whatever access the ingestion
              defaults to.
            </div>
          </div>

          <div className="lg-field">
            <label className="lg-label" htmlFor="rd-container">Business reference</label>
            <input id="rd-container" className="lg-input" value={form.externalContainer}
              onChange={(e) => set('externalContainer', e.target.value)} placeholder="e.g. P100001"
              aria-describedby="rd-container-h" />
            <div id="rd-container-h" className="lg-hint">
              The record this document belongs to in terms anybody outside iConciergeCRM would recognise: a property number, an
              assessment number, a request reference. It is what names the folder this document is captured into.
            </div>
          </div>

          <div className="lg-field">
            <label className="lg-label" htmlFor="rd-recordclass">Records term</label>
            <input id="rd-recordclass" className="lg-input" value={form.recordClass}
              onChange={(e) => set('recordClass', e.target.value)} aria-describedby="rd-recordclass-h" />
            <div id="rd-recordclass-h" className="lg-hint">
              The council’s own filing term for this document, in the words of its thesaurus. It travels with the
              document to an EDRMS. It is not the disposal class and decides no retention.
            </div>
          </div>

          {/* 2. THE ONE THAT IS SET SOMEWHERE ELSE, AND WHY IT IS NOT A BOX. */}
          <div className="lg-mb-4 lg-file-documents__div-i8">
            <div className="lg-fw-700 lg-text-ink">
              Filed under{' '}
              {doc.classId
                ? `${doc.classRef ?? ''}${doc.phrase ? ` · ${doc.prospective ? 'will be ' : ''}${doc.phrase}` : ''}`
                : (meta.disposalClass || 'nothing yet')}
            </div>
            <div className="lg-text-muted lg-mt-1">
              {/* WHERE THIS USED TO SEND PEOPLE, AND WHY IT CHANGED. It named
                  the Records classification & disposal panel, which is drawn on
                  two registers out of twelve: on a rate assessment, a position
                  file or a WHS incident it pointed an officer at a screen that
                  was not there. The control is now on the row this drawer was
                  opened from, on every register, so that is what it names. */}
              The disposal class is not corrected here. It comes from the document’s sentence, and the control that sets
              it is <b className="lg-text-ink lg-fw-600">File elsewhere…</b> on this document’s own row in the list
              behind this drawer. Filing it there changes the retention, the due date and what a disposal run does;
              typing a class reference here would change none of those.
            </div>
          </div>

          {/* 3. WHAT THIS SCREEN MAY SHOW AND MUST NOT OFFER TO CHANGE. */}
          <div className="lg-mb-4 lg-file-documents__record-description-drawer-card">
            <div className="lg-mb-2 lg-file-documents__head-style">Recorded about this document</div>
            {meta.registerCode && <Fact label="Register">{meta.registerCode}</Fact>}
            {meta.registeredAt && (
              <Fact label="Stored">
                {fmtDate(meta.registeredAt)}{meta.registeredBy ? ` by ${meta.registeredBy}` : ''}
              </Fact>
            )}
            {(meta.sourceSystem || meta.sourceReference) && (
              <Fact label="Came from">{[meta.sourceSystem, meta.sourceReference].filter(Boolean).join(' · ')}</Fact>
            )}
            <Fact label="Records system">
              {lgerpHolds
                ? 'iConciergeCRM holds this document. Nothing has been captured into an EDRMS.'
                : `Held in the council’s records system as ${meta.edrmsRecordNumber || 'an EDRMS record'}. That system owns its disposal; what iConciergeCRM still holds is a copy.`}
            </Fact>
            {meta.edrmsUri && <Fact label="Where it is">{meta.edrmsUri}</Fact>}
            {meta.edrmsRecordType && <Fact label="EDRMS record type">{meta.edrmsRecordType}</Fact>}
            <Lead tone="plain" className="lg-file-documents__lead-i4">
              None of these can be changed here, and this screen does not pretend otherwise. Custody, the record number
              and the address move only when something has genuinely been captured in the council’s records system. The
              EDRMS record type is a decision about a KIND of record, made once on Administration → Records &amp;
              Classification, so that the same kind of record is not captured two different ways depending on who filed
              it.
            </Lead>
          </div>

          {/* 4. THE ANSWER TO "WHAT DOES EMPTYING A BOX DO", AT THE MOMENT IT IS
                 ASKED. The rule is stated below for everybody, but an officer who
                 has just deleted a wrong author is about to click Save believing
                 it will be gone, and finding out on the refusal is finding out
                 late. In a live region, so it reaches somebody who is typing in a
                 box at the other end of a long form. */}
          <div role="status" aria-live="polite">
            {blanked.length > 0 && (
              <div className="lg-mb-4 lg-file-documents__div-i9" style={cssVars({ '--lg-file-documents-i9-background': cssPx(WARN_BG) })}>
                <b>
                  {blanked.map((k) => FIELD_LABEL[k]).join(', ')} {blanked.length === 1 ? 'is' : 'are'} empty, and saving
                  will not empty {blanked.length === 1 ? 'it' : 'them'} on the record.
                </b>{' '}
                The save replaces what you type and leaves everything you do not, which is what stops a form like this
                wiping the fields it does not show. Type the right value over it, or put the old one back.
              </div>
            )}
          </div>

          {/* 5. WHAT SAVING DOES BESIDES SAVING, said before the button. */}
          <div className="lg-file-documents__div-i10">
            <b>Saving marks this description as corrected by a person.</b> From then on no backfill and no re-derivation
            touches it again, including the pass a records manager runs to apply a corrected classification map to
            documents already filed. That is the point of correcting it, and it is not undone by anything on this
            screen.
            <div className="lg-text-muted lg-mt-2">
              Emptying a box does not remove what is on the record. The save replaces what you type and leaves everything
              you do not, so a correction has to be a replacement.
            </div>
          </div>
        </>
      )}
    </Drawer>
  );
}
