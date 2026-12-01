import { useEffect, useMemo, useRef, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { StatusChip } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
/* THE ONE CONTROL. Every classification and every schedule class in this
 * product is chosen through it — here, on the type screens, and on the
 * per-document override. See apps/web/src/ClassificationChooser.tsx. */
import { ClassificationChooser, ChooserMode, PathLine, classRef } from './ClassificationChooser';
/* THE PRODUCT'S OWN DIALOG. Removing a mapping used to ask through
 * `window.confirm`. See Dialog.tsx. */
import { useConfirm, RequiredMark } from './Dialog';
import './styles/screens/batch4.css';
/* =============================================================================
 * Administration → Records Mapping, and the panel on every record type screen.
 *
 * ---- What this screen is for -----------------------------------------------
 *
 * Nobody classifies documents one at a time. A council decides ONCE that a kind
 * of record belongs somewhere —
 *
 *      "a Development Application files at 450.12.01 and is sentenced under
 *       FA450-12.01";   "an Illegal Dumping request is 450.28.03"
 *
 * — and then every DA and every dumping report inherits it for ever, with nobody
 * choosing anything. That single decision is also exactly what a council with
 * Content Manager fills in to say which CM record type to capture into, which is
 * why the EDRMS fields are on the same form: one screen answers both, and a
 * council that later buys an EDRMS has already done the work.
 *
 * ---- Why the unmapped count is the first thing on the screen ----------------
 *
 * It is the number a records manager works down to zero. Everything else here —
 * the register, the picker, the bulk assignment — exists to move that number,
 * so it is the first thing, in the largest type, and it is a link into the work
 * rather than a statistic.
 *
 * ---- Chrome -----------------------------------------------------------------
 * The standard register: DataGrid's own filter row IS the search, one band, one
 * hairline, nothing above the header row and no second search box. The register
 * selector sits inside the grid's OWN toolbar rather than in a band of its own —
 * it is a SCOPE control, which is the same thing Permits, Fees and Contributions
 * already do. Colour comes from the brand tokens, never a brand hex.
 * ===========================================================================*/


/* ===========================================================================
 * GETTING HERE FROM A RECORD.
 *
 * The Records classification & disposal answer on a record ends with where the
 * decision was made. It NAMED this screen in prose, which is a dead end on the
 * one screen where somebody has just read that their record is not mapped: they
 * are on a rate assessment, they have been told to go to Administration, and
 * nothing takes them there.
 *
 * A published opener rather than a prop, for exactly the reason permissions.ts
 * gives for `holdsPermission`: the record-level answer is a LEAF, reached
 * through several intermediate components from a development application, a
 * service request, a permit, a customer and eight other registers. Threading a
 * navigation callback through those signatures would put it in a dozen places
 * where it means nothing, and the day somebody renders the answer on a
 * thirteenth screen the link would silently disappear from it.
 *
 * App publishes it once; a leaf asks whether there is one and calls it. Nothing
 * here navigates on its own, and `canOpenRecordsMapping` is what stops a control
 * being drawn in a build that never published one.
 * ========================================================================= */

/** Which mapping to land on. `typeKey` null means the register's own default,
 *  which is the only mapping a register with no record types has. */
export type RecordsMappingTarget = { entityCode?: string | null; typeKey?: string | null };

let mappingOpener: ((target: RecordsMappingTarget) => void) | null = null;

/** Called by App with the function that navigates to this screen, and with null
 *  on sign-out so nothing is offered a route it cannot take. */
export function publishRecordsMappingOpener(fn: ((target: RecordsMappingTarget) => void) | null): void {
  mappingOpener = fn;
}

/** Is there a way to get to this screen from where the caller is standing? */
export function canOpenRecordsMapping(): boolean { return mappingOpener !== null; }

/** Open Administration → Records Mapping at one register and record type. */
export function openRecordsMapping(target: RecordsMappingTarget): void { mappingOpener?.(target); }

/* ---------------------------------------------------------------------------
 * THE PICKER IS NOT HERE ANY MORE, AND THAT IS THE POINT.
 *
 * This file used to carry three of them: ClassificationPicker, SchedulePicker,
 * and the little "which of these files here" list below. A records specialist
 * asked for the opposite — "it doesn't matter where you are in the system, the
 * way you map to the disposal/classification must be the same and clear" — so
 * there is now exactly ONE, in apps/web/src/ClassificationChooser.tsx, and this
 * screen uses it on the same terms as every other screen does.
 *
 * db/typemappingtest.js FAILS if a second picker ever reappears in the web
 * source. That assertion, not this comment, is what keeps it true.
 * ------------------------------------------------------------------------- */


/* ===========================================================================
 * THE MAPPING FORM — the same one on the overview drawer and on a type screen.
 *
 * Three fields, in the order a council actually decides them: where it FILES
 * (the classification), what FOLLOWS from that (the schedule), and what the
 * council's existing EDRMS calls it.
 *
 * The consequence is spelled out in English on the form itself, because
 * "FA450-12.01" is not a thing anybody can check against a legal instrument and
 * "Destroy 7 years after the Completed Date" is.
 *
 * ---- CHOOSING EITHER ONE FILLS IN THE OTHER --------------------------------
 *
 * "Once the retention or the classification is selected then the other should
 * automatically be set as well." The two fields are two ends of one join
 * (`disposal.classification.class_id`, migration 0219) and this form now walks
 * it in both directions:
 *
 *   classification -> schedule   Always. It is what the join is for, and the
 *                                schedule box shows the class, the sentence and
 *                                the reason — where it used to show the greyed
 *                                words "Choose a classification and the schedule
 *                                follows from it" and nothing else.
 *
 *   schedule -> classification   Where exactly ONE place in the loaded schemes
 *                                files to that class, it is set and the form says
 *                                it was. Where several do, they are offered and
 *                                the person picks: which of six places a council
 *                                files this under is a filing decision and
 *                                guessing it would put a classification on the
 *                                screen nobody chose. Where none does, the form
 *                                says so plainly and leaves it empty rather than
 *                                inventing a link.
 *
 * And CLEARING one never strands the other: clearing the classification keeps
 * the schedule, as a schedule set directly, and says that is what happened —
 * because silently dropping the retention along with the filing place is a type
 * that stops being sentenced without anybody deciding it should.
 * ========================================================================= */
export function MappingForm({ entityCode, types, initial, onSaved, onCancel, canEdit = true, compact }: {
  entityCode: string;
  /** The types this mapping is for. More than one = a bulk assignment. */
  types: Array<{ typeKey: string | null; typeLabel: string }>;
  initial?: any | null;
  onSaved: (result: any) => void;
  onCancel?: () => void;
  canEdit?: boolean;
  compact?: boolean;
}) {
  const [pick, setPick] = useState<any | null>(initial?.classificationId
    ? {
        id: initial.classificationId, number: initial.classificationNumber, name: initial.classificationName,
        classId: initial.classId, classNo: initial.classNo, className: initial.className,
        authority: initial.authority, authorityLoadState: initial.authorityLoadState,
        phrase: initial.phrase, legs: initial.legs, useEarliest: initial.useEarliest,
      }
    : null);
  /** A schedule class chosen without a classification — the council that
   *  sentences without a scheme, and the resting place of a schedule whose
   *  classification was cleared. */
  const [directClass, setDirectClass] = useState<any | null>(initial?.classSetDirectly
    ? {
        classId: initial.classId, classNo: initial.classNo, className: initial.className,
        authority: initial.authority, authorityLoadState: initial.authorityLoadState,
        phrase: initial.phrase, legs: initial.legs, useEarliest: initial.useEarliest,
      }
    : null);
  /* WHICH WAY IN THE ONE CONTROL IS SHOWING, and whether it is open over a
   * choice already made. Held here rather than inside the chooser because this
   * form has its own "Change the schedule" button, on the schedule box further
   * down, and it must open the control above rather than sprout a second search
   * box of its own — which is precisely how this file came to carry three
   * pickers. */
  const [mode, setMode] = useState<ChooserMode>('browse');
  const [chooserOpen, setChooserOpen] = useState(false);
  /** The several classifications that file to a chosen schedule class, when
   *  there is more than one and the person has to say which. */
  const [schedChoices, setSchedChoices] = useState<any[] | null>(null);
  /** What the last automatic link did, in words, so the change is visible rather
   *  than a field that quietly filled itself in. */
  const [linkMsg, setLinkMsg] = useState<string | null>(null);
  const [edrmsType, setEdrmsType] = useState<string>(initial?.edrmsRecordType ?? '');
  const [edrmsContainer, setEdrmsContainer] = useState<string>(initial?.edrmsContainer ?? '');
  const [note, setNote] = useState<string>(initial?.note ?? '');
  const [preview, setPreview] = useState<any | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  /** The record type's own name, used to seed the picker's search. One type
   *  only: a bulk assignment covers fifty types and there is no name that would
   *  be a suggestion about all of them rather than a guess about one. */
  const seedName = types.length === 1 ? (types[0].typeLabel || '') : '';

  /* ---- CHOOSING A CLASSIFICATION -------------------------------------------
   * The schedule follows, and any directly-set schedule is dropped: a mapping
   * carries one or the other, and leaving the old direct class behind would be a
   * form showing one class and saving another. */
  const chooseClassification = (c: any | null) => {
    if (c) {
      setPick(c); setDirectClass(null); setSchedChoices(null); setChooserOpen(false); setMode('browse');
      setLinkMsg(c.classId
        ? `Retention schedule set from the classification — ${classRef(c.authority, c.classNo)}.`
        : null);
      return;
    }
    /* CLEARING IT MUST NOT STRAND THE SCHEDULE. The schedule was derived from
     * the classification, so dropping both would quietly un-sentence the type.
     * It is kept, as a schedule set directly, and the form says so. */
    if (pick?.classId) {
      setDirectClass({
        classId: pick.classId, classNo: pick.classNo, className: pick.className,
        authority: pick.authority, authorityLoadState: pick.authorityLoadState,
        phrase: pick.phrase, legs: pick.legs, useEarliest: pick.useEarliest,
      });
      setLinkMsg(`Classification cleared. ${classRef(pick.authority, pick.classNo)} is kept as a schedule set directly — `
        + 'clear it below as well if this type should not be sentenced at all.');
    } else {
      setLinkMsg(null);
    }
    setPick(null); setSchedChoices(null);
  };

  /* ---- CHOOSING A SCHEDULE DIRECTLY ----------------------------------------
   * The other direction of the same join. The three answers are the three
   * shapes the data actually has, and each is said rather than guessed at. */
  const chooseSchedule = async (c: any) => {
    setChooserOpen(false); setMode('browse'); setSchedChoices(null);
    setDirectClass(c); setPick(null);
    /* The lookup was swallowed into an empty array, which then printed "no
       classification in the schemes loaded here points at it" — a statement
       about the council's scheme made on the strength of a request that never
       came back. A failure now says so and offers no filing conclusion. */
    let matches: any[] = [];
    try { matches = await api.classificationsForClass(c.classId); }
    catch (e: any) {
      setErr(`The classifications filing under ${classRef(c.authority, c.classNo)} could not be read, so nothing is being said about where this type files. ${String(e?.message || e)}`);
      setLinkMsg(null);
      return;
    }
    if (matches.length === 1) {
      setPick(matches[0]); setDirectClass(null);
      setLinkMsg(`Records classification set to ${matches[0].number} ${matches[0].name} — the one place in your scheme `
        + `that files to ${classRef(c.authority, c.classNo)}. Change it if this type files somewhere else.`);
    } else if (matches.length > 1) {
      setSchedChoices(matches);
      setLinkMsg(`${matches.length} places in your scheme file to ${classRef(c.authority, c.classNo)}. `
        + 'Choose the one this type files under — iConciergeCRM will not pick for you, because that is a filing decision.');
    } else {
      setLinkMsg(`No classification in the schemes loaded here points at ${classRef(c.authority, c.classNo)}, so the `
        + 'records classification is left empty. The retention still applies; nothing has been invented to fill the gap.');
    }
  };

  const clearSchedule = () => {
    setDirectClass(null); setSchedChoices(null); setChooserOpen(false); setMode('browse');
    if (pick) {
      // The schedule is the classification's, so clearing one is clearing both.
      setPick(null);
      setLinkMsg('Both cleared — the schedule came from the classification, so it could not be dropped on its own.');
    } else {
      setLinkMsg(null);
    }
  };

  const dto = useMemo(() => ({
    entityCode,
    typeKeys: types.map((t) => t.typeKey),
    classificationId: pick?.id ?? null,
    classId: pick ? null : (directClass?.classId ?? null),
    edrmsRecordType: edrmsType.trim() || null,
    edrmsContainer: edrmsContainer.trim() || null,
    note: note.trim() || null,
  }), [entityCode, types, pick, directClass, edrmsType, edrmsContainer, note]);

  /* ---------------------------------------------------------------------------
   * HOW MANY RECORDS THIS WILL RE-SENTENCE, BEFORE IT IS APPLIED.
   *
   * Asked as soon as there is something to ask about, not on the way out of the
   * dialog: "this will re-sentence 4,812 documents and 900 of them onto a shorter
   * retention" is a thing to know while deciding, not a thing to be told after
   * deciding. The preview writes nothing — not to a record, and not to the
   * mapping.
   * ------------------------------------------------------------------------ */
  useEffect(() => {
    setConfirm(false);
    if (!dto.classificationId && !dto.classId) { setPreview(null); return; }
    let live = true;
    api.previewTypeMapping(dto).then((p) => { if (live) setPreview(p); }).catch(() => { if (live) setPreview(null); });
    return () => { live = false; };
  }, [dto.classificationId, dto.classId, entityCode, types.map((t) => t.typeKey).join('|')]);

  const nothingChosen = !dto.classificationId && !dto.classId && !dto.edrmsRecordType;

  async function save() {
    setBusy(true); setErr(null);
    try {
      const r = await api.saveTypeMapping({ ...dto, confirmShorter: confirm });
      if (r?.applied === false) {
        // The server refused because the change shortens a retention (or cannot
        // be proved not to). Nothing was written. Show what it found.
        setPreview(r);
        setErr('This change would keep some records for LESS time than they are kept now. Nothing has been saved. '
             + 'Read what it affects below and tick the confirmation if that is what you intend.');
        return;
      }
      onSaved(r);
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  }

  /* WHAT THE SCHEDULE FIELD SHOWS, and where it comes from.
   *
   * The picker row already carries the class and the sentence, so the field
   * fills in the moment a classification is chosen rather than after a round
   * trip — the old form showed the greyed words "Choose a classification and the
   * schedule follows from it" until the preview came back, which reads as a
   * field that does not work. The preview's copy wins once it arrives: it is the
   * same phrase builder, and it also carries the re-sentence count. */
  const schedLocal = pick?.classId ? pick : directClass;
  const sched = preview?.schedule ?? schedLocal;
  const setDirectly = !pick && !!directClass;

  return (
    <div className={compact ? undefined : 'lg-drawer-body'}>
      {err && <div className="lg-err" role="alert">{err}</div>}

      {/* WHAT THE FORM JUST DID ON ITS OWN. A field that fills itself in without
          saying so is a decision the council cannot account for later. */}
      {linkMsg && (
        <div className="lg-fs-md lg-text-ink lg-mb-3 lg-records-mapping__mapping-form-card"
          role="status">{linkMsg}</div>
      )}

      <div className="lg-field">
        <label className="lg-label">Records classification{!setDirectly && <RequiredMark />}</label>
        {/* THE ONE CONTROL, on the same terms as everywhere else. `allowSchedule`
            adds the retention-schedule tab for the council that sentences
            without a classification scheme — a MODE of the same control rather
            than a second control beside it, because "the same everywhere" has to
            include the council that does it the other way round. */}
        <ClassificationChooser value={pick} onPick={chooseClassification} disabled={!canEdit}
          suggestFor={seedName} entityCode={entityCode}
          allowSchedule onPickSchedule={chooseSchedule}
          mode={mode} onMode={setMode}
          open={chooserOpen} onClose={() => setChooserOpen(false)} />
        <div className="lg-hint">
          Where this kind of record files in your business classification scheme. Chosen once, here, and inherited by
          every {types.length === 1 ? (types[0].typeLabel || 'record') : 'record'} filed from now on — nobody is ever
          asked to classify a document. Choosing one sets the retention schedule below.
        </div>
      </div>

      {/* WHICH OF SEVERAL PLACES FILES HERE. Only when a schedule was chosen
          first and more than one classification points at it — the one case
          where the join cannot answer on its own, and the one case where
          guessing would be putting a filing decision in a council's mouth. */}
      {schedChoices && schedChoices.length > 1 && (
        <div className="lg-p-3 lg-mb-4 lg-records-mapping__mapping-form-card-2">
          <div className="lg-fs-md lg-fw-700 lg-text-brand lg-mb-2">
            Which place in your scheme does this file under?
          </div>
          {schedChoices.map((c) => (
            <div key={c.id} className="lg-flex lg-gap-3 lg-items-baseline lg-records-mapping__mapping-form-box">
              <span className="lg-fs-sm lg-fw-700 lg-text-brand lg-records-mapping__mapping-form-text lg-records-mapping__span-i1">{c.number}</span>
              <div className="lg-flex-1">
                <div className="lg-fs-md lg-text-ink">{c.name}</div>
                <PathLine path={c.path} />
              </div>
              <button type="button" className="lg-btn--sm" disabled={!canEdit}
                onClick={() => { setPick(c); setDirectClass(null); setSchedChoices(null);
                                 setLinkMsg(`Records classification set to ${c.number} ${c.name}.`); }}>Use this</button>
            </div>
          ))}
          <div className="lg-mt-2">
            <button type="button" className="lg-p-0 lg-pointer lg-text-brand lg-fs-sm lg-fw-600 lg-records-mapping__mapping-form-button" onClick={() => { setSchedChoices(null);
              setLinkMsg('Left as a schedule set directly, with no classification. The retention still applies.'); }}>
              None of these — keep the schedule on its own
            </button>
          </div>
        </div>
      )}

      {/* THE SCHEDULE. It follows from the classification where there is one, and
          it can be chosen on its own for a council that sentences without a
          scheme — in which case it sets the classification back, where the join
          can say which. Either way this box is populated and legible rather than
          a disabled field explaining what would have to happen first. */}
      <div className="lg-field">
        <label className="lg-label">Retention schedule</label>
        {sched?.classId ? (
          <div className="lg-records-mapping__mapping-form-card-3">
            <div className="lg-fs-md lg-fw-700 lg-text-brand lg-records-mapping__mapping-form-text">{classRef(sched.authority, sched.classNo)}</div>
            {sched.className && <div className="lg-fs-md lg-text-ink lg-mt-1">{sched.className}</div>}
            <div className="lg-fs-md lg-text-ink lg-mt-2">
              {preview?.consequence ?? (sched.phrase ? `Sentenced under ${classRef(sched.authority, sched.classNo)} — ${String(sched.phrase).toLowerCase()}` : null)}
            </div>
            {/* A class may run from SEVERAL dates and 36 of the published ones do.
                Showing one leg of a two-leg class is a date eighteen years early,
                so the whole rule is printed with its fold. */}
            {(sched.legs ?? []).length > 1 && (
              <ul className="lg-p-0 lg-fs-sm lg-text-muted lg-records-mapping__mapping-form-list">
                {sched.legs.map((l: any) => <li key={l.seq}>{l.text}</li>)}
                <li className="lg-mt-1 lg-italic lg-records-mapping__mapping-form-item">
                  {sched.useEarliest ? '— whichever is earlier' : '— whichever is later'}
                </li>
              </ul>
            )}
            <div className="lg-fs-sm lg-text-muted lg-mt-2">
              {setDirectly
                ? 'Set directly on this mapping — no place in the scheme is recorded for it.'
                : `Follows from the classification: ${pick?.number ?? ''} points at ${classRef(sched.authority, sched.classNo)} in the authority.`}
            </div>
            {sched.authorityLoadState && sched.authorityLoadState !== 'loaded' && (
              <div className="lg-mt-2"><StatusChip label="That authority's classes are not fully loaded" tone="warning" /></div>
            )}
            {canEdit && (
              <div className="lg-mt-2 lg-flex lg-gap-2 lg-wrap">
                {/* CHANGING THE SCHEDULE OPENS THE CONTROL ABOVE, on its
                    retention-schedule tab. It does not grow a search box of its
                    own down here: that is how this screen came to have three
                    pickers, and it is the thing a records specialist asked us to
                    stop doing. */}
                <button type="button" className="lg-btn--sm"
                  onClick={() => { setChooserOpen(true); setMode('schedule'); }}>
                  Change the schedule
                </button>
                <button type="button" className="lg-btn--sm" onClick={clearSchedule}>Clear</button>
              </div>
            )}
          </div>
        ) : (
          <div className="lg-input lg-text-muted lg-records-mapping__mapping-form-panel">
            {nothingChosen
              ? 'Choose a classification above, or open its Retention schedule tab — either one fills in the other.'
              : 'No retention schedule — nothing filed here would be sentenced.'}
          </div>
        )}
        {canEdit && !sched?.classId && (
          <div className="lg-mt-2">
            <button type="button" className="lg-p-0 lg-pointer lg-text-brand lg-fs-sm lg-fw-600 lg-records-mapping__mapping-form-button" onClick={() => { setChooserOpen(true); setMode('schedule'); }}>
              Search the retention schedule instead — for a council that sentences without a classification scheme
            </button>
            <div className="lg-hint">
              Choosing a class there sets the records classification above wherever exactly one place in your scheme
              files to it, offers them where several do, and says so where none does.
            </div>
          </div>
        )}
      </div>

      {/* The same decision, asked once. A council WITH Content Manager fills this
          in; a council without it leaves it blank and has still done the work. */}
      <div className="lg-p-3 lg-mb-4 lg-records-mapping__mapping-form-card-4">
        <div className="lg-fs-md lg-fw-700 lg-text-brand lg-mb-2">If this council already has an EDRMS</div>
        <div className="lg-field">
          <label className="lg-label">EDRMS record type</label>
          <input className="lg-input" value={edrmsType} disabled={!canEdit}
            onChange={(e) => setEdrmsType(e.target.value)} placeholder="e.g. Development Application" />
          <div className="lg-hint">
            What Content Manager (or Objective, or TechnologyOne) calls this kind of record. Free text — it is that
            system's vocabulary, not ours to check. Leave it blank if this council has no EDRMS; the classification
            above still does the work.
          </div>
        </div>
        <div className="lg-field">
          <label className="lg-label">EDRMS container</label>
          <input className="lg-input" value={edrmsContainer} disabled={!canEdit}
            onChange={(e) => setEdrmsContainer(e.target.value)} placeholder="Development Application {ref}" />
          <div className="lg-hint">
            How the folder is named. <code>{'{ref}'}</code> becomes the record's own business reference, so
            <code> Development Application {'{ref}'}</code> becomes <code>Development Application DA-2026-0041</code>.
          </div>
        </div>
      </div>

      <div className="lg-field">
        <label className="lg-label">Note</label>
        <input className="lg-input" value={note} disabled={!canEdit}
          onChange={(e) => setNote(e.target.value)} placeholder="Why this mapping is what it is" />
      </div>

      {/* ---- What this will do to records already filed --------------------- */}
      {preview && (preview.totals?.records > 0 || preview.requiresConfirmation) && (
        <div className={`lg-mb-4 lg-records-mapping__div-i4 ${((preview.requiresConfirmation)) ? 'lg-records-mapping__div-i4--v1a' : 'lg-records-mapping__div-i4--v1b'}`}
          role="status">
          <b>{Number(preview.totals.records).toLocaleString('en-AU')}</b> document(s) already filed against
          {types.length === 1 ? ' this record type' : ` these ${types.length} record types`} would be re-sentenced by this change.
          <ul className="lg-p-0 lg-records-mapping__mapping-form-list">
            {(preview.groups ?? []).map((g: any, i: number) => (
              <li key={i} className="lg-mb-1">
                <b>{Number(g.records).toLocaleString('en-AU')}</b> from {classRef(g.fromAuthority, g.fromClassNo) || 'their current class'} — {g.reason}
              </li>
            ))}
          </ul>
          {preview.requiresConfirmation && canEdit && (
            <label className="lg-flex lg-gap-2 lg-items-start lg-mt-3 lg-fw-600">
              <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
              <span>
                I understand this keeps {Number(preview.totals.needsConfirmation).toLocaleString('en-AU')} record(s) for a
                SHORTER period than they are kept now, and I intend it.
              </span>
            </label>
          )}
        </div>
      )}

      {canEdit && (
        <div className="lg-flex lg-gap-3 lg-justify-end">
          {onCancel && <button type="button" className="lg-btn--ghost" onClick={onCancel}>Cancel</button>}
          <button type="button" className="lg-btn"
            disabled={busy || nothingChosen || (preview?.requiresConfirmation && !confirm)}
            onClick={save}>
            {busy ? 'Saving…' : types.length > 1 ? `Map ${types.length} record types` : 'Save mapping'}
          </button>
        </div>
      )}
    </div>
  );
}

/* ===========================================================================
 * THE PANEL EMBEDDED IN A RECORD TYPE'S OWN SCREEN.
 *
 * This is where a council actually does it: on the Service Request Type form and
 * on the Application Type form, beside the SLA and the fee, because that is
 * where the type is already being configured and the classification is one more
 * fact about the type rather than an errand on another screen.
 * ========================================================================= */
export function TypeMappingPanel({ entityCode, typeKey, typeLabel, canEdit = true }: {
  entityCode: string; typeKey: string | null; typeLabel: string; canEdit?: boolean;
}) {
  const [data, setData] = useState<any | null>(null);
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  /* Swallowed before, so a refused read left this panel on "Loading the records
     mapping…" for ever, which reads as a slow network rather than a refusal. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();

  useEffect(() => {
    if (!typeKey) { setData(null); return; }
    setLoadErr(null);
    api.typeMappingFor(entityCode, typeKey).then(setData).catch((e: any) => { setData(null); setLoadErr(String(e?.message || e)); });
  }, [entityCode, typeKey, key]);

  // A type that has not been created yet has no key to map. Saying so is better
  // than an empty box: the officer knows the field exists and why it is not
  // available yet.
  if (!typeKey) {
    return (
      <div className="lg-fs-md lg-records-mapping__type-mapping-panel-card">
        Save this record type first, then its records classification can be set here — a mapping is keyed on the
        type's own code and there is not one yet.
      </div>
    );
  }
  if (loadErr) return <div className="lg-err" role="alert">The records mapping for this type could not be read, so nothing is shown below. {loadErr}</div>;
  if (!data) return <div className="lg-fs-md lg-text-muted">Loading the records mapping…</div>;

  const eff = data.effective;
  return (
    <div>
      {/* The product's own confirmation dialog. See Dialog.tsx. */}
      {confirmNode}
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      <Lead>
        Decide once where this kind of record files and how long it is kept, and every document filed against a
        {' '}{typeLabel} inherits it — nobody is ever asked to classify a document. It is the same field a council
        with an EDRMS fills in to say which record type to capture into.
      </Lead>

      {!editing && (
        <div className="lg-p-3 lg-records-mapping__mapping-form-card-4">
          {eff ? (
            <>
              <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
                {data.inherited
                  ? <StatusChip label="Inherited from the register default" tone="neutral" />
                  : <StatusChip label="Set on this type" tone="progress" />}
                {eff.classificationNumber && (
                  <b className="lg-text-brand">{eff.classificationNumber} {eff.classificationName}</b>
                )}
              </div>
              <div className="lg-fs-md lg-text-ink lg-mt-2">
                {eff.classId
                  ? <>Sentenced under <b>{classRef(eff.authority, eff.classNo)}</b> — {String(eff.phrase || '').toLowerCase()}</>
                  : 'No retention schedule — documents filed here are described but not sentenced.'}
              </div>
              {(eff.legs ?? []).length > 1 && (
                <ul className="lg-p-0 lg-fs-sm lg-text-muted lg-records-mapping__mapping-form-list">
                  {eff.legs.map((l: any) => <li key={l.seq}>{l.text}</li>)}
                  <li className="lg-mt-1 lg-italic lg-records-mapping__mapping-form-item">
                    {eff.useEarliest ? '— whichever is earlier' : '— whichever is later'}
                  </li>
                </ul>
              )}
              {eff.edrmsRecordType && (
                <div className="lg-fs-sm lg-text-muted lg-mt-2">EDRMS record type: <b>{eff.edrmsRecordType}</b>
                  {eff.edrmsContainer ? <> · container <b>{eff.edrmsContainer}</b></> : null}</div>
              )}
            </>
          ) : (
            <div className="lg-fs-md lg-records-mapping__type-mapping-panel-card">
              <b>Not mapped.</b> Documents filed against this type fall back to the
              {' '}{data.registerLabel} register's default classification
              {data.fallback?.classId
                ? <> — <b>{classRef(data.fallback.authority, data.fallback.classNo)}</b>, {String(data.fallback.phrase || '').toLowerCase()}.</>
                : data.fallback
                  ? <> — “{data.fallback.recordClass}”, which has <b>no retention schedule</b>, so those documents are described but never sentenced.</>
                  : <>, and there is no default either, so those documents are never sentenced.</>}
            </div>
          )}
          {canEdit && (
            <div className="lg-mt-3 lg-flex lg-gap-2">
              <button type="button" className="lg-btn--ghost" onClick={() => setEditing(true)}>
                {data.mapping ? 'Change the mapping' : 'Set the mapping'}
              </button>
              {data.mapping && (
                <button type="button" className="lg-btn--ghost"
                  onClick={async () => {
                    if (await ask({
                      title: `Remove the records mapping for “${typeLabel}”?`,
                      consequence: 'Documents already sentenced keep the class they were given; new ones fall back to the '
                        + 'register default. Nothing is destroyed by this, and the mapping can be set again afterwards.',
                      confirmLabel: 'Remove the mapping', danger: true,
                    }) === null) return;
                    const r = await api.deleteTypeMapping(data.mapping.id).catch((e: any) => ({ ok: false, message: e.message }));
                    setMsg(r?.message || 'Mapping removed.'); setKey((k) => k + 1);
                  }}>Remove</button>
              )}
            </div>
          )}
        </div>
      )}

      {editing && (
        <MappingForm
          compact
          entityCode={entityCode}
          types={[{ typeKey, typeLabel }]}
          initial={data.mapping}
          canEdit={canEdit}
          onCancel={() => setEditing(false)}
          onSaved={(r) => { setEditing(false); setMsg(r?.message || 'Mapping saved.'); setKey((k) => k + 1); }} />
      )}
    </div>
  );
}

/* ===========================================================================
 * THE OVERVIEW — every record type in the system, in one list.
 * ========================================================================= */
export function RecordsMapping({ canEdit = true, onOpenDisposal, focus }: {
  canEdit?: boolean;
  onOpenDisposal?: () => void;
  /** Where an officer arriving from a record wants to land. See
   *  `publishRecordsMappingOpener` at the top of this file. */
  focus?: RecordsMappingTarget | null;
}) {
  const [data, setData] = useState<any | null>(null);
  const [scope, setScope] = useState<string>('all');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<any | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  /** What the last sentencing pass did, in words, and whether one is running. */
  const [passMsg, setPassMsg] = useState<string | null>(null);
  const [passErr, setPassErr] = useState<string | null>(null);
  const [passing, setPassing] = useState(false);
  const [overviewErr, setOverviewErr] = useState<string | null>(null);
  /** The target this screen has already honoured, so re-rendering does not keep
   *  reopening a drawer the officer has just closed. */
  const landed = useRef<string | null>(null);

  /* Swallowed before, so a refused read painted "Record types not yet mapped: 0"
     over a council that has hundreds. Every figure on this screen comes from
     this one read, so the failure is stated above them. */
  useEffect(() => { setOverviewErr(null); api.typeMappingOverview().then(setData).catch((e: any) => { setData(null); setOverviewErr(String(e?.message || e)); }); }, [key]);
  useEffect(() => { setSel(new Set()); }, [scope]);

  const registers: any[] = data?.registers ?? [];

  /* LANDING ON THE RIGHT ROW, not at the top of a list of fifty.
   *
   * Held until the overview has loaded, because the row to open is in it. A
   * register-level route has no row to open at all: its one decision IS the
   * register default, so that is the form that opens, which is why arriving from
   * a rate assessment is not a scoped-and-empty grid. */
  useEffect(() => {
    if (!focus || !data) return;
    const target = `${focus.entityCode ?? ''}::${focus.typeKey ?? ''}`;
    if (landed.current === target) return;
    landed.current = target;
    const reg = registers.find((r) => r.entityCode === focus.entityCode);
    if (!reg) return;
    setScope(reg.entityCode);
    const row = focus.typeKey ? (reg.types || []).find((t: any) => t.typeKey === focus.typeKey) : null;
    if (row) {
      setEdit({ entityCode: reg.entityCode, types: [{ typeKey: row.typeKey, typeLabel: row.typeLabel }], initial: row.mapping });
    } else if (!focus.typeKey) {
      setEdit({ entityCode: reg.entityCode, types: [{ typeKey: null, typeLabel: reg.pluralLabel }], initial: reg.default });
    }
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [focus, data]);
  const shown = scope === 'all' ? registers : registers.filter((r) => r.entityCode === scope);
  const rows = shown.flatMap((r) => r.types);
  // A stable key for the selection set. Two segments joined by "::" — a
  // separator that cannot occur in either an entity code (lower-case words)
  // or a type code, so two different types can never collide into one tick.
  const rowId = (r: any) => `${r.entityCode}::${r.typeKey}`;
  const selected = rows.filter((r) => sel.has(rowId(r)));
  // A bulk assignment writes ONE mapping to many types, and a mapping belongs to
  // one register. Mixing registers in a selection would be a save that cannot be
  // expressed, so the button says so rather than failing on the way out.
  const selectedEntities = new Set(selected.map((r) => r.entityCode));

  /* ---- TICKING ROWS IS THE GRID'S JOB, NOT THIS SCREEN'S -------------------
   * This register drew its own tick box as the FIRST column, and DataGrid wraps
   * the first visible column in the row-open button that gives a row its
   * accessible name. The two met, and every row shipped a tick box INSIDE a
   * button: `nested-interactive` on 25 nodes and `target-size` on 50, measured
   * by axe in a browser, and the only axe violation in 292 staff screens
   * (WCAG 4.1.2 Name, Role, Value, Level A; 2.5.8 Target Size (Minimum), AA).
   *
   * The grid has owned selection since the EDRMS drop folder needed it, and it
   * puts the tick box in a leading cell of its own, outside the row-open button,
   * with a select-all for the page, a live count and a bulk bar. Asking for it
   * here removes the hand-rolled copy AND the defect, and this register now
   * ticks rows exactly the way Service Requests and the drop folder do. */
  const selection = canEdit ? {
    selected: [...sel],
    onChange: (ids: string[]) => setSel(new Set(ids)),
    idOf: rowId,
    // The same type name occurs in more than one register, so the register is
    // part of the name. Otherwise a page of tick boxes announces the same two
    // words over and over with nothing to tell them apart.
    rowLabel: (r: any) => `${r.typeLabel}, ${r.registerLabel}`,
    noun: 'record type',
    nounPlural: 'record types',
    /* LEFT DEAD DELIBERATELY: this bar's button wants TICKS in the register, from
       one register at a time, and its own `title` says which. Neither half is a
       field, so there is nothing to name and nowhere to put a cursor. */
    bar: () => (
      <button className="lg-btn--ghost"
        title={selectedEntities.size < 2
          ? `Give every ticked record type the same classification in one go.${selected.length ? '' : ' Tick at least one record type in the register first.'}`
          : 'A mapping belongs to one register. Choose types from one register at a time.'}
        disabled={!selected.length || selectedEntities.size > 1}
        onClick={() => setEdit({
          entityCode: selected[0].entityCode,
          types: selected.map((r) => ({ typeKey: r.typeKey, typeLabel: r.typeLabel })),
          initial: null,
        })}>
        {selectedEntities.size > 1
          ? 'Map selected, one register at a time'
          : `Map selected${selected.length ? ` (${selected.length})` : ''}`}
      </button>
    ),
  } : undefined;

  const cols: GridCol[] = [
    { key: 'typeLabel', label: 'Record type',
      render: (r) => (
        <div>
          <b className="lg-text-brand">{r.typeLabel}</b>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            {r.registerLabel}{r.grouping ? ` · ${r.grouping}` : ''}{r.isActive ? '' : ' · inactive'}
          </div>
        </div>
      ),
      value: (r) => r.typeLabel },
    { key: 'records', label: 'Records', align: 'right', width: 90,
      render: (r) => <span className="lg-text-muted">{Number(r.records ?? 0).toLocaleString('en-AU')}</span>,
      value: (r) => Number(r.records ?? 0) },
    { key: 'classification', label: 'Records classification', width: 280,
      render: (r) => {
        if (!r.effective) return <StatusChip label="Not mapped" tone="warning" />;
        if (!r.effective.classificationNumber) {
          return <span className="lg-text-muted">{r.effective.classSetDirectly ? 'Schedule set directly' : 'EDRMS record type only'}</span>;
        }
        return (
          <div>
            <span className="lg-fs-sm lg-fw-700 lg-text-brand lg-records-mapping__mapping-form-text">
              {r.effective.classificationNumber}
            </span>
            <div className="lg-fs-md lg-text-ink lg-mt-1">{r.effective.classificationName}</div>
            {r.inherited && <div className="lg-mt-1"><StatusChip label="From the register default" tone="neutral" /></div>}
          </div>
        );
      },
      value: (r) => (r.effective ? `${r.effective.classificationNumber ?? ''} ${r.effective.classificationName ?? ''}` : 'Not mapped') },
    { key: 'schedule', label: 'Retention schedule',
      render: (r) => {
        const e = r.effective;
        if (!e) {
          return (
            <div className="lg-fs-sm lg-records-mapping__box">
              Falls back to the {r.registerLabel} default
              {r.fallback?.classId
                ? <> — {classRef(r.fallback.authority, r.fallback.classNo)}</>
                : <>, which has no schedule — <b>never sentenced</b></>}
            </div>
          );
        }
        if (!e.classId) return <StatusChip label="No schedule — never sentenced" tone="warning" />;
        return (
          <div>
            <b className="lg-text-ink">{classRef(e.authority, e.classNo)}</b>
            <div className="lg-fs-sm lg-text-muted lg-mt-1">{e.phrase}</div>
          </div>
        );
      },
      value: (r) => (r.effective?.classId ? `${classRef(r.effective.authority, r.effective.classNo)} ${r.effective.phrase}` : 'Not mapped') },
    { key: 'edrmsRecordType', label: 'EDRMS record type', width: 180,
      render: (r) => <span className="lg-text-muted">{r.effective?.edrmsRecordType || '—'}</span>,
      value: (r) => r.effective?.edrmsRecordType || '' },
  ];

  const actions = canEdit ? [
    { label: 'Set mapping', onClick: (r: any) => setEdit({ entityCode: r.entityCode, types: [{ typeKey: r.typeKey, typeLabel: r.typeLabel }], initial: r.mapping }) },
  ] : [];

  const t = data?.totals ?? {};

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Information Management', 'Records Mapping')} />
      <div className="lg-p-5">
        {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
        {overviewErr && <div className="lg-err lg-mb-3" role="alert">The records mapping overview could not be read, so the figures below are all zero rather than the council&rsquo;s own. Nothing here has been checked. {overviewErr}</div>}

        {/* THE NUMBER A RECORDS MANAGER WORKS DOWN TO ZERO, FIRST AND LARGEST. */}
        <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
          <Stat label="Record types not yet mapped" value={t.unmapped ?? 0} tone={t.unmapped ? 'warn' : 'plain'} big />
          <Stat label="Record types mapped" value={t.mapped ?? 0} />
          <Stat label="nothing can sentence" value={t.notResolvable ?? 0} tone={t.notResolvable ? 'warn' : 'plain'} />
          <Stat label="on a mappable record" value={t.onATypedRecord ?? 0} />
        </div>

        <Lead>
          A council decides <b>once</b> that a kind of record belongs somewhere — “a Development Application files at
          450.12.01 and is sentenced under FA450-12.01” — and every DA inherits it for ever, with nobody choosing
          anything. That is the same decision a council with Content Manager fills in to say which record type to
          capture into, so both are set here.
          <br /><br />
          A type with no mapping of its own falls back to its register's default classification, and if that has no
          disposal class the documents are described but <b>never sentenced</b> — counted above, never silently
          skipped.
        </Lead>

        {(t.unmapped ?? 0) > 0 && (
          <div className="lg-mb-3 lg-fs-md lg-records-mapping__type-mapping-panel-card" role="status">
            <b>{Number(t.unmapped).toLocaleString('en-AU')}</b> record type(s) have no mapping. Tick several and use
            <b> Map selected</b> — a council setting this up has fifty request types and should not open fifty screens.
            {onOpenDisposal && (
              <button className="lg-btn--sm lg-ml-2" onClick={onOpenDisposal}>Disposal Authorities</button>
            )}
          </div>
        )}

        {/* =================================================================
            APPLYING THE MAPPING TO WHAT IS ALREADY FILED.

            Saving a mapping does not sentence the documents already on the file
            at the moment it is saved. The catch-up pass does, on the ordinary
            maintenance tick, and until it runs a record says "will inherit it
            once the next records pass runs". That is the honest report and it
            made the missing control obvious: a records officer who has just
            spent an afternoon mapping had no way anywhere in LGERP to apply
            their own work, and had to wait for a tick they cannot see.

            `POST /api/disposal/sentence/pass` had existed the whole time with no
            caller. It runs the pass IN the request and answers with a count,
            which is what makes it the right one here: the queued pass
            (`sentence/bulk`) comes back before anything has been sentenced, and
            on a single-machine install whose worker somebody stopped it never
            happens at all.

            Here, and not on the record, because this is the screen the work was
            done on and the pass is council-wide: a button on one rate assessment
            that quietly sentenced four hundred thousand documents would be a
            control whose name did not describe what it did. A record's own
            panel now links to this screen, so it is one click away from there.

            `admin.config`, which is what the route requires. An officer without
            it sees the sentence and no button, rather than a button that answers
            403.
            ================================================================= */}
        {canEdit && (
          <div className="lg-mb-3 lg-records-mapping__card">
            <Lead>
              A mapping saved here is applied to documents already filed by the records pass, which otherwise runs on
              its own in the background. Run it now if you have just finished mapping and want to see it take.
            </Lead>
            <button type="button" className="lg-btn--ghost" disabled={passing}
              onClick={async () => {
                setPassing(true); setPassMsg(null); setPassErr(null);
                try {
                  const r = await api.runSentencingPass();
                  const n = Number(r?.sentenced ?? 0);
                  const batch = Number(r?.batch ?? 0);
                  setPassMsg(n === 0
                    ? 'Nothing needed sentencing. Every described document already carries a class, or is waiting on a '
                      + 'mapping that names no disposal class, which the counts above are what to work down.'
                    /* HOW MANY, AND WHETHER THAT WAS ALL OF THEM. A pass
                       sentences at most one batch, so "500 sentenced" on a
                       holding of four hundred thousand is a start and not a
                       finish. Saying "done" there would be the screen telling a
                       council it had finished when it had not. */
                    : n >= batch
                      ? `${n.toLocaleString('en-AU')} document(s) sentenced, which is as many as one pass does. `
                        + 'Run it again to carry on, or leave the rest to the background pass.'
                      : `${n.toLocaleString('en-AU')} document(s) sentenced. Nothing else was waiting.`);
                  setKey((k) => k + 1);
                } catch (e: any) { setPassErr(e?.message || String(e)); }
                finally { setPassing(false); }
              }}>
              {passing ? 'Running the records pass…' : 'Run the records pass now'}
            </button>
            {/* Always in the document rather than appearing with its first
                message: a live region inserted at the same moment as its text is
                one several screen readers never announce. */}
            <div role="status" aria-live="polite">
              {passMsg && <div className="lg-fs-md lg-text-ink lg-mt-2 lg-records-mapping__text">{passMsg}</div>}
            </div>
            {passErr && (
              <div className="lg-mt-2 lg-fs-md lg-records-mapping__type-mapping-panel-card" role="alert">
                The records pass did not run: {passErr} Nothing has been sentenced, so nothing has been changed. Try
                again, and tell whoever looks after this install if it keeps failing.
              </div>
            )}
          </div>
        )}

        {/* The register selector lives in the GRID'S OWN toolbar, beside the bulk
            action — not in a band of its own above the header row. It is a SCOPE
            control (it changes which register is listed), which is the same thing
            Permits, Fees and Contributions do; the grid's filter row remains the
            only search on this screen, and there is no second bar and no rule
            above it. */}
        <DataGrid gridId="records_mapping" columns={cols} rows={rows} actions={actions} selection={selection} error={overviewErr}
          onRowClick={canEdit ? (r) => setEdit({ entityCode: r.entityCode, types: [{ typeKey: r.typeKey, typeLabel: r.typeLabel }], initial: r.mapping }) : undefined}
          toolbarExtra={(
            <>
              <label className="lg-fs-sm lg-fw-600 lg-text-muted" htmlFor="rm-scope">Register</label>
              <select id="rm-scope" className="lg-input lg-mb-0 lg-records-mapping__select" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="all">All record types ({registers.reduce((n, r) => n + r.types.length, 0)})</option>
                {registers.map((r) => (
                  <option key={r.entityCode} value={r.entityCode}>{r.pluralLabel} ({r.types.length}{r.unmapped ? `, ${r.unmapped} unmapped` : ''})</option>
                ))}
              </select>
            </>
          )}
          empty={emptyState('No record types to map yet.',
            'A mapping connects a record type to its classification, its retention schedule and its EDRMS record type; until a type is mapped, records of that type are never sentenced. '
            + 'Service request types, planning application types and permit types appear here as you configure them in their own modules.')} />

        {/* The register defaults, as a plain summary rather than a second grid —
            so the register above stays the only thing with a filter row. */}
        {registers.length > 0 && (
          <div className="lg-mt-5">
            <div className="lg-group-head">What an unmapped type falls back to</div>
            <div className="lg-flex lg-wrap lg-gap-2">
              {registers.map((r) => (
                <div key={r.entityCode} className="lg-records-mapping__card-2 lg-records-mapping__div-i2">
                  <div className="lg-fs-md lg-fw-700 lg-text-ink">{r.pluralLabel}</div>
                  <div className="lg-fs-sm lg-text-muted lg-mt-1">
                    Configured at {r.configuredAt}
                  </div>
                  {/* A REPORT TO COUNCIL IS THE ONE REGISTER HERE WHERE MAPPING IS
                      HALF THE WORK, and saying so on this card is the difference
                      between a records manager finishing and believing they have.

                      Its types are the BODIES a report can be tabled at, and which
                      body a given committee IS comes off property.committee on the
                      governance register, not from here. A council can map every row
                      above and still sentence nothing, because each of its committees
                      says "composition not recorded" and resolves to no body at all.
                      The unmapped count cannot report that — those documents have no
                      type to be unmapped AGAINST — so the gap surfaces as documents
                      that resolve to nothing, and is named here in words. */}
                  {r.entityCode === 'gov_report_body_type' && (
                    <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-records-mapping__text-2">
                      Mapping these is half the work. Which body a committee <b>is</b> depends on whether every member
                      of it is a councillor, and that is recorded on the committee itself; until it is, that
                      committee&rsquo;s reports resolve to no body at all and are never sentenced.
                    </div>
                  )}
                  <div className="lg-fs-sm lg-text-muted lg-mt-1">
                    {r.default
                      ? <>Register default mapping: <b>{r.default.classificationNumber ?? classRef(r.default.authority, r.default.classNo)}</b></>
                      : r.fallback?.classId
                        ? <>Classification map: <b>{classRef(r.fallback.authority, r.fallback.classNo)}</b></>
                        : <span className="lg-records-mapping__box">Nothing to fall back to — unmapped types are never sentenced</span>}
                  </div>
                  {/* THE ONE DECISION A REGISTER WITH NO RECORD TYPES HAS, and
                      until now the only screen that could make it was the
                      cutover wizard's Records step. A rate assessment, a
                      customer file and a personnel file have no type to hang a
                      mapping on, so the grid above has no row for them at all:
                      a records manager who never ran the wizard could read this
                      card, see that nothing is mapped, and have nowhere on this
                      screen to fix it. It is the same MappingForm, saving
                      through the same endpoint, with the register's own
                      `type_key IS NULL` row as its target. */}
                  {canEdit && (
                    <div className="lg-mt-2">
                      <button type="button" className="lg-p-0 lg-pointer lg-text-brand lg-fs-sm lg-fw-600 lg-records-mapping__mapping-form-button"
                        onClick={() => setEdit({
                          entityCode: r.entityCode,
                          types: [{ typeKey: null, typeLabel: r.pluralLabel }],
                          initial: r.default,
                        })}>
                        {r.default ? 'Change the register default' : 'Set the register default'}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="lg-fs-sm lg-text-muted lg-mt-4 lg-records-mapping__text-3">
          A mapping set here decides how long the council keeps every record of that type. Changing one re-sentences
          the documents already filed — and says how many, and refuses to shorten any retention, before it does.
        </div>
      </div>

      {edit && (
        <Drawer width={620}
          title={edit.types.length > 1 ? `Map ${edit.types.length} record types` : `Records mapping — ${edit.types[0].typeLabel}`}
          subtitle={edit.types.length > 1 ? edit.types.map((x: any) => x.typeLabel).join(', ') : undefined}
          onClose={() => setEdit(null)}>
          <MappingForm
            entityCode={edit.entityCode}
            types={edit.types}
            initial={edit.initial}
            canEdit={canEdit}
            onCancel={() => setEdit(null)}
            onSaved={(r) => { setEdit(null); setSel(new Set()); setMsg(r?.message || 'Mapping saved.'); setKey((k) => k + 1); }} />
        </Drawer>
      )}
    </div>
  );
}

function Stat({ label, value, tone = 'plain', big }: { label: string; value: number; tone?: 'plain' | 'warn'; big?: boolean }) {
  return (
    <div>
      <div className={`lg-fw-700 ${(big) ? 'lg-records-mapping__div-i3--v1a' : 'lg-records-mapping__div-i3--v1b'} ${(tone === 'warn') ? 'lg-records-mapping__div-i3--v2a' : 'lg-records-mapping__div-i3--v2b'}`}>
        {Number(value ?? 0).toLocaleString('en-AU')}
      </div>
      <div className="lg-fs-sm lg-text-muted lg-fw-600">{label}</div>
    </div>
  );
}
