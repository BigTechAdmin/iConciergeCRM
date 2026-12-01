import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, useFlash, StatusChip, type StatusTone } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { ScreenTabs, Lead } from './ScreenTabs';
import { DataGrid, GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { LoadAuthorityDrawer } from './AuthorityLoad';
/* THE PRODUCT'S OWN DIALOG. Deleting an authority and retiring a class used to
 * ask through `window.confirm` — an unstyled browser strip, announced to a
 * screen reader as one undifferentiated run of text, on the two controls that
 * decide whether a class can authorise anything. See Dialog.tsx. */
import { useConfirm, RequiredMark, useDialogForm } from './Dialog';
/* RECORDING THE DECISION THIS TAB EXISTS TO COLLECT. Shared with the due list,
 * because "a records officer decided this may be destroyed from a date" is one
 * act however you reached it. See RecordTriggerDate.tsx. */
import { ReviewDecisionDialog, TriggerTarget } from './RecordTriggerDate';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';

/* =============================================================================
 * Administration → Disposal Authorities.
 *
 * ---- What this screen is for -----------------------------------------------
 *
 * Most NSW councils run an EDRMS. This exists for the ones that do not — and a
 * council without an EDRMS has every obligation under the State Records Act 1998
 * that a council with one has, with nowhere else to discharge it. For them LGERP
 * IS the recordkeeping system, and a recordkeeping system that cannot sentence a
 * record and dispose of it lawfully is a filing cabinet with good labels.
 *
 * ---- The one thing this screen must never do -------------------------------
 *
 * LGERP ships the TEN published NSW State Archives authorities WITH ALL 1,491 OF
 * THEIR CLASSES — transcribed verbatim from the exports State Archives issue,
 * never typed. A retention period typed in from memory that comes out one year
 * short is an unlawful destruction the system actively assured somebody was fine,
 * and destroyed is destroyed.
 *
 * What has not changed is the state that BLOCKS. An authority whose classes are
 * not loaded — a council's own authority, or one whose export was refused —
 * cannot authorise anything, and until it is loaded this screen says, in words,
 * at the top, in the place people actually look, that disposal is blocked and
 * why.
 *
 * A blocked state that is explained is a design decision. A blocked state that
 * is silent is a bug report.
 *
 * ---- Chrome -----------------------------------------------------------------
 * The standard register: DataGrid's own filter row IS the search, one band, one
 * hairline, nothing above the header row and no second search box. The four
 * views are a segmented control, so exactly one grid — and therefore exactly one
 * filter row — is on screen at a time. Colour comes from the brand tokens.
 * ===========================================================================*/

type Tab = 'authorities' | 'classes' | 'resentence' | 'review';

/* FOUR WORDS, USED PRECISELY, HERE AND EVERYWHERE ELSE.
 *
 *   AUTHORITY   the legal instrument — FA450, GA28.
 *   CLASS       one numbered entry in an authority's retention schedule, which
 *               carries a disposal action, a period and a trigger. Not a
 *               "classification": that is where a record FILES, and it is on
 *               Administration → Records Mapping.
 *   SENTENCE    what a class does to one record — the class, the date its
 *               period runs from and the date it falls due.
 *   RESENTENCE  moving records from one class to another, which is what
 *               happens when an authority is superseded.
 *
 * The tabs are labelled in those terms rather than in shorter ones, because
 * "Classes" on its own is the word this product also uses for a classification
 * and a records officer reading the two screens side by side has no way to tell
 * which is which. */
const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'authorities', label: 'Authorities' },
  { key: 'classes', label: 'Disposal classes' },
  { key: 'resentence', label: 'Resentencing' },
  { key: 'review', label: 'Awaiting a review decision' },
];

/* THE SIX TONE NAMES THIS SCREEN USED, IN THE KIT'S VOCABULARY.
 *
 * What was here was a `chip(tone)` builder returning CSS: radius 10, 11px, and
 * its own amber, its own red, its own grey and a 1px border of each — one of ten
 * near-identical copies across the records screens, and between them a third of
 * the nine ambers and nine reds the census counted. The tone NAMES were already
 * the right idea, so they are all that is left: every call site keeps whatever
 * conditional it had and the shared chip decides how it is painted.
 */
const TONE_OF: Record<string, StatusTone> = {
  brand: 'progress', plain: 'neutral', warn: 'warning', bad: 'bad', stop: 'bad',
  off: 'neutral', good: 'good',
};
const toneOf = (t: string | null | undefined): StatusTone => TONE_OF[String(t)] || 'neutral';

/* THE TONE OF EACH CLASS-LIST STATE. The WORDS come from the server
 * (`loadState.label`, disposal.vocabulary.ts) — only the colour is decided here.
 *
 * 'Partly loaded' read as a caveat on a working authority. It is not one: rows
 * of the class list were REFUSED, and a half-loaded legal instrument blocks
 * disposal exactly as an unloaded one does. Two places wording that is how one
 * of them ends up saying "mostly fine", so there is one, and it is the one the
 * API refuses a disposal with. */
const LOAD_STATE: Record<string, { label: string; tone: 'brand' | 'warn' | 'stop' }> = {
  loaded: { label: 'Classes loaded', tone: 'brand' },
  partial: { label: 'Partly loaded — disposal blocked', tone: 'stop' },
  not_loaded: { label: 'No classes — disposal blocked', tone: 'stop' },
};

const CHANGE_LABEL: Record<string, string> = {
  same: 'Same period',
  longer: 'Kept longer',
  shorter: 'Kept for LESS time',
  not_comparable: 'Cannot be compared',
  no_successor: 'No successor',
};

const OUTCOME_LABEL: Record<string, string> = {
  apply: 'Will be applied',
  confirm: 'Needs your confirmation',
  no_successor: 'Left alone — no successor',
  successor_not_loaded: 'Left alone — new class not loaded',
};

export function DisposalAuthorities({ canEdit = true, canRecordDates = false, onOpenSetup }: {
  canEdit?: boolean;
  /** `disposal.edit`. Recording the review decision on the tab below. A
   *  separate question from `canEdit` (`admin.config`): deciding that one
   *  record's reference use has ceased is records work, not configuration. */
  canRecordDates?: boolean;
  onOpenSetup?: () => void;
}) {
  /* One hook per press: the authority drawer and the class drawer are two forms
     with two different required fields, and only one of them is ever open. */
  const authForm = useDialogForm();
  const classForm = useDialogForm();
  const [data, setData] = useState<any | null>(null);
  const [tab, setTab] = useState<Tab>('authorities');
  const [classes, setClasses] = useState<any[]>([]);
  const [review, setReview] = useState<any | null>(null);
  /** The record whose review decision is being recorded. */
  const [deciding, setDeciding] = useState<TriggerTarget | null>(null);
  const [mapRows, setMapRows] = useState<any[]>([]);
  const [preview, setPreview] = useState<any | null>(null);
  const [from, setFrom] = useState<string>('');
  const [confirmShorter, setConfirmShorter] = useState(false);
  const [editAuthority, setEditAuthority] = useState<any | null>(null);
  const [editClass, setEditClass] = useState<any | null>(null);
  const [loadOpen, setLoadOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /* The confirmation is the shared one now: one duration for the whole product,
     cleared when the screen unmounts. This screen used to hold its own `msg`
     state and its own timer, which was one of the nine different lengths of
     time the product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [err, setErr] = useState<string | null>(null);
  /* THE RULE THE CLASS BEING EDITED WOULD CARRY, AS A SENTENCE.
   *
   * Asked of the server as it is typed, rather than composed here. There is
   * exactly one composer of a retention sentence in this product
   * (disposal.vocabulary.ts) and a second one living in the staff app would
   * eventually render a two-leg class as one of its legs — a due date up to
   * eighteen years early, on the screen whose whole job is to be checked against
   * a legal instrument. */
  const [draftRule, setDraftRule] = useState<any | null>(null);
  /* An edit that SHORTENS a retention is refused until it is confirmed, by the
   * same arithmetic a resentence is. This carries the refusal the server gave
   * and the operator's acceptance of it. */
  const [shorten, setShorten] = useState<{ message: string; accepted: boolean } | null>(null);

  /* NONE OF THESE COULD REPORT A FAILURE, on the screen that decides how long
     a council must keep a record and when it may destroy one.
     `.catch(() => setClasses([]))` drew an empty class list, which reads as an
     authority with no classes loaded rather than as a list nobody could read;
     `setReview(null)` drew an empty review list, which says no record is
     awaiting a disposal decision. Both are the opposite of the truth, and both
     are what a records manager answers an audit with. Errors go to the screen's
     own `err` banner, which is already announced. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.disposalPosition().then((d) => { setData(d); setLoadErr(null); })
    .catch((e: any) => { setData(null); setLoadErr(e?.message || String(e)); });
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (tab === 'classes') api.disposalClasses().then((c) => { setClasses(c); setLoadErr(null); }).catch((e: any) => { setClasses([]); setLoadErr(e?.message || String(e)); });
    if (tab === 'review') api.disposalReview().then((r) => { setReview(r); setLoadErr(null); }).catch((e: any) => { setReview(null); setLoadErr(e?.message || String(e)); });
    if (tab === 'resentence') api.disposalClassMap().then((r) => { setMapRows(r); setLoadErr(null); }).catch((e: any) => { setMapRows([]); setLoadErr(e?.message || String(e)); });
  }, [tab]);

  // The superseded authority is the one a council resentences FROM, so it is the
  // sensible default — but it is still a choice, because a council amalgamating
  // may be moving off an authority of its own.
  useEffect(() => {
    if (from || !data?.authorities?.length) return;
    const superseded = data.authorities.find((a: any) => a.status === 'superseded');
    setFrom((superseded ?? data.authorities[0]).number);
  }, [data]);

  const flash = (m: string) => { setErr(null); setFlash(m); };
  const fail = (m: string) => { setFlash(null); setErr(m); };
  /* `ask(...)` answers null on a cancel, so each call site below keeps the shape
     its `confirm` had and every consequence sentence stays in the code that
     acts on the answer. */
  const { ask, node: confirmNode } = useConfirm();
  const run = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true);
    try { const r = await fn(); flash(ok(r)); load(); return r; }
    catch (e: any) { fail(e.message || String(e)); return null; }
    finally { setBusy(false); }
  };

  const authorities: any[] = data?.authorities ?? [];
  const triggers: any[] = data?.triggers ?? [];
  const actions: any[] = data?.actions ?? [];
  const counts = data?.counts ?? {};
  const blockers: any[] = data?.blockers ?? [];

  const refreshClasses = () => api.disposalClasses().then((c) => { setClasses(c); setLoadErr(null); }).catch((e: any) => { setClasses([]); setLoadErr(e?.message || String(e)); });

  /* --------------------------------------------------------------------------
   * THE CLASS EDITOR'S PERIODS.
   *
   * A class's periods live on its TRIGGERS — one row per date it runs from —
   * and a class may have two or three. A class loaded before that was modelled
   * (or one being created) has none, so the form opens on a single blank row
   * seeded from the legacy period and trigger. What is SENT back is the whole
   * set: the server replaces the class's triggers with exactly these, and
   * refuses a single-period save against a class that has several rather than
   * dropping the ones the form could not show.
   *
   * A row with no period at all contributes NO trigger. That is deliberate:
   * blank means "the authority gives no period" (a review class), while zero
   * means "destroy on the date itself", which some classes really do say, and
   * turning the first into the second is a destruction years early.
   * ----------------------------------------------------------------------- */
  const legRows: any[] = (Array.isArray(editClass?.triggers) && editClass.triggers.length)
    ? editClass.triggers
    : [{ years: editClass?.retentionYears ?? '', months: '', field: editClass?.triggerCode ?? '', name: '' }];

  const setLeg = (i: number, patch: any) =>
    setEditClass({ ...editClass, triggers: legRows.map((t: any, j: number) => (j === i ? { ...t, ...patch } : t)) });

  const classPayload = (ec: any) => {
    const rows: any[] = (Array.isArray(ec?.triggers) && ec.triggers.length)
      ? ec.triggers
      : [{ years: ec?.retentionYears ?? '', months: '', field: ec?.triggerCode ?? '', name: '' }];
    const has = (v: any) => v !== '' && v != null;
    const legs = rows
      .filter((r) => r.field && (has(r.years) || has(r.months)))
      .map((r) => ({ years: Number(r.years || 0), months: Number(r.months || 0), field: r.field, name: r.name || null }));
    return {
      ...ec,
      triggers: legs,
      // Still sent, because the class itself carries a trigger code and the
      // review classes that have no period at all are described by it.
      triggerCode: rows[0]?.field || ec?.triggerCode || '',
      // A class that runs from SEVERAL dates has no single retention period, and
      // the server refuses one rather than guessing which leg it meant. Left off
      // the request entirely (undefined is dropped by JSON) so the legs above are
      // the only thing saying how long anything is kept.
      retentionYears: legs.length > 1 ? undefined : (legs.length ? legs[0].years : null),
    };
  };

  /* Ask the server what the class WOULD say, whenever the rule part of the form
   * changes. Debounced, and it writes nothing: it is the same phrase builder the
   * saved class is described with, applied to the draft. See `draftRule`. */
  useEffect(() => {
    if (!editClass) { setDraftRule(null); return; }
    const t = setTimeout(() => {
      /* DELIBERATE: this is the live preview of what the class WOULD say. When
         it cannot be produced no sentence is shown, which is the honest state —
         showing the previous draft's phrase beside a changed rule would state a
         retention the class does not have. The saved class is described by the
         same builder on the server, so nothing is lost on save. */
      api.describeDisposalClass(classPayload(editClass)).then(setDraftRule).catch(() => setDraftRule(null));
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editClass?.id, editClass?.disposalAction, editClass?.requiresReview, editClass?.useEarliest,
      editClass?.retentionYears, JSON.stringify(editClass?.triggers ?? null)]);

  // ---- Authorities ---------------------------------------------------------
  const authorityCols: GridCol[] = [
    { key: 'number', label: 'Authority', width: 120,
      render: (r) => <b className="lg-text-brand">{r.number}</b> },
    /* WHAT IT IS, WHO ISSUED IT, AND WHEN IT WAS APPROVED — on the row, because
       an authority a council cannot identify is an authority they cannot check a
       destruction certificate against. `in force from` is the authority's own
       date, not the day somebody loaded it. */
    { key: 'title', label: 'Title',
      render: (r) => (
        <div>
          <span>{r.title}</span>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            {r.issuer}
            {r.approvedOn ? ` · approved ${fmtDate(r.approvedOn)}` : ''}
            {r.inForceFrom || r.activeFrom ? ` · in force from ${fmtDate(r.inForceFrom || r.activeFrom)}` : ''}
            {r.kind === 'council' ? " · this council's own authority" : r.kind === 'general' ? ' · general authority' : ' · functional authority'}
          </div>
          {/* The state as one sentence, composed on the server so that both
              halves of the product describe a half-loaded authority the same
              way. See disposal.vocabulary.ts. */}
          {r.stateSentence && (
            <div className={`lg-fs-sm lg-mt-1 lg-disposal-authorities__box ${(r.blocksDisposal) ? 'lg-disposal-authorities__div-i1--v1a' : 'lg-disposal-authorities__div-i1--v1b'}`}>
              {r.stateSentence}
            </div>
          )}
        </div>
      ),
      value: (r) => `${r.title} ${r.issuer} ${r.stateSentence || ''}` },
    { key: 'status', label: 'Status', width: 140,
      render: (r) => (r.status === 'in_force'
        ? <StatusChip label="In force" tone="progress" />
        : <StatusChip label={<>{r.status === 'superseded' ? `Superseded${r.supersededBy ? ` by ${r.supersededBy}` : ''}` : r.status}</>} tone="neutral" />),
      value: (r) => r.status },
    { key: 'classLoadState', label: 'Class list', width: 240,
      render: (r) => {
        const s = LOAD_STATE[r.classLoadState] ?? { label: r.classLoadState, tone: 'off' as const };
        return (
          <div>
            <StatusChip label={r.loadState?.label ?? s.label} tone={toneOf(s.tone)} title={r.loadState?.description} />
            <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-disposal-authorities__box">
              {Number(r.classCount ?? 0).toLocaleString('en-AU')} class{r.classCount === 1 ? '' : 'es'}
              {/* An override of a legal instrument is a thing an auditor asks
                  about. It belongs on the row, not somewhere a person has to go
                  and count class by class. */}
              {r.councilEdited ? `, ${Number(r.councilEdited).toLocaleString('en-AU')} corrected here` : ''}
              {r.classificationCount
                ? ` · ${Number(r.classificationCount).toLocaleString('en-AU')} filing place${r.classificationCount === 1 ? '' : 's'}`
                : ' · no classification scheme loaded'}
              {r.classesLoadedAt ? ` · loaded ${fmtDate(r.classesLoadedAt)}${r.classesLoadedBy ? ` by ${r.classesLoadedBy}` : ''}` : ''}
            </div>
            {/* A filing place pointing at a class that is not here sentences
                nothing at all — an officer files there and no retention period
                follows. Said on the row rather than discovered later. */}
            {!!r.classificationUnresolved && (
              <div className="lg-fs-sm lg-mt-1 lg-disposal-authorities__box-2">
                {Number(r.classificationUnresolved).toLocaleString('en-AU')} filing place(s) name a class that is not
                loaded, so filing a record there sentences nothing.
              </div>
            )}
          </div>
        );
      },
      value: (r) => (LOAD_STATE[r.classLoadState]?.label ?? r.classLoadState) },
    { key: 'sentencedRecords', label: 'Records sentenced', width: 140, align: 'right',
      render: (r) => <span>{Number(r.sentencedRecords ?? 0).toLocaleString('en-AU')}</span> },
  ];

  const authorityActions = canEdit ? [
    { label: 'Edit', onClick: (r: any) => setEditAuthority({ ...r }) },
    { label: 'View classes', onClick: (r: any) => { setTab('classes'); api.disposalClasses(r.id).then((c) => { setClasses(c); setLoadErr(null); }).catch((e: any) => { setClasses([]); setLoadErr(e?.message || String(e)); }); } },
    { label: 'Delete', danger: true, hide: (r: any) => r.isShipped,
      onClick: (r: any) => {
        /* THE CONSEQUENCE, BEFORE THE CLICK. "Delete the authority FA450?" says
           what the button is called, not what happens: an authority carries its
           whole class list, and every mapping and rule pointing at one of those
           classes stops pointing at anything. The server refuses while records
           are sentenced under it — that is the protection — but a records
           officer is entitled to know what they are about to lose BEFORE the
           refusal, not from it. */
        void (async () => {
          if (await ask({
            title: `Delete the authority ${r.number}?`,
            consequence:
              `Its ${Number(r.classCount ?? 0).toLocaleString('en-AU')} class(es) go with it, and any records mapping or outcome rule `
              + `pointing at one of them will stop pointing at anything — those documents are then described but never sentenced.\n\n`
              + `This cannot be undone; the authority would have to be loaded again from its published file. If ${r.number} is simply not `
              + `relevant to this council, set its status to Withdrawn instead — that keeps the record of the decision.\n\n`
              + `Records already sentenced under it are protected: the deletion is refused while any exist.`,
            confirmLabel: `Delete ${r.number}`, danger: true,
          }) === null) return;
          void run(() => api.deleteDisposalAuthority(r.id), (x) => (x?.ok ? 'Authority deleted.' : x?.message || 'That authority could not be deleted.'));
        })();
      } },
  ] : [];

  // ---- Classes -------------------------------------------------------------
  const classCols: GridCol[] = [
    { key: 'authorityNumber', label: 'Authority', width: 100,
      render: (r) => <span className="lg-text-muted lg-fw-600">{r.authorityNumber}</span> },
    { key: 'classNo', label: 'Class', width: 110,
      render: (r) => <b className="lg-text-brand">{r.classNo}</b> },
    { key: 'description', label: 'What it covers',
      render: (r) => (
        <div>
          <span>{r.description || <span className="lg-empty">No description</span>}</span>
          {(r.functionName || r.activityName) && (
            <div className="lg-fs-sm lg-text-muted lg-mt-1">
              {[r.functionName, r.activityName].filter(Boolean).join(' › ')}
            </div>
          )}
        </div>
      ) },
    // The sentence a records officer checks against the published authority. The
    // authority's own wording sits under it, so the two can be compared without
    // opening anything.
    //
    // A CLASS THAT RUNS FROM TWO DATES READS AS TWO DATES. 36 of the 1,048
    // classes in the ten published authorities carry two or three triggers and
    // the LONGEST governs — and they are the child, patient and care-recipient
    // classes. Showing one leg of one of those is not a shorter description; it
    // is a retention period up to eighteen years short, on the screen a council
    // checks its authority against.
    { key: 'phrase', label: 'What happens, and when', width: 340,
      render: (r) => (
        <div>
          <span className="lg-fw-600">{r.phrase}</span>
          {(r.triggers ?? []).length > 1 && (
            <div className="lg-mt-1">
              <StatusChip label={<>{r.triggers.length} triggers · {r.useEarliest ? 'earliest' : 'whichever is later'}</>} tone="warning" />
              <ul className="lg-p-0 lg-fs-sm lg-text-muted lg-disposal-authorities__list">
                {(r.legs ?? []).map((t: any) => (
                  <li key={t.seq}>{t.text}</li>
                ))}
              </ul>
            </div>
          )}
          {r.isHeading && <div className="lg-mt-1"><StatusChip label="Heading — nothing is sentenced to it" tone="neutral" /></div>}
          {/* AN OVERRIDE OF A LEGAL INSTRUMENT, SHOWN AS ONE. Where the council
              has changed what the authority said, both sentences are on the row:
              an amendment nobody can see is an amendment nobody can check, and at
              audit "we corrected that" and "it arrived wrong" are not the same
              answer. */}
          {r.shippedPhrase && (
            <div className="lg-fs-sm lg-mt-1 lg-disposal-authorities__box-3">
              The authority says: {r.shippedPhrase}
            </div>
          )}
          {r.retentionNote && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-italic">“{r.retentionNote}”</div>}
        </div>
      ) },
    { key: 'requiresReview', label: 'Review', width: 100,
      render: (r) => (r.requiresReview
        ? <StatusChip label="By a person" tone="warning" />
        : <span className="lg-text-muted">—</span>),
      value: (r) => (r.requiresReview ? 'By a person' : '') },
    { key: 'recordCount', label: 'Records', width: 100, align: 'right',
      render: (r) => <span>{Number(r.recordCount ?? 0).toLocaleString('en-AU')}</span> },
    { key: 'councilEdited', label: 'Source', width: 150,
      render: (r) => (
        <div>
          <StatusChip label={r.councilEdited ? 'Edited here' : 'From the load'} tone={toneOf(r.councilEdited ? 'warn' : 'off')} />
          {/* WHO OVERRODE THE AUTHORITY, AND WHEN. */}
          {r.councilEdited && (r.editedBy || r.editedAt) && (
            <div className="lg-fs-xs lg-text-muted lg-mt-1 lg-disposal-authorities__box-4">
              {r.editedBy ? `by ${r.editedBy}` : ''}{r.editedAt ? ` ${fmtDate(r.editedAt)}` : ''}
            </div>
          )}
        </div>
      ),
      value: (r) => (r.councilEdited ? `Edited here ${r.editedBy || ''}` : 'From the load') },
  ];

  const classActions = canEdit ? [
    { label: 'Edit', onClick: (r: any) => setEditClass({ ...r }) },
    { label: 'Retire', danger: true,
      onClick: (r: any) => {
        /* THE CONSEQUENCE, BEFORE THE CLICK — and it is not the obvious one.
           Retiring a class does not only stop new records being sentenced to
           it. Every record ALREADY sentenced under it stops being disposable:
           the candidate query reports them as "Class switched off", because
           nothing authorises destroying a record under a class the council has
           withdrawn. That is the right behaviour and it is invisible from this
           button unless it is said here. */
        void (async () => {
          if (await ask({
            title: `Retire disposal class ${r.authorityNumber} ${r.classNo}?`,
            consequence:
              `${Number(r.recordCount ?? 0).toLocaleString('en-AU')} record(s) are sentenced under it. They are NOT re-sentenced and `
              + `nothing is destroyed — but none of them can be disposed of while the class is switched off. They appear on the due list `
              + `as “Class switched off” until you switch it back on or resentence them onto the class that replaced it.\n\n`
              + `The class is switched off rather than deleted where records point at it, so they can still say what authorised them. `
              + `This is reversible.`,
            confirmLabel: 'Retire the class', danger: true,
          }) === null) return;
          void run(async () => { const x = await api.deleteDisposalClass(r.id); await refreshClasses(); return x; },
            (x) => x?.message || 'Class retired.');
        })();
      } },
  ] : [];

  // ---- Resentence preview --------------------------------------------------
  const previewCols: GridCol[] = [
    { key: 'fromClassNo', label: 'Old class', width: 120, render: (r) => <b className="lg-text-brand">{r.fromClassNo}</b> },
    { key: 'fromDescription', label: 'What it covers',
      render: (r) => (
        <div>
          <span>{r.fromDescription || <span className="lg-empty">No description</span>}</span>
          {/* BOTH RULES, IN FULL. "7 years" against "25 years" is not a
              comparison when the two run from different dates, and the classes
              that run from two dates are the ones about children and patients.
              A records manager confirming a shortening is confirming these two
              sentences, so both are on the row. */}
          {r.fromPhrase && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-disposal-authorities__box">Now: {r.fromPhrase}</div>}
          {r.toPhrase && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-disposal-authorities__box">Would be: {r.toPhrase}</div>}
        </div>
      ),
      value: (r) => `${r.fromDescription || ''} ${r.fromPhrase || ''} ${r.toPhrase || ''}` },
    { key: 'toClassNo', label: 'New class', width: 120,
      render: (r) => (r.toClassNo ? <span>{r.toClassNo}</span> : <StatusChip label="None" tone="warning" />),
      value: (r) => r.toClassNo || 'None' },
    { key: 'retentionChange', label: 'Retention', width: 170,
      render: (r) => {
        const t = r.retentionChange === 'shorter' ? 'stop'
          : r.retentionChange === 'not_comparable' || r.retentionChange === 'no_successor' ? 'warn'
          : r.retentionChange === 'longer' ? 'brand' : 'off';
        return <StatusChip label={CHANGE_LABEL[r.retentionChange] ?? 'Not compared'} tone={toneOf(t as any)} />;
      },
      value: (r) => CHANGE_LABEL[r.retentionChange] ?? 'Not compared' },
    { key: 'records', label: 'Records', width: 100, align: 'right',
      render: (r) => <span>{Number(r.records ?? 0).toLocaleString('en-AU')}</span> },
    { key: 'outcome', label: 'What will happen', width: 420,
      render: (r) => (
        <div>
          <StatusChip label={OUTCOME_LABEL[r.outcome] ?? r.outcome} tone={toneOf(r.outcome === 'apply' ? 'brand' : r.outcome === 'confirm' ? 'stop' : 'warn')} />
          <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-disposal-authorities__box">{r.reason}</div>
        </div>
      ),
      value: (r) => OUTCOME_LABEL[r.outcome] ?? r.outcome },
  ];

  const reviewCols: GridCol[] = [
    { key: 'title', label: 'Record', render: (r) => (
      <div>
        <span>{r.title}</span>
        <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.externalContainer || r.registerCode}</div>
      </div>
    ) },
    { key: 'classNo', label: 'Class', width: 140,
      render: (r) => <span><b className="lg-text-brand">{r.authorityNumber}</b> {r.classNo}</span>,
      value: (r) => `${r.authorityNumber} ${r.classNo}` },
    { key: 'phrase', label: 'What the class says', width: 320 },
    { key: 'registeredAt', label: 'Registered', width: 130,
      render: (r) => <span>{fmtDate(r.registeredAt)}</span>,
      value: (r) => (r.registeredAt ? String(r.registeredAt).slice(0, 10) : '') },
    /* THE DECISION, WHERE ONE HAS BEEN MADE. This list used to be four columns
       with no fifth answer possible: every row said "waiting on a person" and
       nothing on the screen let a person be that person. A row that HAS been
       decided has to read differently from one that has not, or the list is
       still a list of things nobody can finish. */
    { key: 'reviewDecisionDueOn', label: 'Decision', width: 230,
      render: (r) => (r.reviewDecisionApplies
        ? <div>
            <StatusChip label={<>Due {fmtDate(r.reviewDecisionDueOn)}</>} tone="progress" />
            <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-disposal-authorities__box">
              {r.reviewDecisionBy ? `${r.reviewDecisionBy} · ` : ''}{r.reviewDecisionReason}
            </div>
          </div>
        : <span className="lg-text-muted lg-italic">Nobody has decided yet</span>),
      value: (r) => (r.reviewDecisionApplies ? String(r.reviewDecisionDueOn).slice(0, 10) : '') },
  ];

  const reviewActions = canRecordDates ? [
    { label: 'Record the decision…',
      onClick: (r: any) => setDeciding({ blobTable: r.blobTable, blobColumn: r.blobColumn, rowId: r.rowId, title: r.title }) },
  ] : [];

  /* ---- One grid, and therefore one filter row, on screen at a time ----
     Each of the four was an inline block guarded by `tab === …`. They are
     renderers now so the shared tab strip can put each inside a real
     tabpanel, which is what makes the strip above a tab strip rather than
     four buttons wearing role="tab". */
  const panel = (key: string) => {
    if (key === 'authorities') return (
          <>
            <DataGrid gridId="disposal_authority" columns={authorityCols} rows={authorities} error={loadErr} actions={authorityActions}
              createLabel={canEdit ? 'Add authority' : undefined}
              onCreate={canEdit ? () => setEditAuthority({ kind: 'functional', status: 'in_force', issuer: 'NSW State Archives and Records' }) : undefined}
              toolbarExtra={canEdit ? (
                <button className="lg-btn--ghost"
                  title="Load the published export from NSW State Archives. You are shown exactly what it would do before anything is written."
                  onClick={() => setLoadOpen(true)}>
                  Load an authority from State Archives
                </button>
              ) : undefined}
              empty="No retention and disposal authorities. Nothing can be sentenced or disposed of without one." />
            <Lead tone="plain" className="lg-disposal-authorities__lead-i2">
              <b>Add authority</b> creates the header only — the number, the title and the dates. It does <b>not</b> load
              any classes, and an authority with no classes cannot authorise anything: use <b>Load an authority from
              State Archives</b> for the class list. Whether a class list was actually loaded is never something a form
              can set, because a field that could set it to "loaded" would be a field that unblocks disposal against an
              empty authority in one click.
            </Lead>
          </>
    );
    if (key === 'classes') return (
          <>
            <DataGrid gridId="disposal_class" columns={classCols} rows={classes} error={loadErr} actions={classActions}
              createLabel={canEdit && authorities.length ? 'Add class' : undefined}
              onCreate={canEdit && authorities.length
                ? () => setEditClass({ authorityId: authorities[0].id, disposalAction: 'destroy', requiresReview: false, isActive: true })
                : undefined}
              toolbarExtra={canEdit ? (
                <button className="lg-btn--ghost"
                  title="Load an authority's class list from the State Archives export, exactly as downloaded. You are shown what it would do (new, changed, unchanged, and anything it could not read) before anything is written."
                  onClick={() => setLoadOpen(true)}>
                  Load an authority
                </button>
              ) : undefined}
              empty="No disposal classes are available. The ten published NSW authorities ship with iConciergeCRM; if this list is empty they have been retired, or you are looking at an authority of your own whose classes are not loaded yet." />
            <Lead tone="plain" className="lg-disposal-authorities__lead-i2">
              A class added or corrected here is marked <b>Edited here</b> and is signed with who changed it and when,
              so a later load of the published authority replaces the rows nobody touched and <b>leaves your corrections
              alone</b>. Correcting a retention period immediately recomputes every due date hanging off that class — a
              stale due date is how a record becomes destroyable a year early. An edit that keeps records for <b>less</b>
              time than the class does now is refused until you confirm it, by the same arithmetic that governs moving a
              corpus onto a replacement authority. Nothing here destroys anything: a record is only ever destroyed on a
              disposal run that somebody proposed, somebody else authorised, and then executed.
            </Lead>
          </>
    );
    if (key === 'resentence') return (
          <>
            <Lead>
              Moving a corpus from a superseded authority to the one that replaced it. Retention periods change in
              <b>both</b> directions when an authority is reissued, so this is not a bulk update: a class that keeps records <b>longer</b> is applied
              without asking, and a class that keeps them for <b>less time</b> is reported and applied only when you
              confirm it. A class with <b>no successor</b> is reported and left alone — never guessed at.
            </Lead>
            <div className="lg-flex lg-gap-3 lg-items-end lg-wrap lg-mb-3">
              <div>
                <label className="lg-label" htmlFor="resentence-from">Resentence records currently under</label>
                <select id="resentence-from" className="lg-input lg-disposal-authorities__select" value={from}
                  onChange={(e) => { setFrom(e.target.value); setPreview(null); setConfirmShorter(false); }}>
                  {authorities.map((a) => <option key={a.id} value={a.number}>{a.number} — {a.title}</option>)}
                </select>
              </div>
              {/* LEFT DEAD DELIBERATELY: `from` is a select over the council's own
                  authorities and it opens on the first of them, so it is only ever
                  empty when there are NO authorities loaded — which is what the
                  paragraph above this whole panel and the register below it both
                  say. There is nothing to choose in an empty list, so sending a
                  cursor there would be a dead end in a new place. */}
              <button className="lg-btn--ghost" title="There is no authority to resentence from, because none has been loaded yet." disabled={busy || !from}
                onClick={async () => {
                  setBusy(true); setErr(null);
                  /* Cleared on refusal, not left standing. A failed preview used
                     to leave the PREVIOUS run's groups on screen under a red
                     banner, and those groups are exactly what the Resentence
                     button beneath them acts on. */
                  try { setPreview(await api.disposalResentencePreview(from)); }
                  catch (e: any) { setPreview(null); fail(e.message || String(e)); }
                  finally { setBusy(false); }
                }}>
                {busy ? 'Working…' : 'Preview what would happen'}
              </button>
            </div>

            {preview && (
              <>
                <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
                  <Stat label="Records under this authority" value={preview.totals.records} />
                  <Stat label="Would move now" value={preview.totals.applyNow} />
                  <Stat label="Kept LONGER" value={preview.totals.longer} />
                  <Stat label="Kept for LESS time" value={preview.totals.shorter} tone={preview.totals.shorter ? 'warn' : 'plain'} />
                  <Stat label="Cannot be compared" value={preview.totals.notComparable} tone={preview.totals.notComparable ? 'warn' : 'plain'} />
                  <Stat label="No successor" value={preview.totals.noSuccessor} tone={preview.totals.noSuccessor ? 'warn' : 'plain'} />
                </div>
                {preview.totals.needsConfirmation > 0 && canEdit && (
                  <div className="lg-fs-md lg-mb-3 lg-disposal-authorities__box-5" role="status">
                    <b>{preview.totals.needsConfirmation.toLocaleString('en-AU')} record(s)</b> would move onto a class that
                    keeps them for <b>less time</b> than they are kept now, or onto one that cannot be compared with what
                    they are on. That makes them destroyable sooner, so it does not happen unless you say so.
                    <label className="lg-flex lg-items-center lg-gap-2 lg-mt-2 lg-fw-600">
                      <input type="checkbox" checked={confirmShorter} onChange={(e) => setConfirmShorter(e.target.checked)} />
                      I have checked these against the published authority and accept the shorter retention.
                    </label>
                  </div>
                )}
                {/* A panel over the preview object this screen already holds,
                    not a fetch of its own: the block only renders once the
                    preview has come back, and a refused preview clears it
                    (above) rather than reaching this grid. */}
                <DataGrid gridId="disposal_resentence" columns={previewCols} rows={preview.groups ?? []} error={null}
                  toolbarExtra={canEdit ? (
                    <button className="lg-btn" disabled={busy || (preview.totals.applyNow === 0 && !confirmShorter)}
                      onClick={async () => {
                        const extra = confirmShorter ? `, INCLUDING ${preview.totals.needsConfirmation} onto a shorter retention` : '';
                        if (await ask({
                          title: `Resentence ${preview.totals.applyNow + (confirmShorter ? preview.totals.needsConfirmation : 0)} record(s) from ${from}${extra}?`,
                          consequence:
                            'Each record moves onto the class the new authority maps it to, and its due date is recomputed from the '
                            + 'dates it already carries. Nothing is destroyed by this, and a record whose new class is SHORTER than '
                            + 'its current one is left alone unless you have ticked the box above.',
                          confirmLabel: 'Resentence them',
                        }) === null) return;
                        const r = await run(() => api.disposalResentence(from, confirmShorter), (x) => x?.message || 'Resentenced.');
                        if (r) { setPreview(await api.disposalResentencePreview(from)); setConfirmShorter(false); }
                      }}>
                      {busy ? 'Working…' : 'Resentence'}
                    </button>
                  ) : undefined}
                  empty={`Nothing is sentenced under ${from}, so there is nothing to resentence.`} />
              </>
            )}

            {!preview && (
              <div className="lg-fs-sm lg-text-muted lg-mt-2">
                {mapRows.length
                  ? `${mapRows.length.toLocaleString('en-AU')} mapping(s) are loaded. Preview to see what they would do to this council's records.`
                  : 'No mapping table has been loaded yet. When State Archives replace an authority they publish a mapping table between the old classes and the new; load one through Set Up This Council → Disposal Class Mapping.'}
                {onOpenSetup && (
                  <button className="lg-btn--sm lg-ml-2" onClick={onOpenSetup}>Open Data Migration</button>
                )}
              </div>
            )}
          </>
    );
    if (key === 'review') return (
          <>
            <div className="lg-fs-md lg-text-muted lg-mb-3 lg-disposal-authorities__box-6">
              These records are sentenced under a class that says <b>a person decides</b> — "until administrative or
              reference use ceases" is not arithmetic. They will never fall due on their own and they will never appear on
              a disposal run, which is correct and is also why they need a list of their own: without one they are simply
              never looked at again.
              <br /><br />
              {canRecordDates
                ? <>Recording the decision is what makes one of these disposable: you give the date from which the council
                    accepts the record may be destroyed, and why. It is kept permanently with the sentence, with your name
                    and today's date, because it is the only due date in this module that no arithmetic stands behind. The
                    decision can be withdrawn, and it stops applying by itself if the record is ever moved onto a different
                    class.</>
                : <>Recording that decision needs the disposal edit permission, which is held by the Records Manager role.
                    Until somebody with it looks at these, they stay here, and nothing on this list is ever destroyed by
                    accident.</>}
            </div>
            <DataGrid gridId="disposal_review" columns={reviewCols} rows={review?.rows ?? []} error={loadErr}
              actions={reviewActions}
              empty="No record is waiting on a review decision." />
          </>
    );
    return null;
  };

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Information Management', 'Disposal Authorities')} />
      <div className="lg-p-5">
        {err && <div className="lg-err" role="alert">{err}</div>}
        {loadErr && <div className="lg-err" role="alert">This screen could not be loaded, so nothing below is the council's disposal position. Do not sentence or destroy anything until it loads. {loadErr}</div>}
        {flashRegion}

        <Lead>
          A <b>retention and disposal authority</b> is a legal instrument made under the State Records Act 1998. It says how
          long the council must keep each kind of record and what happens to it afterwards. A council runs several at once:
          <b>FA450</b> for local government records as such, and the general authorities for its ordinary administrative,
          water, energy, childcare, cemetery and imaged records.
          <br /><br />
          <b>iConciergeCRM ships ten published authorities and all 1,491 of their classes</b>, transcribed verbatim from the exports
          State Archives issue — nobody typed them. A retention period typed in from memory that comes out one year short is
          an unlawful destruction this system would have assured somebody was fine, and destroyed is destroyed. When State
          Archives revise an authority, download the new export and load it here; a class you have corrected yourself is
          never overwritten.
        </Lead>

        {/* The blocking state, said in words, at the top. */}
        {blockers.map((b: any) => (
          <div key={b.authority}
            className="lg-fs-md lg-mb-3 lg-disposal-authorities__box-5"
            role="status">
            <b>Disposal is blocked.</b> {b.reason}
            {canEdit && (
              <button className="lg-btn--sm lg-ml-2" onClick={() => setLoadOpen(true)}>
                Load an authority
              </button>
            )}
          </div>
        ))}

        {/* ------------------------------------------------------------------
            THE NUMBER ON THE SCREEN IS THE NUMBER THAT HAPPENS.

            "Due for disposal" used to be the sentencing half's own count —
            `record_sentence.state = 'due'` — which knows nothing about a hold,
            an EDRMS custody, a withdrawn class, a superseded authority, an
            undescribed record or an outcome review. A council with a GIPA hold
            over forty records was told "40 due for disposal" here while the due
            list offered none of them, and nothing on either screen connected
            the two.

            So: DUE NOW, from the same candidate query the due list and the
            execution both embed (there is no third opinion, because there is no
            third piece of SQL), with what is frozen said beside it — and the
            register's own count kept, because "what has the register sentenced
            as due" is a different and also real question.
           ------------------------------------------------------------------ */}
        <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
          <Stat label="Records sentenced" value={counts.total ?? 0} />
          <Stat label="Awaiting their trigger" value={counts.awaitingTrigger ?? 0} />
          <Stat label="Can be disposed of now" value={counts.dueNow ?? 0} tone={counts.dueNow ? 'warn' : 'plain'} />
          <Stat label="Due in the register" value={counts.due ?? 0} />
          <Stat label="Waiting on a person's review" value={counts.reviewDue ?? 0} tone={counts.reviewDue ? 'warn' : 'plain'} />
          <Stat label="Described but not sentenced" value={counts.unsentenced ?? 0} tone={counts.unsentenced ? 'warn' : 'plain'} />
          <Stat label="Mappings with no disposal class" value={counts.mappingsWithoutClass ?? 0}
            tone={counts.mappingsWithoutClass ? 'warn' : 'plain'} />
        </div>

        {(data?.frozen ?? []).length > 0 && (
          <div className="lg-fs-md lg-text-ink lg-mb-3 lg-disposal-authorities__box-7 lg-disposal-authorities__div-i4" role="status">
            <b>Why those two numbers differ.</b> The register has sentenced{' '}
            <b>{Number(counts.due ?? 0).toLocaleString('en-AU')}</b> record(s) as due — the retention period has run —
            and <b>{Number(counts.dueNow ?? 0).toLocaleString('en-AU')}</b> can be put into a disposal run today. What
            is in the way is below. None of it is a fault, and every one of these records is on the due list with the
            same reason on its own row.
            <ul className="lg-pl-5 lg-disposal-authorities__list-2">
              {(data.frozen ?? []).map((f: any) => (
                <li key={f.category} className="lg-mt-1">
                  <b>{Number(f.count).toLocaleString('en-AU')} · {f.label}</b>
                  {Number(f.ended) > 0 && (
                    <> — <b>{Number(f.ended).toLocaleString('en-AU')} of them past their disposal date</b></>)}
                  {' — '}{f.reason}
                </li>
              ))}
            </ul>
          </div>)}

        {(counts.awaitingTrigger ?? 0) > 0 && (
          <div className="lg-fs-md lg-text-ink lg-mb-3 lg-disposal-authorities__box-8 lg-disposal-authorities__div-i4" role="status">
            <b>{(counts.awaitingTrigger ?? 0).toLocaleString('en-AU')}</b> sentenced record(s) are waiting for the event their
            retention period runs from — the file being closed, the property being sold, the employee leaving. That is a
            <b> normal, long-lived state</b>, not a backlog: a development file sentenced today may not be triggered for a
            decade, and a record with no trigger date can never fall due.
          </div>
        )}

        {(data?.sentencing?.remaining ?? 0) > 0 && canEdit && (
          <div className="lg-fs-md lg-text-ink lg-mb-3 lg-disposal-authorities__box-8 lg-disposal-authorities__div-i4" role="status">
            <b>{(data.sentencing.remaining ?? 0).toLocaleString('en-AU')}</b> described document(s) can be sentenced straight
            from the classification map. Nothing is destroyed by this — it works out which class each one falls under and
            when its clock starts.{' '}
            <button className="lg-btn--sm lg-ml-2" disabled={busy} onClick={() => { void run(() => api.startDisposalSentencing(), (r) => r?.message || 'Started.'); }}>
              {busy ? 'Working…' : 'Sentence them in the background'}
            </button>
          </div>
        )}

        {/* The shared tab strip. This screen hand-rolled role="tab" on four
            buttons with no tablist wrapper that a screen reader treats as a
            set, no tabpanel on any of the four grids below, no arrow keys, and
            nothing remembered — so a records officer who re-sentenced a class
            and came back was put on Authorities again. ScreenTabs is the one
            place those are fixed; see its header. */}
        <ScreenTabs remember="disposal.authorities" value={tab} onChange={(k) => setTab(k as Tab)}
          tabs={TABS.map((t) => ({ key: t.key, label: t.label, render: () => panel(t.key) }))} />
      </div>

      {deciding && (
        <ReviewDecisionDialog doc={deciding} onClose={() => setDeciding(null)}
          onDone={(m) => {
            setDeciding(null); flash(m);
            // Re-read the list rather than patching the row: a recorded decision
            // changes the record's state and its due date together, and both are
            // computed by the server.
            api.disposalReview().then((r) => { setReview(r); setLoadErr(null); }).catch((e: any) => { setReview(null); setLoadErr(e?.message || String(e)); });
            load();
          }} />
      )}

      {/* ---- Add / edit an authority ---------------------------------------- */}
      {editAuthority && (
        <Drawer width={560} title={editAuthority.id ? `Edit ${editAuthority.number}` : 'Add a disposal authority'}
          onClose={() => setEditAuthority(null)}
          footer={<>
            {authForm.banner}
            <button className="lg-btn--ghost" onClick={() => setEditAuthority(null)}>Cancel</button>
            {authForm.whyDisabled}
            <button {...authForm.saveButton(async () => {
              const r = await run(() => api.saveDisposalAuthority(editAuthority), () => 'Authority saved.');
              if (r) setEditAuthority(null);
            }, { busy })} className="lg-btn">
              {busy ? 'Saving…' : editAuthority.id ? 'Save' : 'Create'}
            </button>
          </>}>
          <div className="lg-drawer-body">
            <div className="lg-field">
              <label className="lg-label" htmlFor={authForm.id('number')}>Authority number<RequiredMark /></label>
              <input {...authForm.require('number', 'Authority number', editAuthority.number)} className="lg-input" value={editAuthority.number ?? ''} onChange={(e) => setEditAuthority({ ...editAuthority, number: e.target.value })}
                placeholder="FA450" />
              <div className="lg-hint">As published. It is what a destruction certificate names.</div>
            </div>
            <div className="lg-field">
              <label className="lg-label" htmlFor={authForm.id('title')}>Title<RequiredMark /></label>
              <input {...authForm.require('title', 'Title', editAuthority.title)} className="lg-input" value={editAuthority.title ?? ''} onChange={(e) => setEditAuthority({ ...editAuthority, title: e.target.value })} />
            </div>
            <div className="lg-field">
              <label className="lg-label">Issued by</label>
              <input className="lg-input" value={editAuthority.issuer ?? ''} onChange={(e) => setEditAuthority({ ...editAuthority, issuer: e.target.value })} />
            </div>
            <div className="lg-field">
              <label className="lg-label">Kind</label>
              <select className="lg-input" value={editAuthority.kind ?? 'functional'} onChange={(e) => setEditAuthority({ ...editAuthority, kind: e.target.value })}>
                <option value="functional">Functional — covers records of a particular function</option>
                <option value="general">General — covers records every agency holds</option>
                <option value="council">This council's own authority</option>
              </select>
              <div className="lg-hint">
                More than one is in force at a time and that is normal: FA450 covers local government records as such,
                while ordinary administrative records fall under the general authorities.
              </div>
            </div>
            <div className="lg-field">
              <label className="lg-label">Status</label>
              <select className="lg-input" value={editAuthority.status ?? 'in_force'} onChange={(e) => setEditAuthority({ ...editAuthority, status: e.target.value })}>
                <option value="draft">Draft</option>
                <option value="in_force">In force</option>
                <option value="superseded">Superseded</option>
                <option value="withdrawn">Withdrawn</option>
              </select>
              <div className="lg-hint">A superseded authority can no longer authorise a destruction. It is kept, not deleted — records sentenced under it still have to be resentenced.</div>
            </div>
            <div className="lg-field">
              <label className="lg-label">Superseded by</label>
              <input className="lg-input" value={editAuthority.supersededBy ?? ''} onChange={(e) => setEditAuthority({ ...editAuthority, supersededBy: e.target.value })}
                placeholder="FA450" />
            </div>
            <div className="lg-field">
              <label className="lg-label">Approved on</label>
              <DateInput type="date" className="lg-input" value={String(editAuthority.approvedOn ?? '').slice(0, 10)}
                onChange={(e) => setEditAuthority({ ...editAuthority, approvedOn: e.target.value || null })} />
            </div>
            <div className="lg-field">
              <label className="lg-label">In force from</label>
              <DateInput type="date" className="lg-input" value={String(editAuthority.inForceFrom ?? '').slice(0, 10)}
                onChange={(e) => setEditAuthority({ ...editAuthority, inForceFrom: e.target.value || null })} />
            </div>
            <div className="lg-field">
              <label className="lg-label">Note</label>
              <input className="lg-input" value={editAuthority.note ?? ''} onChange={(e) => setEditAuthority({ ...editAuthority, note: e.target.value })} />
            </div>
            <div className="lg-fs-sm lg-text-muted lg-disposal-authorities__box-9">
              Whether the class list has been loaded is <b>not</b> set from here. It is a statement about whether classes
              were actually loaded, and a field that could set it to "loaded" would be a field that unblocks disposal
              against an empty authority in one click.
            </div>
          </div>
        </Drawer>
      )}

      {/* ---- Add / edit a class --------------------------------------------- */}
      {editClass && (
        <Drawer width={640} title={editClass.id ? `Edit class ${editClass.classNo}` : 'Add a disposal class'}
          onClose={() => { setEditClass(null); setShorten(null); }}
          footer={<>
            {classForm.banner}
            <button className="lg-btn--ghost" onClick={() => { setEditClass(null); setShorten(null); }}>Cancel</button>
            {classForm.whyDisabled}
            {/* `shorten` stays on the button and is not a required field: it is the
                refusal the server gave when this edit would keep records for LESS
                time, put in the drawer beside the tick that answers it, with the
                reason in words. There is nothing to type. */}
            <button {...classForm.saveButton(async () => {
                setBusy(true); setErr(null);
                try {
                  /* `confirmShorter` goes with the save only once the operator
                   * has ticked the box the refusal put in front of them. The
                   * server refuses again if it has not — the checkbox is the
                   * record of the decision, not the control that makes it. */
                  const x = await api.saveDisposalClass({ ...classPayload(editClass), confirmShorter: shorten?.accepted === true });
                  await refreshClasses();
                  flash(x?.message || 'Class saved.');
                  load();
                  setEditClass(null); setShorten(null);
                } catch (e: any) {
                  const m = e?.message || String(e);
                  /* A REFUSAL BECAUSE THE EDIT SHORTENS A RETENTION IS NOT AN
                   * ERROR — it is a question. It is put in the drawer beside the
                   * two rules it is about, with the box that answers it, rather
                   * than in a red bar at the top of a screen the operator has
                   * been taken away from. */
                  if (/LESS time|cannot be compared/i.test(m)) setShorten({ message: m, accepted: false });
                  else fail(m);
                } finally { setBusy(false); }
              }, { busy: busy || (!!shorten && !shorten.accepted) })} className="lg-btn">
              {busy ? 'Saving…' : shorten ? 'Save with the shorter retention' : editClass.id ? 'Save' : 'Create'}
            </button>
          </>}>
          <div className="lg-drawer-body">
            {/* WHAT THIS CLASS WILL SAY, AS A SENTENCE, WHILE IT IS BEING TYPED.
                "Destroy 25 years after Date of Birth, or 7 years after
                Termination Date — whichever is later" is checkable against the
                published authority; three rows of numbered inputs are not. The
                sentence comes from the server so there is exactly one composer of
                one in this product. */}
            <div className="lg-mb-4 lg-fs-md lg-disposal-authorities__box-10 lg-disposal-authorities__div-i4">
              <div className="lg-fs-xs lg-text-muted lg-fw-700 lg-uppercase lg-disposal-authorities__box-11">
                What this class will say
              </div>
              <div className="lg-fw-600 lg-mt-1">
                {editClass.isHeading
                  ? 'It is a heading — a place in the authority, not a rule. Nothing can be sentenced to it.'
                  : draftRule?.phrase || 'Give it a period and the date it runs from…'}
              </div>
              {(draftRule?.legs ?? []).length > 1 && (
                <ul className="lg-p-0 lg-fs-sm lg-text-muted lg-disposal-authorities__list">
                  {draftRule.legs.map((l: any) => <li key={l.seq}>{l.text}</li>)}
                </ul>
              )}
              {draftRule?.refusal && (
                <div className="lg-mt-2 lg-fs-sm lg-disposal-authorities__box-12">{draftRule.refusal}</div>
              )}
            </div>

            {/* A HEADING CANNOT BE SENTENCED TO, so it cannot be given a rule. */}
            {editClass.isHeading && (
              <Lead>
                <b>{editClass.classNo} is a heading.</b> It is a function or an activity in the authority's own tree —
                structure, not a class of record. Nothing can be sentenced to it (the register refuses it outright), so
                a retention period here could never apply to anything. Put the period on one of the classes underneath
                it.
              </Lead>
            )}

            {/* WHAT THE AUTHORITY SAID, BESIDE WHAT THIS COUNCIL CHANGED IT TO. */}
            {editClass.councilEdited && editClass.shipped && (
              <div className="lg-mb-4 lg-fs-md lg-disposal-authorities__box-13">
                <b>This council has overridden the published class.</b> Editing a shipped class is an override of a
                legal instrument, so both versions are kept:
                <div className="lg-mt-1">
                  <b>The authority says:</b> {editClass.shippedPhrase || editClass.phrase}
                  {editClass.shipped.title && <div className="lg-italic">“{editClass.shipped.title}”</div>}
                </div>
                <div className="lg-mt-1"><b>This council says:</b> {editClass.phrase}</div>
                {(editClass.editedBy || editClass.editedAt) && (
                  <div className="lg-mt-1">
                    Changed{editClass.editedBy ? ` by ${editClass.editedBy}` : ''}
                    {editClass.editedAt ? ` on ${fmtDate(editClass.editedAt)}` : ''}. A later load of the
                    published authority will leave this class exactly as it is.
                  </div>
                )}
              </div>
            )}

            {/* THE REFUSAL THAT IS A QUESTION. */}
            {shorten && (
              <div className="lg-mb-4 lg-fs-md lg-disposal-authorities__box-14" role="alert">
                <b>This change keeps records for less time than the class does now.</b>
                <div className="lg-pre-wrap lg-mt-2">{shorten.message}</div>
                <label className="lg-flex lg-items-start lg-gap-2 lg-mt-2 lg-fw-600">
                  <input type="checkbox" checked={shorten.accepted}
                    onChange={(e) => setShorten({ ...shorten, accepted: e.target.checked })} />
                  <span>I have checked this against the published authority and accept the shorter retention.</span>
                </label>
              </div>
            )}
            <div className="lg-field">
              <label className="lg-label">Authority<RequiredMark /></label>
              <select className="lg-input" value={editClass.authorityId ?? ''} onChange={(e) => setEditClass({ ...editClass, authorityId: e.target.value })}>
                {authorities.map((a) => <option key={a.id} value={a.id}>{a.number} — {a.title}</option>)}
              </select>
            </div>
            <div className="lg-field">
              <label className="lg-label" htmlFor={classForm.id('classNo')}>Class number<RequiredMark /></label>
              <input {...classForm.require('classNo', 'Class number', editClass.classNo)} className="lg-input" value={editClass.classNo ?? ''} onChange={(e) => setEditClass({ ...editClass, classNo: e.target.value })}
                placeholder="1.1.1" />
              <div className="lg-hint">Exactly as printed in the authority. It is how a record says what authorised its destruction.</div>
            </div>
            <div className="lg-field">
              <label className="lg-label">Function</label>
              <input className="lg-input" value={editClass.functionName ?? ''} onChange={(e) => setEditClass({ ...editClass, functionName: e.target.value })} />
            </div>
            <div className="lg-field">
              <label className="lg-label">Activity</label>
              <input className="lg-input" value={editClass.activityName ?? ''} onChange={(e) => setEditClass({ ...editClass, activityName: e.target.value })} />
            </div>
            <div className="lg-field">
              <label className="lg-label">What it covers</label>
              <input className="lg-input" value={editClass.description ?? ''} onChange={(e) => setEditClass({ ...editClass, description: e.target.value })} />
            </div>
            <div className="lg-field">
              <label className="lg-label">Disposal action<RequiredMark /></label>
              <select className="lg-input" value={editClass.disposalAction ?? 'destroy'} onChange={(e) => setEditClass({ ...editClass, disposalAction: e.target.value })}>
                {actions.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
              </select>
              <div className="lg-hint">{actions.find((a) => a.code === (editClass.disposalAction ?? 'destroy'))?.description}</div>
            </div>
            {/* ------------------------------------------------------------
                HOW LONG, AND FROM WHEN — every leg of it.

                A class may run from more than one date and the LONGEST governs:
                "destroy 25 years after Date of Birth, or 7 years after
                Termination Date, whichever is the longer". A form that could
                only hold one of those would quietly halve the class the moment
                somebody corrected it, and the classes with two legs are the
                child, patient and care-recipient ones. So the periods are a
                LIST, and the rule that folds them is stated on screen.
               ------------------------------------------------------------- */}
            <div className="lg-field">
              <label className="lg-label">How long, and what it runs from</label>
              {/* A class runs from ONE OR MORE dates, each with its own period,
                  and where there are several the authority's own rule folds them
                  — "whichever is the longer". The rows are a list for that
                  reason: a form that could hold only one would quietly halve
                  FA450-05.03 the moment somebody corrected it, and the classes
                  with two legs are the child, patient and care-recipient ones.
                  A heading has no rule at all, so its rows are not editable. */}
              {editClass.isHeading ? (
                <div className="lg-fs-md lg-text-muted lg-mb-2 lg-disposal-authorities__box-9">
                  A heading carries no period and no trigger. There is nothing to set here.
                </div>
              ) : legRows.map((t: any, i: number) => (
                <div key={i} className="lg-flex lg-gap-2 lg-items-start lg-mb-2 lg-wrap">
                  <div>
                    <label className="lg-hint lg-block lg-mb-1" htmlFor={`leg-y-${i}`}>Years</label>
                    <input id={`leg-y-${i}`} type="number" min={0} step={1} className="lg-input lg-mb-0 lg-disposal-authorities__input"
                      value={t.years ?? ''} aria-label={`Trigger ${i + 1} years`}
                      onChange={(e) => setLeg(i, { years: e.target.value === '' ? '' : Number(e.target.value) })} />
                  </div>
                  <div>
                    <label className="lg-hint lg-block lg-mb-1" htmlFor={`leg-m-${i}`}>Months</label>
                    <input id={`leg-m-${i}`} type="number" min={0} step={1} className="lg-input lg-mb-0 lg-disposal-authorities__input-2"
                      value={t.months ?? ''} aria-label={`Trigger ${i + 1} months`}
                      onChange={(e) => setLeg(i, { months: e.target.value === '' ? '' : Number(e.target.value) })} />
                  </div>
                  <div className="lg-flex-1 lg-disposal-authorities__div-i8">
                    <label className="lg-hint lg-block lg-mb-1" htmlFor={`leg-t-${i}`}>After…</label>
                    <select id={`leg-t-${i}`} className="lg-input lg-mb-0" value={t.field ?? ''} aria-label={`Trigger ${i + 1} event`} onChange={(e) => setLeg(i, { field: e.target.value, name: e.target.value === 'UserDefined' ? (t.name ?? '') : '' })}>
                      <option value="">Choose the event…</option>
                      {triggers.map((k) => <option key={k.code} value={k.code}>{k.caption}{k.automatic ? ' (found automatically)' : ''}</option>)}
                      {/* A date the AUTHORITY names — 'Date of Birth', 'Termination
                          Date'. The published authorities carry twenty of these and
                          they are not ours to rename. */}
                      <option value="UserDefined">A date the authority names…</option>
                      {t.field && t.field !== 'UserDefined' && !triggers.some((k) => k.code === t.field) && (
                        <option value={t.field}>{t.name || t.field}</option>
                      )}
                    </select>
                  </div>
                  {t.field === 'UserDefined' && (
                    <div className="lg-flex-1 lg-disposal-authorities__div-i9">
                      <label className="lg-hint lg-block lg-mb-1" htmlFor={`leg-n-${i}`}>The authority's name for it</label>
                      <input id={`leg-n-${i}`} className="lg-input lg-mb-0" value={t.name ?? ''} placeholder="Date of Birth" aria-label={`Trigger ${i + 1} date name`} onChange={(e) => setLeg(i, { name: e.target.value })} />
                    </div>
                  )}
                  {legRows.length > 1 && (
                    <button type="button" className="lg-btn--sm lg-mt-5" aria-label={`Remove trigger ${i + 1}`} onClick={() => setEditClass({ ...editClass, triggers: legRows.filter((_: any, j: number) => j !== i) })}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
              {!editClass.isHeading && (
                <button type="button" className="lg-btn--sm"
                  onClick={() => setEditClass({ ...editClass, triggers: [...legRows, { years: '', months: '', field: '', name: '' }] })}>
                  Add another trigger
                </button>
              )}
              {!editClass.isHeading && legRows.length > 1 && (
                <div className="lg-mt-3">
                  <label className="lg-label" htmlFor="use-earliest">When they disagree</label>
                  <select id="use-earliest" className="lg-input" value={editClass.useEarliest ? 'earliest' : 'latest'}
                    onChange={(e) => setEditClass({ ...editClass, useEarliest: e.target.value === 'earliest' })}>
                    <option value="latest">Whichever falls LATER governs — "whichever is the longer"</option>
                    <option value="earliest">Whichever falls EARLIER governs</option>
                  </select>
                  <div className="lg-hint">
                    Every class in the published NSW authorities says the longer one governs. Choose the earlier one only
                    where the authority in front of you says so — the difference on a child's record is eighteen years.
                  </div>
                </div>
              )}
              <div className="lg-hint lg-mt-2">
                A number, not wording. iConciergeCRM will not read a period out of "retain minimum of 7 years after action
                completed", because a period read wrongly by one year is an unlawful destruction that nothing can undo.
                <b> Leave the period blank where the authority gives none</b> — blank means "no period recorded", and
                zero means "destroy on the date itself", which some classes really do say. Where the trigger has no
                automatic source the date is entered by a person when the event happens; until every one of them has a
                date, the record sits awaiting its trigger and can never fall due.
              </div>
            </div>
            <div className="lg-field">
              <label className="lg-label">The authority's own wording</label>
              <input className="lg-input" value={editClass.retentionNote ?? ''} onChange={(e) => setEditClass({ ...editClass, retentionNote: e.target.value })}
                placeholder="Retain minimum of 7 years after action completed, then destroy" />
              <div className="lg-hint">Kept verbatim and shown beside what iConciergeCRM computes, so the two can be compared.</div>
            </div>
            <label className="lg-flex lg-items-start lg-gap-2 lg-fs-md lg-mb-3">
              <input type="checkbox" checked={editClass.requiresReview === true}
                onChange={(e) => setEditClass({ ...editClass, requiresReview: e.target.checked })} />
              <span>
                A person must decide
                <div className="lg-hint lg-mt-1">
                  Tick this where the authority leaves the decision to a person ("until administrative or reference use
                  ceases"). No date will ever fall due on its own; the record appears on the review list instead.
                </div>
              </span>
            </label>
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md">
              <input type="checkbox" checked={editClass.isActive !== false} onChange={(e) => setEditClass({ ...editClass, isActive: e.target.checked })} />
              In use
            </label>
            <div className="lg-fs-sm lg-text-muted lg-mt-3 lg-disposal-authorities__box-9">
              Saving recomputes every due date hanging off this class straight away, and tells you how many records that
              was. <b>Nothing is destroyed by it</b> — a record is only ever destroyed on a disposal run that somebody
              proposed, somebody else authorised, and then executed.
            </div>
          </div>
        </Drawer>
      )}

      {/* The product's own confirmation dialog. See Dialog.tsx. */}
      {confirmNode}

      {/* ---- Load a published authority, walked through --------------------- */}
      {loadOpen && (
        <LoadAuthorityDrawer
          onClose={() => setLoadOpen(false)}
          onLoaded={() => { load(); refreshClasses(); }} />
      )}
    </div>
  );
}

function Stat({ label, value, tone = 'plain' }: { label: string; value: number; tone?: 'plain' | 'warn' }) {
  return (
    <div>
      <div className={`lg-fs-2xl lg-fw-700 ${(tone === 'warn') ? 'lg-disposal-authorities__div-i10--v1a' : 'lg-disposal-authorities__div-i10--v1b'}`}>
        {Number(value ?? 0).toLocaleString('en-AU')}
      </div>
      <div className="lg-fs-sm lg-text-muted lg-fw-600">{label}</div>
    </div>
  );
}
