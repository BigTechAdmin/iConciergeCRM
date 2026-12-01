import { ReactNode, useEffect, useRef, useState } from 'react';
import {
  edrmsDrop,
  type EdrmsBatch, type EdrmsBulkResult, type EdrmsCapture, type EdrmsCaptureStatus,
  type EdrmsDropConfig, type EdrmsDropPreview, type EdrmsDropStatus, type EdrmsPassResult,
  type EdrmsReturnFile, type EdrmsReturnLine, type EdrmsReturnOutcome, type EdrmsReturnReadResult,
  type EdrmsStaleCapture,
} from './api';
import { PURPLE, INK, BD, BRAND_EDGE, fmtDateTime, useFlash, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridSelection, emptyState } from './DataGrid';
import { ScreenTabs, TabBadge, Explainer, rememberedTab, Lead } from './ScreenTabs';
import { useConfirm } from './Dialog';
import { ContentManagerConnector } from './ContentManagerConnector';
import { CappedRegisterNotice, countUnavailable, type RegisterSize } from './CappedRegisterNotice';
import './styles/screens/batch3.css';

/* =============================================================================
 * Administration → EDRMS Drop Folder.
 *
 * WHAT THIS SCREEN IS FOR, IN ONE SENTENCE: the council already runs an EDRMS,
 * so LGERP does not keep their documents — it writes each one, with its
 * metadata, into a folder the council's own ingestion already watches, and hands
 * custody over when their record number comes back.
 *
 * FOUR THINGS THE SHAPE OF THIS SCREEN IS TRYING TO SAY
 * -----------------------------------------------------------------------------
 * 1. CUSTODY IS NEVER OPTIMISTIC. "Written" and "captured" are two numbers, two
 *    words and two colours of chip, and they are never added together. Writing a
 *    file into a folder proves it left; it does not prove the EDRMS has it. A
 *    custody claimed on a document that never arrived would take it out of BOTH
 *    systems' disposal at once and nothing would ever say so.
 *
 * 2. A MARKING WITH NO MAPPING IS THE EASIEST THING ON THE SCREEN TO FIX. A
 *    confidential legal advice waits until the council says what their EDRMS
 *    calls that access level, because the alternative is it arriving with the
 *    ingestion's default access, which on most installs is everyone. So the dry
 *    run counts the unmapped markings and offers a text box beside each: a held
 *    document is one answer away from moving.
 *
 * 3. THE STALE LIST IS NOT A FOOTNOTE. Documents written a fortnight ago that no
 *    return line has ever named are the beginning of the failure this whole
 *    module exists to prevent — a council discovering at audit that eighteen
 *    months of documents were never captured. It is drawn above the queue, with
 *    its own sentence, and it is never collapsed.
 *
 * 4. A REFUSAL IS A RESULT, NOT AN ERROR. A test environment declining to write
 *    into production's folder is the safety working. It is explained in plain
 *    words, in the brand wash, at the top — not shown as a red failure.
 *
 * CHROME: ScreenTitleBar + moduleHeader, and the register chrome is GridChrome's,
 * drawn by <DataGrid>. Colour comes from the brand tokens in ui.ts, never a hex —
 * the two exceptions are amber and red as warning colours, the same rule
 * RecordsExport and GovernanceChrome follow.
 * ===========================================================================*/

/** A quiet chip. Not chipColors(): these are fixed meanings, not a palette a
 *  council configures. Amber and red are warning colours rather than brand
 *  tints, so they stay literals. Every chip carries WORDS — nothing on this
 *  screen means anything by its colour alone. */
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

/* The statuses in ENGLISH. A records officer is not reading an enum, and the
 * difference between "written" and "captured" is the whole point of the module —
 * so it is spelled out in the label rather than left to a word that reads, to
 * anybody who has not read migration 0238, as though the job were done. */
const STATUS_LABEL: Record<EdrmsCaptureStatus, string> = {
  pending: 'Waiting to be written',
  written: 'Written — the EDRMS has not answered',
  captured: 'Captured — the EDRMS holds this',
  failed: 'Failed',
  rejected: 'Rejected by the EDRMS',
  skipped: 'Taken off the queue',
};
const STATUS_TONE: Record<EdrmsCaptureStatus, 'brand' | 'warn' | 'bad' | 'off' | 'plain'> = {
  pending: 'off', written: 'plain', captured: 'brand', failed: 'bad', rejected: 'bad', skipped: 'off',
};

/** What a return line that did not transfer custody actually said. The migration
 *  keeps every one of them precisely so somebody can read this column. */
const OUTCOME_LABEL: Record<EdrmsReturnOutcome, string> = {
  captured: 'Captured — their record number came back',
  unknown_token: 'We have never issued this token',
  already_captured: 'Already captured — custody had passed before this line',
  checksum_mismatch: 'The checksum is not what we wrote',
  rejected: 'The EDRMS rejected it',
  malformed: 'The line could not be read',
  not_written: 'This document was never written into the outbox',
};
const OUTCOME_TONE: Record<EdrmsReturnOutcome, 'brand' | 'warn' | 'bad'> = {
  captured: 'brand', unknown_token: 'bad', already_captured: 'warn',
  checksum_mismatch: 'bad', rejected: 'bad', malformed: 'warn', not_written: 'warn',
};

const PROFILE_LABEL: Record<string, string> = {
  generic: 'Generic watched folder', content_manager: 'Content Manager',
  objective: 'Objective', technologyone: 'TechnologyOne ECM',
};
const LAYOUT_LABEL: Record<string, string> = {
  flat: 'Flat — every document in one outbox', by_register: 'A folder per register', by_container: 'A folder per container',
};

const num = (v: number | string | null | undefined) => Number(v ?? 0).toLocaleString();

/** Bytes a person can read. The API gives exact numbers; a records officer
 *  deciding whether a pass is reasonable is not doing division. */
function humanBytes(v: number | string | null | undefined): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '0 bytes';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let x = n;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i += 1; }
  return `${i === 0 ? x : x.toFixed(x < 10 ? 1 : 0)} ${units[i]}`;
}


const QUEUE_PAGE = 25;

export function EdrmsDropFolder({ canConfigure = false }: { canConfigure?: boolean }) {
  const confirm = useConfirm();
  const [status, setStatus] = useState<EdrmsDropStatus | null>(null);
  const [preview, setPreview] = useState<EdrmsDropPreview | null>(null);
  /* `count` is the whole backlog, counted in the database; `shown` is how many of
     the oldest are in `rows`. They used to be the same number — `rows.length` over
     a query ending LIMIT 500 — so a council whose ingestion had been down for a
     month read "500" in 30px type and a sentence saying 500 documents had never
     been answered for, when three thousand had. `count` can be null when the read
     failed, which is why every use of it below goes through `staleTotal`. */
  const [stale, setStale] = useState<{ staleAfterDays: number | null; count: number | null; shown: number; cap: number; truncated: boolean; rows: EdrmsStaleCapture[]; detail: string } | null>(null);
  const [batches, setBatches] = useState<EdrmsBatch[]>([]);
  const [returns, setReturns] = useState<EdrmsReturnFile[]>([]);
  const [lastRun, setLastRun] = useState<EdrmsPassResult | null>(null);
  const [lastRead, setLastRead] = useState<EdrmsReturnReadResult | null>(null);
  const [bulk, setBulk] = useState<EdrmsBulkResult | null>(null);

  // ---- The queue ------------------------------------------------------------
  const [rows, setRows] = useState<EdrmsCapture[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);     // the page being shown
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [back, setBack] = useState<Array<string | null>>([]);    // the pages already walked
  const [fStatus, setFStatus] = useState<string>('all');
  const [fRegister, setFRegister] = useState('');
  const [fText, setFText] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [queueNote, setQueueNote] = useState<string | null>(null);

  // ---- Rule 3: a marking, and what their EDRMS calls it ---------------------
  const [mapDraft, setMapDraft] = useState<Record<string, string>>({});

  // ---- Return lines, per file ----------------------------------------------
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [fileLines, setFileLines] = useState<Record<string, EdrmsReturnLine[]>>({});

  const [busy, setBusy] = useState<'' | 'preview' | 'run' | 'returns' | 'save' | 'queue' | 'bulk' | 'backlog'>('');
  /* The confirmation is the shared one now: one duration for the whole product,
     and the hook clears it on unmount, which is what this screen's own
     `flashTimer` ref was doing by hand. Its 9 seconds was the longest of the
     nine different lengths of time the product showed the same kind of
     sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [err, setErr] = useState<string | null>(null);
  /* One error per READ, beside the screen-wide `err` above. Each register is
     given the failure of the fetch that fills IT: the queue, the chase-up list
     and the pass history are three separate reads, and a shared catch-all would
     put the queue's refusal under the pass history. */
  const [queueErr, setQueueErr] = useState<string | null>(null);
  const [staleErr, setStaleErr] = useState<string | null>(null);
  const [batchesErr, setBatchesErr] = useState<string | null>(null);
  /* WHERE FOCUS GOES AFTER A BULK ACTION, and why it has to go anywhere.
   *
   * "Put back on the queue" and "Take off the queue" both re-read the queue, so
   * every row under the selection bar is replaced and the selection is cleared.
   * React unmounts the button that was pressed along with it, and the browser's
   * answer to "the focused element has gone" is to drop focus on the document
   * body. A keyboard user is then at the TOP of a very long screen, with no
   * announcement, and has to tab back down past the whole connection panel, the
   * settings and the pass history to get back to the list they were working in.
   *
   * So focus is placed deliberately on the result region below, because that is
   * the thing they need next: it is what says how many documents moved and
   * names the ones the API refused. It sits immediately above the grid, so
   * Tab from there continues into the list rather than restarting at the top,
   * and it is the same destination whether the action succeeded or was refused. */
  const bulkResultRef = useRef<HTMLDivElement>(null);
  /* The other destination. When the action THREW there is no result region to
   * read, so the place to be is the notice block at the top of the screen,
   * which is where the refusal has just been written. Landing somebody on an
   * empty box would be the original defect with extra steps. */
  const noticeRef = useRef<HTMLDivElement>(null);
  const focusAfterBulk = (landed: boolean) => {
    // After the re-render that draws the outcome, not during the one that
    // requested it, or there is nothing on screen yet to move to.
    requestAnimationFrame(() => (landed ? bulkResultRef : noticeRef).current?.focus());
  };

  const flash = (m: string) => { setErr(null); setFlash(m); };
  const errOf = (e: unknown) => (e as { message?: string })?.message || String(e);
  const fail = (e: unknown) => setErr(errOf(e));

  const loadStatus = () => edrmsDrop.status().then(setStatus).catch(fail);
  /* These three fell back to "nothing here", which on this screen reads as a
     drop folder with no stale documents, no batches and no returns, and that is
     precisely the reassurance a records officer must not be given by a failed
     read. `fail` puts the server's own sentence in the red region, and the two
     that feed a register keep their OWN failure as well, so the register says
     it where the rows would have been rather than only at the top of a long
     screen the reader may already have scrolled past. */
  const loadStale = () => edrmsDrop.stale()
    .then((s) => { setStale(s); setStaleErr(null); })
    .catch((e) => { setStale(null); setStaleErr(errOf(e)); fail(e); });
  /* The chase-up backlog's three facts, derived once so the headline figure, the
     panel's border and the notice under the grid cannot disagree.
     `count` comes back null only when the server could not count — the read
     itself failing is `staleErr` — and that is the third state the notice exists
     for: the cap belongs to the endpoint and still applies, so the register is
     still capped and only the total is missing. See CappedRegisterNotice.tsx. */
  const staleTotal = stale?.count ?? 0;
  const staleSize: RegisterSize = !stale
    ? null
    : stale.count == null
      ? countUnavailable(stale.cap)
      : { total: stale.count, cap: stale.cap, truncated: stale.truncated };
  const loadBatches = () => edrmsDrop.batches(25)
    .then((r) => { setBatches(r.rows); setBatchesErr(null); })
    .catch((e) => { setBatches([]); setBatchesErr(errOf(e)); fail(e); });
  const loadReturns = () => edrmsDrop.returnsHistory(25).then((r) => setReturns(r.rows)).catch((e) => { setReturns([]); fail(e); });

  /* HELD IS A FILTER VALUE ON THIS SCREEN AND A SEPARATE PARAMETER ON THE WIRE.
   * A held document IS pending — rule 3 holds it on the queue rather than
   * failing it, because nothing is wrong with the document — so it cannot be a
   * seventh status. It is one choice in the one control that filters this list,
   * because a second control would be a second way to disagree with the tile. */
  const loadQueue = async (opts: { cursor?: string | null; reset?: boolean } = {}) => {
    setBusy('queue');
    try {
      const page = await edrmsDrop.queue({
        status: fStatus === 'held' ? 'pending' : fStatus,
        held: fStatus === 'held' ? true : null,
        register: fRegister.trim(), q: fText.trim(),
        limit: QUEUE_PAGE, cursor: opts.cursor ?? null,
      });
      setRows(page.rows);
      setNextCursor(page.nextCursor);
      setCursor(opts.cursor ?? null);
      setQueueErr(null);
      if (opts.reset) setBack([]);
      setSelectedIds([]);
    } catch (e) {
      /* The page is emptied as well as reported. This list is re-read on every
         filter change, so a refused read that left the previous filter's rows
         standing would answer "where is that document" with the answer to a
         question nobody asked. */
      setRows([]); setNextCursor(null); setSelectedIds([]);
      setQueueErr(errOf(e)); fail(e);
    }
    finally { setBusy(''); }
  };

  useEffect(() => {
    void loadStatus(); void loadStale(); void loadBatches(); void loadReturns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* The queue is read here and nowhere else, from the first page whenever a
   * filter changes: a cursor minted against one filter is a page marker into a
   * different list. The short delay is what keeps a typed word from being four
   * requests — this also carries the FIRST load, so the list appears without a
   * second code path that could ask for it differently. */
  useEffect(() => {
    const t = setTimeout(() => { void loadQueue({ reset: true }); }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fStatus, fRegister, fText]);

  const cfg: EdrmsDropConfig | null = status?.config ?? null;
  const env = status?.environment ?? null;
  const claim = status?.claim?.claim ?? null;
  const claimMismatch = !!(env && claim?.environment && claim.environment.toLowerCase() !== env.name.toLowerCase());
  const chosenRoot = status?.roots.find((r) => r.id === cfg?.rootId) ?? null;
  const anyRoots = (status?.roots.length ?? 0) > 0;

  // ===========================================================================
  //  Actions
  // ===========================================================================

  const doPreview = async () => {
    setBusy('preview'); setErr(null);
    try {
      const p = await edrmsDrop.preview();
      setPreview(p);
      setMapDraft(Object.fromEntries(p.unmappedMarkings.map((m) => [m.marking, ''])));
    } catch (e) { setPreview(null); fail(e); }
    finally { setBusy(''); }
  };

  const doRun = async () => {
    const count = preview ? preview.wouldWrite : (status?.summary?.pending ?? 0);
    const where = preview?.destination?.path || chosenRoot?.path || 'the declared drop folder';
    /* Was `window.confirm`. Declaring the hook above shadowed it, which is how
       these two turned up: an unstyled browser box asking a records officer to
       authorise writing documents out of the system. */
    if (await confirm.ask({
      title: `Write ${count.toLocaleString()} document${count === 1 ? '' : 's'} into ${where}?`,
      consequence: 'Each document is written with its metadata beside it, and the council\u2019s ingestion picks it up from there.\n\n'
        + 'Writing does NOT hand custody over. These documents stay iConciergeCRM\u2019s until a return file names our token and the EDRMS record number.',
      confirmLabel: 'Write them',
    }) === null) return;
    setBusy('run'); setErr(null);
    try {
      const r = await edrmsDrop.run(null);
      setLastRun(r);
      flash(r.detail);
      await Promise.all([loadStatus(), loadStale(), loadBatches(), loadQueue({ reset: true })]);
      if (preview) await doPreview();
    } catch (e) { fail(e); }
    finally { setBusy(''); }
  };

  const doBacklog = async () => {
    if (await confirm.ask({
      title: 'Queue the documents that were described before this was switched on?',
      consequence: 'Nothing is written by this \u2014 the documents join the queue and are written by the next pass. '
        + 'It is bounded and repeatable: a long backlog is worked off by running it again.',
      confirmLabel: 'Queue the backlog',
    }) === null) return;
    setBusy('backlog'); setErr(null);
    try {
      const r = await edrmsDrop.enqueueBacklog({});
      flash(`${r.queued.toLocaleString()} document(s) added to the queue. ${r.alreadyOpen.toLocaleString()} are now waiting in total, `
        + `${r.alreadyCaptured.toLocaleString()} have already been captured by the EDRMS`
        + `${r.held ? `, and ${r.held.toLocaleString()} are held until a security marking is mapped` : ''}.`);
      await Promise.all([loadStatus(), loadQueue({ reset: true })]);
      if (preview) await doPreview();
    } catch (e) { fail(e); }
    finally { setBusy(''); }
  };

  const doReadReturns = async () => {
    setBusy('returns'); setErr(null);
    try {
      const r = await edrmsDrop.readReturns();
      setLastRead(r);
      if (!r.refused) flash(r.detail);
      await Promise.all([loadStatus(), loadStale(), loadReturns(), loadQueue({ reset: true })]);
    } catch (e) { fail(e); }
    finally { setBusy(''); }
  };

  const saveConfig = async (patch: Partial<EdrmsDropConfig>, note: string) => {
    setBusy('save'); setErr(null);
    try {
      await edrmsDrop.saveConfig(patch);
      flash(note);
      await loadStatus();
      if (preview) await doPreview();
    } catch (e) {
      /* A refused save leaves a tick box showing what was ASKED FOR rather than
       * what is true — "the adapter is on" over an adapter that is off is the
       * one lie this screen cannot afford. So the truth is re-read before the
       * message is read. */
      fail(e);
      await loadStatus();
    }
    finally { setBusy(''); }
  };

  const saveMappings = async () => {
    const additions = Object.entries(mapDraft)
      .map(([k, v]) => [k, v.trim()] as const)
      .filter(([, v]) => v.length > 0);
    if (!additions.length) { setErr('Type what the council\'s records system calls at least one of these markings first.'); return; }
    await saveConfig(
      { accessControlMap: { ...(cfg?.accessControlMap ?? {}), ...Object.fromEntries(additions) } },
      `${additions.length} security marking(s) mapped. The documents they were holding up are written on the next pass.`);
    setMapDraft({});
  };

  const doRequeue = async () => {
    setBusy('bulk'); setErr(null); setBulk(null);
    let landed = false;
    try {
      const r = await edrmsDrop.requeue(selectedIds);
      setBulk(r); flash(r.detail); landed = true;
      await Promise.all([loadStatus(), loadQueue({ cursor })]);
    } catch (e) { fail(e); }
    finally { setBusy(''); focusAfterBulk(landed); }
  };

  const doSkip = async () => {
    /* THE REASON IS NOT OPTIONAL, and the API refuses an empty one. Asking for it
     * here as well means the refusal is not the first time anybody is told.
     *
     * It was a `window.prompt`, which could not enforce that: the box accepted
     * an empty string, closed, and the screen then had to explain the refusal
     * afterwards from the top of the page. The shared dialog will not close on
     * an empty answer at all, so the officer is told before anything happens
     * rather than after. */
    const reason = await confirm.ask({
      title: 'Why are these documents not going to the records system?',
      consequence: 'The reason is stored on each row and stays there. A skipped document with nothing beside it is '
        + 'indistinguishable at audit from one that was quietly lost.',
      confirmLabel: `Skip ${selectedIds.length} document${selectedIds.length === 1 ? '' : 's'}`,
      danger: true,
      reason: {
        label: 'Reason',
        placeholder: 'Duplicate of the copy already captured against the record',
        requiredMessage: 'A reason is required. Nothing has been taken off the queue.',
      },
    });
    if (reason === null) { focusAfterBulk(false); return; }
    setBusy('bulk'); setErr(null); setBulk(null);
    let landed = false;
    try {
      const r = await edrmsDrop.skip(selectedIds, reason.trim());
      setBulk(r); flash(r.detail); landed = true;
      await Promise.all([loadStatus(), loadQueue({ cursor })]);
    } catch (e) { fail(e); }
    finally { setBusy(''); focusAfterBulk(landed); }
  };

  const openLines = async (id: string) => {
    if (openFile === id) { setOpenFile(null); return; }
    setOpenFile(id);
    if (fileLines[id]) return;
    try {
      const r = await edrmsDrop.returnLines(id);
      setFileLines((m) => ({ ...m, [id]: r.lines }));
    } catch (e) { fail(e); }
  };

  /** A tile is a link into the queue. Clicking one filters the work list rather
   *  than opening a second list that could disagree with it. */
  /* A SUMMARY TILE OPENS THE QUEUE, which is on another tab now.
   *
   * Before the screen was split this scrolled down to the grid. Left as it was,
   * the click would have set a filter on a list nobody could see and looked
   * like a dead tile — the exact way breaking a screen into tabs loses a
   * feature. So it switches tab first and scrolls once the panel is mounted;
   * the scroll is kept because the queue tab is itself taller than a viewport
   * once a council has rows in it. */
  const TAB_KEYS = ['overview', 'queue', 'send', 'returns', 'settings'];
  const [tab, setTab] = useState<string>(() => rememberedTab('edrms-drop', TAB_KEYS));

  const filterTo = (s: string, note?: string) => {
    setFStatus(s); setQueueNote(note ?? null);
    setTab('queue');
    setTimeout(() => document.getElementById('edrms-queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };

  // ===========================================================================
  //  The queue grid
  // ===========================================================================

  /* THE TICK BOXES ARE THE GRID'S NOW, not this screen's.
   *
   * They were hand-rolled here first, and everything they got right is still
   * here: a document the records system already holds cannot be ticked, and its
   * disabled box says why rather than letting the API refuse a click that should
   * never have been offered (re-sending would make a SECOND record in the EDRMS
   * for one document, with its own record number and its own retention). What
   * has gone is the second copy of the machinery. Manage Request Types needed
   * the same behaviour, and a product whose rule is that the same thing works
   * the same way everywhere cannot carry two selection behaviours. See
   * `GridSelection` in DataGrid.tsx.
   *
   * OFFERED ONLY TO SOMEBODY WHO CAN ACTUALLY USE IT. This screen is READABLE on
   * disposal.view OR admin.config (requireRead in edrms.controller.ts) and that
   * is deliberate: a records officer has to be able to answer "where is that
   * document". Both bulk routes, POST drop/requeue and POST drop/skip, go
   * through requireWrite, which wants admin.config AND migration.run, the same
   * pair `canConfigure` is built from in App.tsx. Most of the roles that can
   * read this screen therefore hold neither button.
   *
   * They used to be given the whole apparatus anyway: a tick box on every row, a
   * select-all in the header, a running count, and two buttons that could never
   * be anything but greyed out. A control that cannot ever be used is not
   * information, it is a dead end — it puts fourteen extra tab stops in front of
   * a keyboard user on every page of the list, announces a count of a selection
   * that can do nothing, and offers a permanently disabled button with no
   * sentence anywhere saying why. Below, `selection` is undefined for those
   * roles, so the grid draws no tick-box column at all and the list reads as
   * what it is for them: a list. */
  const queueSelection: GridSelection = {
    selected: selectedIds,
    onChange: setSelectedIds,
    noun: 'document', nounPlural: 'documents',
    rowLabel: (r: EdrmsCapture) => r.title || r.captureToken,
    disabled: (r: EdrmsCapture) => (r.status === 'captured'
      ? `${r.title || r.captureToken} cannot be actioned. The records system already has custody of it.`
      : null),
    /* BOTH LEFT DEAD DELIBERATELY: they want TICKS in the queue below, not a
       field, and the line beside them says how many are selected. There is
       nothing to type and nowhere to put a cursor. */
    bar: () => (
      <>
        <button className="lg-btn--ghost" title="Tick at least one document in the queue below to put it back." disabled={!canConfigure || running || !selectedIds.length} onClick={() => { void doRequeue(); }}>
          Put back on the queue
        </button>
        <button className="lg-btn--ghost" title="Tick at least one document in the queue below to take it off." disabled={!canConfigure || running || !selectedIds.length} onClick={() => { void doSkip(); }}>
          Take off the queue…
        </button>
      </>
    ),
  };

  const queueCols: GridCol[] = [
    {
      key: 'title', label: 'Document',
      /* THE HEADER ROW IS THE SEARCH, and on this grid it runs on the SERVER:
         the list is keyset-paged, so a cell that filtered the page that came
         back would report "nothing matches" about documents that do. */
      filterCell: (
        <input className="lg-filter-input lg-fs-md" value={fText} placeholder="Title, container, token or record number" aria-label="Search by title, container, iConciergeCRM token or EDRMS record number" onChange={(e) => { setFText(e.target.value); setQueueNote(null); }} />
      ),
      render: (r: EdrmsCapture) => (
        <div>
          <div className="lg-fw-600 lg-text-ink">{r.title || <span className="lg-text-muted lg-italic">Untitled</span>}</div>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            <code>{r.captureToken}</code>{r.externalContainer ? ` · ${r.externalContainer}` : ''}
          </div>
        </div>
      ),
      value: (r: EdrmsCapture) => r.title || r.captureToken,
    },
    {
      key: 'registerCode', label: 'Register', width: 130,
      filterCell: (
        <input className="lg-filter-input lg-fs-md" value={fRegister} placeholder="e.g. DA" aria-label="Filter by register code" onChange={(e) => { setFRegister(e.target.value); setQueueNote(null); }} />
      ),
      value: (r: EdrmsCapture) => r.registerCode || '',
    },
    { key: 'securityMarking', label: 'Marking', width: 120, value: (r: EdrmsCapture) => r.securityMarking || 'council' },
    {
      key: 'status', label: 'Where it is', width: 230,
      filterCell: (
        <select className="lg-filter-input lg-fs-md" value={fStatus} aria-label="Filter by where the document is" onChange={(e) => { setFStatus(e.target.value); setQueueNote(null); }}>
          <option value="all">Everything</option>
          <option value="pending">Waiting to be written</option>
          {/* Not a status: a held document is a waiting one that carries a
              reason. Same expression as the Held tile above it. */}
          <option value="held">Held — waiting on a security mapping</option>
          <option value="written">Written — no answer</option>
          <option value="captured">Captured by the EDRMS</option>
          <option value="failed">Failed</option>
          <option value="rejected">Rejected by the EDRMS</option>
          <option value="skipped">Taken off the queue</option>
        </select>
      ),
      render: (r: EdrmsCapture) => <StatusChip label={STATUS_LABEL[r.status]} tone={toneOf(STATUS_TONE[r.status])} />,
      value: (r: EdrmsCapture) => STATUS_LABEL[r.status],
    },
    {
      key: 'statusDetail', label: 'What is happening',
      render: (r: EdrmsCapture) => {
        const words = r.status === 'captured'
          ? `The records system holds this as ${r.edrmsRecordNumber}. iConciergeCRM has stood back from it — it cannot be sent again, because a second copy would become a second record with its own retention.`
          : r.statusDetail || r.lastError
            || (r.status === 'written' ? 'In the outbox. The records system has not answered for it yet, so iConciergeCRM still holds custody.' : '');
        return words ? <span className="lg-fs-md lg-text-ink lg-edrms-drop-folder__text">{words}</span> : <span className="lg-text-muted">—</span>;
      },
      value: (r: EdrmsCapture) => r.statusDetail || r.lastError || '',
    },
    { key: 'queuedAt', label: 'Queued', width: 170, render: (r: EdrmsCapture) => fmtDateTime(r.queuedAt), value: (r: EdrmsCapture) => r.queuedAt },
    { key: 'writtenAt', label: 'Written', width: 170, defaultHidden: true, render: (r: EdrmsCapture) => fmtDateTime(r.writtenAt), value: (r: EdrmsCapture) => r.writtenAt || '' },
    { key: 'edrmsRecordNumber', label: 'EDRMS reference', width: 170, defaultHidden: true, value: (r: EdrmsCapture) => r.edrmsRecordNumber || '' },
    { key: 'documentPath', label: 'Written as', defaultHidden: true, value: (r: EdrmsCapture) => r.documentPath || '' },
  ];

  const staleCols: GridCol[] = [
    {
      key: 'title', label: 'Document',
      render: (r: EdrmsStaleCapture) => (
        <div>
          <div className="lg-fw-600 lg-text-ink">{r.title || <span className="lg-text-muted lg-italic">Untitled</span>}</div>
          <div className="lg-fs-sm lg-text-muted lg-mt-1"><code>{r.captureToken}</code></div>
        </div>
      ),
      value: (r: EdrmsStaleCapture) => r.title || r.captureToken,
    },
    { key: 'registerCode', label: 'Register', width: 130, value: (r: EdrmsStaleCapture) => r.registerCode || '' },
    {
      key: 'waiting', label: 'How long', width: 250,
      render: (r: EdrmsStaleCapture) => <StatusChip label={r.waiting} tone="warning" />,
      value: (r: EdrmsStaleCapture) => Number(r.waitedSeconds ?? 0),
    },
    { key: 'documentPath', label: 'Written into the outbox as', value: (r: EdrmsStaleCapture) => r.documentPath || '' },
    { key: 'writtenAt', label: 'Written', width: 170, render: (r: EdrmsStaleCapture) => fmtDateTime(r.writtenAt), value: (r: EdrmsStaleCapture) => r.writtenAt || '' },
  ];

  const batchCols: GridCol[] = [
    {
      key: 'status', label: 'Pass', width: 150,
      /* A reaped batch is 'failed', but "Failed" would read as a pass that tried
       * and could not — something to investigate. It was interrupted: the API
       * stopped while it was writing, its unwritten documents are back on the
       * queue, and the "What happened" column says so. Naming it is the
       * difference between a row a records officer can read past and one that
       * sends them looking for a fault that has already been repaired. */
      render: (b: EdrmsBatch) => <StatusChip label={b.status === 'finished' ? 'Finished' : b.status === 'refused' ? 'Refused'
          : b.reapedAt ? 'Interrupted' : b.status === 'failed' ? 'Failed' : 'Running'} tone={toneOf(b.status === 'finished' ? 'brand' : b.status === 'refused' ? 'warn' : b.reapedAt ? 'warn' : b.status === 'failed' ? 'bad' : 'off')} />,
      value: (b: EdrmsBatch) => (b.reapedAt ? 'interrupted' : b.status),
    },
    { key: 'startedAt', label: 'Started', width: 180, render: (b: EdrmsBatch) => fmtDateTime(b.startedAt), value: (b: EdrmsBatch) => b.startedAt },
    { key: 'environment', label: 'Written by', width: 130, value: (b: EdrmsBatch) => b.environment },
    { key: 'written', label: 'Written', width: 100, align: 'right', value: (b: EdrmsBatch) => b.written },
    {
      key: 'failed', label: 'Failed', width: 90, align: 'right',
      render: (b: EdrmsBatch) => (b.failed ? <StatusChip label={b.failed} tone="bad" /> : <span className="lg-text-muted">—</span>),
      value: (b: EdrmsBatch) => b.failed,
    },
    {
      key: 'skipped', label: 'Held', width: 90, align: 'right',
      render: (b: EdrmsBatch) => (b.skipped ? <StatusChip label={b.skipped} tone="warning" /> : <span className="lg-text-muted">—</span>),
      value: (b: EdrmsBatch) => b.skipped,
    },
    { key: 'bytes', label: 'Size', width: 110, align: 'right', render: (b: EdrmsBatch) => humanBytes(b.bytes), value: (b: EdrmsBatch) => Number(b.bytes ?? 0) },
    { key: 'detail', label: 'What happened', value: (b: EdrmsBatch) => b.detail || '' },
  ];

  // ===========================================================================
  //  Render
  // ===========================================================================

  const summary = status?.summary ?? null;
  const running = busy !== '';

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Information Management', 'EDRMS Drop Folder')} />
      <div className="lg-p-5">
        {/* THE NOTICE BLOCK, MOUNTED EMPTY ON THE FIRST RENDER.
            Both regions used to arrive already holding their first message,
            which is the one shape a live region cannot be announced in: the
            screen reader has to have been watching the node BEFORE its contents
            changed, and a node that did not exist a moment ago was not being
            watched. Every "12 documents put back on the queue" and every refusal
            this screen produced was therefore silent.
            It is also where focus is sent when a bulk action is refused, hence
            tabIndex={-1} on the wrapper: script-focusable, never a tab stop. */}
        <div ref={noticeRef} tabIndex={-1} className="lg-edrms-drop-folder__box">
          <div role="status" aria-live="polite">
            {flashRegion}
          </div>
          <div role="alert" aria-live="assertive">
            {err && <div className="lg-err">{err}</div>}
          </div>
        </div>

        {/* ---- WHAT IS ALWAYS ON THE SCREEN, WHATEVER TAB IS OPEN ---------
            Two things, and only two. A refusal is the screen not working, and a
            tab is not allowed to hide that; the one-line statement of what this
            module does is the sentence somebody needs before any tab means
            anything. Everything else belongs to a job and lives in one. */}
        {/* ONE SENTENCE VISIBLE, THE MECHANISM A CLICK AWAY. The temptation on a
            screen somebody calls overwhelming is to cut the explanations, and
            here that would be the wrong trade: what follows is why a council
            can trust that a document in their EDRMS is no longer being disposed
            of by LGERP. So the first sentence has to carry the whole meaning on
            its own, because most people will never open the rest — and the rest
            is kept word for word rather than summarised away. */}
        <div className="lg-mb-4 lg-edrms-drop-folder__prose">
          <b>Your council already has a records system, so iConciergeCRM hands documents to it rather than keeping them.</b>
          <Explainer summary="What happens to a document after it is written">
            Every document captured here is written — with its metadata beside it — into a folder your EDRMS's own
            ingestion already watches. When your records system answers with its record number, custody passes: from
            that moment iConciergeCRM stops proposing the record for disposal, and reports an erasure against it for your
            records team rather than carrying one out. Until then, iConciergeCRM still holds it.
          </Explainer>
        </div>

        {/* ================================================================
            1. THE STATE OF THE CONNECTION
            A refusal comes FIRST and is explained, not alarmed about. A test
            environment holding a copy of production's documents and pointing at
            production's ingestion folder would push the council's entire corpus
            through their EDRMS a second time — declining to do that is the
            safety working.
            ============================================================== */}
        {/* Live region on the wrapper, mounted empty. The claim is re-read after
            every save and every pass, so this news can arrive long after the
            screen has settled, and a region that mounts with it is not
            announced: "Nothing will be written from here" would then be a
            coloured box that a screen-reader user never hears about. */}
        <div role="status" aria-live="polite">
        {claimMismatch && (
          <div className="lg-mb-4 lg-edrms-drop-folder__wash">
            <div className="lg-fw-700 lg-fs-base lg-mb-2 lg-text-ink">
              <StatusChip label="Nothing will be written from here" tone="warning" />{' '}
              This drop folder belongs to the {claim?.environment} environment, and this is the {env?.label || env?.name} environment.
            </div>
            {env && !env.isProduction ? (
              <>
                A test environment is normally refreshed from production, so it holds a copy of every document the council
                has. If it wrote into the live ingestion folder, your EDRMS would receive the whole corpus a second time —
                duplicate records, duplicate record numbers and duplicate retention decisions. So a pass from here refuses
                instead, and that is deliberate rather than broken.
                <div className="lg-mt-2">
                  <b>To use the drop folder in this environment</b>, ask your administrator to declare a separate folder for
                  it in <code>EDRMS_DROP_ROOTS</code> in <i>this</i> environment's configuration file and restart the API.
                  A folder can only ever be claimed by one environment, and the claim is held in the folder itself —
                  because the way this goes wrong in practice is somebody copying a production configuration file onto a
                  test machine, which copies the settings with it.
                </div>
              </>
            ) : (
              <>The claim file in this folder names another install. Either a second iConciergeCRM is writing into the same folder,
                or this instance was restored from a copy of that one. Nothing will be written until the two agree —
                check with whoever manages the ingestion folder before clearing the claim.</>
            )}
            <div className="lg-mt-2 lg-text-muted">
              Claimed by <b className="lg-text-ink">{claim?.instanceKey}</b> on {fmtDateTime(claim?.claimedAt)}
              {claim?.build ? ` (build ${claim.build})` : ''} · claim file <code>{status?.claim?.file}</code>
            </div>
          </div>
        )}
        </div>

        {/* ---- AND THE REST, AS THE FOUR JOBS SOMEBODY ARRIVES TO DO -------
            This screen was one scroll two and a half viewports deep, of which
            the first screen and a half was prose and summary — so an officer
            coming to look at the queue read about a thousand words to reach it,
            every time. Nothing below has been removed or weakened. It has been
            put where it is used.

            THE BADGES ARE WHAT MAKES TABS SAFE HERE. Hiding a panel hides the
            problem it was reporting, so the two numbers that mean this
            integration has stopped working are carried ON THE STRIP: documents
            written and never answered for, and documents held by a security
            marking nobody has mapped. Both are visible from whichever tab is
            open, both are a number rather than a colour, and both sit on the
            tab that fixes them. */}
        <ScreenTabs remember="edrms-drop" value={tab} onChange={setTab} tabs={[
          {
            key: 'overview',
            label: 'Overview',
            badge: <TabBadge n={staleTotal} tone="warn" title="Documents written into the folder that no return line has ever answered for" />,
            lead: <>Whether the connection is on, where documents are on their way to your EDRMS, and anything that has gone unanswered.</>,
            render: () => (<>
              <div className="lg-edrms-drop-folder__panel">
                <div className="lg-group-head lg-edrms-drop-folder__box-2">The connection</div>
                {!status ? <div className="lg-text-muted">Loading…</div> : !anyRoots ? (
                  /* THE EMPTY STATE CARRIES THE ARGUMENT. A council that has not switched
                     this on gets the explanation and the one thing their administrator
                     has to do — not an empty grid. */
                  <div className="lg-fs-md lg-edrms-drop-folder__box-3">
                    <StatusChip label="No drop folder declared" tone="neutral" />
                    <div className="lg-mt-3 lg-text-ink lg-edrms-drop-folder__max-w-940">
                      No ingestion folder has been declared on this server, so the adapter cannot be switched on. Your
                      administrator sets <code>EDRMS_DROP_ROOTS</code> in the server's environment file to the folder your
                      EDRMS's ingestion watches, and restarts the API. Once it is declared it appears in the list here and
                      can be chosen.
                    </div>
                    <Explainer summary="Why you cannot type a folder path here">
                      <b>There is no text box for a path here and there must never be one.</b> This writer runs unattended and
                      on a schedule: a path typed into a browser and handed to it would be arbitrary file write on the
                      council's server.
                    </Explainer>
                  </div>
                ) : (
                  <>
                    <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
                      <Figure label="Adapter" value={cfg?.enabled ? 'On' : 'Off'} tone={cfg?.enabled ? 'plain' : 'warn'} />
                      <Figure label="This environment" value={env?.label || env?.name} />
                      <Figure label="Drop folder" value={chosenRoot ? chosenRoot.path : 'Not chosen'} />
                      <Figure label="Ingestion" value={PROFILE_LABEL[cfg?.profile ?? 'generic'] ?? cfg?.profile} />
                      <Figure label="Last written" value={fmtDateTime(summary?.last_written_at)} />
                      <Figure label="Last answered" value={fmtDateTime(summary?.last_returned_at)} />
                    </div>

                    <div className="lg-fs-md lg-text-ink lg-mb-3 lg-edrms-drop-folder__box-4">
                      {status.claim.detail}
                      {claim && !claimMismatch && (
                        <> Claimed by <b>{claim.instanceKey}</b> ({claim.environment}) on {fmtDateTime(claim.claimedAt)}.</>
                      )}
                    </div>

                    {chosenRoot && !chosenRoot.ok && (
                      <div className="lg-fs-md lg-text-ink lg-mb-3 lg-edrms-drop-folder__box-4">
                        <StatusChip label="Folder unusable" tone="warning" /> {chosenRoot.detail}
                      </div>
                    )}

                    <div className="lg-flex lg-wrap lg-gap-3 lg-items-center">
                      <label className="lg-fs-md lg-text-muted lg-fw-600">
                        Write into{' '}
                        <select className="lg-input lg-edrms-drop-folder__select" value={cfg?.rootId ?? ''} disabled={!canConfigure || running}
                          aria-label="Which declared drop folder this council's documents are written into"
                          onChange={(e) => { void saveConfig({ rootId: e.target.value }, 'Drop folder chosen.'); }}>
                          <option value="">Choose a folder…</option>
                          {status.roots.map((r) => (
                            <option key={r.id} value={r.id} disabled={!r.ok}>{r.path}{r.ok ? '' : ' — unusable'}</option>
                          ))}
                        </select>
                      </label>
                      <label className="lg-fs-md lg-inline-flex lg-items-center lg-gap-2">
                        <input type="checkbox" checked={!!cfg?.enabled} disabled={!canConfigure || running}
                          onChange={(e) => { void saveConfig({ enabled: e.target.checked }, e.target.checked
                            ? 'The adapter is on. Documents are queued as they are described, and written by each pass.'
                            : 'The adapter is off. Nothing is written, and nothing is queued.'); }} />
                        Send documents to the council's records system
                      </label>
                    </div>
                    {/* IS IT ACTUALLY RUNNING BY ITSELF?
                        The one question this screen could not answer. Everything about
                        the adapter is argued on the grounds that it is unattended, so
                        "the adapter is on" was never the whole answer — an adapter can
                        be on for eighteen months with nothing running it, which is
                        exactly the failure rule 4 describes. The server derives this
                        sentence; nothing here works it out from timestamps. */}
                    <div className="lg-mt-3 lg-edrms-drop-folder__prose" role="status" aria-live="polite">
                      <StatusChip label={status.automatic.on && !status.automatic.pausedUntil ? 'Running on its own' : 'Not running on its own'} tone={toneOf(status.automatic.on && !status.automatic.pausedUntil ? 'brand' : 'warn')} />{' '}
                      {status.automatic.detail}
                    </div>
                    <Explainer summary="Where this list of folders comes from">
                      These are the folders your administrator declared in the server's environment file. <b>A path cannot be
                      typed here</b>: this writer runs unattended and on a schedule, and letting a browser name the folder
                      would let anyone with this screen write anywhere on the server.
                    </Explainer>
                    {!canConfigure && (
                      <div className="lg-mt-2 lg-edrms-drop-folder__prose">
                        You can see how the council's documents are being sent, but not change it. Configuring the adapter
                        needs both the configuration and the data-movement permissions, because switching it on decides where
                        the council's records live.
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* ================================================================
                  2. THE NUMBERS THAT MATTER
                  "Written" and "captured" sit side by side and are never summed. The
                  stale figure is given its own block because it is the one that says
                  the integration has quietly stopped working.
                  ============================================================== */}
              <div className="lg-edrms-drop-folder__panel">
                <div className="lg-group-head lg-edrms-drop-folder__box-5">Where the council's documents are</div>
                <div className="lg-mb-3 lg-edrms-drop-folder__prose">Each number opens the Queue tab, filtered to it.</div>
                <div className="lg-flex lg-wrap lg-gap-3" role="status" aria-live="polite"
                  aria-label="How many documents are at each stage on their way to the records system">
                  <Tile label="Waiting to be written" value={summary?.pending} onClick={() => filterTo('pending')} />
                  <Tile label="Written — the EDRMS has not answered" value={summary?.written} onClick={() => filterTo('written')} />
                  <Tile label="Captured — the EDRMS holds these" value={summary?.captured} tone="brand" onClick={() => filterTo('captured')} />
                  {/* The tile and the list it opens are now the SAME expression —
                      platform.edrms_capture_is_held, which the summary view counts
                      through. It used to filter to every waiting document and
                      apologise for the difference underneath, which made the one
                      number on this screen that is a work list the one nobody could
                      act on. */}
                  <Tile label="Held — waiting on a security mapping" value={summary?.held} tone={summary?.held ? 'warn' : 'plain'}
                    onClick={() => filterTo('held', 'These are the documents waiting on a security marking nobody has mapped yet. '
                      + 'Map the marking on the "Send documents" tab and they are written on the next pass.')} />
                  <Tile label="Failed" value={summary?.failed} tone={summary?.failed ? 'bad' : 'plain'} onClick={() => filterTo('failed')} />
                  <Tile label="Rejected by the EDRMS" value={summary?.rejected} tone={summary?.rejected ? 'bad' : 'plain'} onClick={() => filterTo('rejected')} />
                  <Tile label="Taken off the queue" value={summary?.skipped} onClick={() => filterTo('skipped')} />
                </div>
                <div className="lg-mt-3 lg-edrms-drop-folder__prose">
                  <b>Written is not captured</b>, and the two are never added together.
                  <Explainer summary="Why written and captured are counted apart">
                    A document that has been written is in the folder — that proves it left, not
                    that your records system has it. Custody passes only when a return line names both iConciergeCRM's token and your
                    record number.
                  </Explainer>
                </div>
              </div>

              {/* ---- RULE 4, given its own weight --------------------------------
                  THE FIGURE IS THE BACKLOG, NOT THE PAGE. It was `rows.length` over a
                  query that ended LIMIT 500, printed here at 30px and repeated in the
                  sentence beside it. A council whose ingestion had quietly stopped a
                  month ago, with three thousand documents sitting in the outbox, read
                  500 — which looks like a bad afternoon rather than the thing it is,
                  and 500 is the direction that stops somebody escalating. The list is
                  still the 500 oldest, because that is the work-through order and the
                  payload has to be bounded somewhere; the notice under the grid says
                  which of the two the reader is looking at. */}
              <div className={`lg-edrms-drop-folder__panel ${(staleTotal) ? 'lg-edrms-drop-folder__div-i1--v1a' : 'lg-edrms-drop-folder__div-i1--v1b'}`}>
                <div className="lg-group-head lg-edrms-drop-folder__box-2">Written, and never answered for</div>
                <div className="lg-flex lg-items-baseline lg-gap-4 lg-wrap">
                  <div className={`lg-fw-800 lg-edrms-drop-folder__box-6 ${(staleTotal) ? 'lg-edrms-drop-folder__div-i2--v1a' : 'lg-edrms-drop-folder__div-i2--v1b'}`}>
                    {stale && stale.count == null ? '—' : num(staleTotal)}
                  </div>
                  <div className="lg-fs-md lg-text-ink lg-flex-1 lg-edrms-drop-folder__box-4 lg-edrms-drop-folder__div-i3" role="status" aria-live="polite">
                    {staleErr ? `The chase-up list could not be read, so the figure beside it is not the council's. ${staleErr}` : (stale?.detail || 'Loading the chase-up list…')}
                  </div>
                </div>
                {!!stale?.shown && (
                  <div className="lg-mt-3">
                    <CappedRegisterNotice shown={stale.shown} count={staleSize} noun="documents"
                      advice={<>The oldest are listed first, because that is the order to work through them in. Every one of them has the same cause and the same fix, so the ones off the end of this page are not a separate problem — chase the ingestion, run a read of the return folder, and the whole backlog clears together.</>} />
                    <DataGrid gridId="edrms-stale" columns={staleCols} rows={stale.rows} error={staleErr}
                      empty="Nothing has been waiting longer than the chase-after period." />
                  </div>
                )}
                <Explainer summary="What to check when documents go unanswered">
                  A document counts as unanswered after {stale?.staleAfterDays ?? cfg?.staleAfterDays ?? 14} day(s) — set in
                  the Settings tab. Nothing has been lost: iConciergeCRM still holds every one of these. What the list says is that
                  your ingestion is either not watching the outbox or not writing a return file, and that is the thing to
                  check before the list gets any longer.
                </Explainer>
              </div>
            </>),
          },
          {
            key: 'queue',
            label: 'Queue',
            badge: <TabBadge n={Number(summary?.pending || 0) + Number(summary?.written || 0)} title="Documents waiting to be written, or written and not yet answered for" />,
            lead: <>Every document on its way to the records system, and what has happened to each one.</>,
            render: () => (<>
              {/* ================================================================
                  6. THE WORK LIST
                  Its header row IS the search — GridChrome draws it, and the filters
                  run on the SERVER because this list is keyset-paged. A cell that
                  filtered the page that came back would report "nothing matches"
                  about documents that do.
                  ============================================================== */}
              <div id="edrms-queue" className="lg-group-head lg-mt-6" >Every document on its way to the records system</div>
              {queueNote && <div className="lg-mb-2 lg-edrms-drop-folder__prose">{queueNote}</div>}
              {/* MOUNTED EMPTY AND WRITTEN INTO. This element is in the DOM from the
                  first render whether or not a bulk action has ever run, because a
                  live region that arrives WITH its first message is not announced:
                  assistive technology has to have been watching the node before its
                  contents changed. Mounting it on `bulk` meant the one sentence that
                  says how many documents moved, and names the ones the API refused,
                  was never read out to the person who pressed the button.

                  It is also the focus destination after a bulk action (see
                  `focusBulkResult`), hence tabIndex={-1}: focusable by script, never a
                  tab stop of its own. The styling is on the inner element so an empty
                  region occupies nothing. */}
              <div ref={bulkResultRef} tabIndex={-1} role="status" aria-live="polite" className="lg-edrms-drop-folder__box">
                {bulk && (
                  <div className="lg-mb-3 lg-edrms-drop-folder__wash">
                    <div>{bulk.detail}</div>
                    {bulk.refused.length > 0 && (
                      <ul className="lg-p-0 lg-edrms-drop-folder__list">
                        {bulk.refused.map((r) => (
                          <li key={r.id} className="lg-mb-1">
                            {r.captureToken ? <code>{r.captureToken}</code> : r.id}: {r.detail}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
              <DataGrid
                gridId="edrms-queue"
                columns={queueCols}
                rows={rows}
                error={queueErr}
                serverFiltered
                empty={emptyState('Nothing is waiting to be swept.', 'Files appear here when somebody drops them into the council\'s drop folder. The sweep then files them against the right record, so the queue is normally empty.')}
                /* See the note on `queueSelection`: undefined, so no tick boxes at
                   all, for the roles the API would refuse anyway. */
                selection={canConfigure ? queueSelection : undefined}
              />
              {/* Keyset paging, not page numbers. This list is watched WHILE a pass is
                  running — rows change status underneath the reader — and an offset
                  page would show one document twice and skip another. */}
              <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-edrms-drop-folder__box-7">
                <span className="lg-fs-md lg-text-muted" role="status" aria-live="polite">
                  {busy === 'queue' ? 'Loading…' : `Showing ${rows.length} document(s)${back.length ? ` · page ${back.length + 1}` : ''}`}
                </span>
                <div className="lg-flex-1" />
                {/* PAGINATION, not a form: "Previous" on the first page and "Next" on
                    the last have nowhere to go, and neither is waiting on a field. The
                    line beside them says which page this is. */}
                <button className="lg-page-btn" title="You are on the first page, so there is nothing before this." disabled={!back.length || running}
                  onClick={() => { const prev = back[back.length - 1] ?? null; setBack((b) => b.slice(0, -1)); void loadQueue({ cursor: prev }); }}>
                  ‹ Previous
                </button>
                <button className="lg-page-btn" title="You are on the last page, so there is nothing after this." disabled={!nextCursor || running}
                  onClick={() => { setBack((b) => [...b, cursor]); void loadQueue({ cursor: nextCursor }); }}>
                  Next ›
                </button>
              </div>
              {/* The paragraph explains the tick boxes, so it is only shown to
                  somebody who has them. Read-only roles get the sentence that is
                  actually true for them: this list is a list. */}
              {canConfigure ? (
                <Explainer summary="Why a captured document has no tick box" className="lg-edrms-drop-folder__explainer-i4">
                  A document your records system has already captured cannot be put back on the queue, and its tick box is not
                  offered: custody has passed, and sending it again would create a <b>second record</b> in your EDRMS for one
                  document, two record numbers, two retention decisions, and no way to tell later which one you are meant to
                  keep. If the record in the EDRMS is wrong, it is fixed in the EDRMS.
                </Explainer>
              ) : (
                /* NOT a disclosure for a read-only role. This one explains why
                   the controls they came for are not on the screen, which is an
                   answer somebody needs without having to go looking for it. */
                <div className="lg-mb-5 lg-edrms-drop-folder__prose">
                  This list is here so you can answer <b>where is that document</b>. Putting a document back on the queue or
                  taking it off needs the <code>admin.config</code> and <code>migration.run</code> permissions together,
                  which is the same pair Export for EDRMS asks for, so those controls are not drawn here rather than being
                  offered and refused.
                </div>
              )}

            </>),
          },
          {
            key: 'send',
            label: 'Send documents',
            badge: <TabBadge n={summary?.held} tone="warn" title="Documents held because their security marking has no mapping — mapped on this tab" />,
            lead: <>Check what a pass would write, then write it. The check writes nothing at all.</>,
            render: () => (<>
              {/* ================================================================
                  3. CHECK FIRST, THEN RUN
                  The dry run is the primary button, exactly as it is on Export for
                  EDRMS. Nobody should push a council's corpus through their records
                  system to find out what shape it is.
                  ============================================================== */}
              <div className="lg-edrms-drop-folder__panel">
                <div className="lg-group-head lg-edrms-drop-folder__box-2">Check first, then write</div>
                <Explainer summary="What the check does, and does not do" className="lg-edrms-drop-folder__explainer-i5">
                  The check writes nothing at all — not a file, not a pass, not even a claim on the folder. It reports what
                  one pass would write, and which security markings are holding documents up.
                </Explainer>
                <div className="lg-flex lg-wrap lg-gap-3 lg-items-center">
                  <button className="lg-btn" disabled={running} onClick={() => { void doPreview(); }}>
                    {busy === 'preview' ? 'Checking…' : 'Check first (writes nothing)'}
                  </button>
                  {/* BOTH OF THE NEXT TWO ARE LEFT DEAD DELIBERATELY: `!cfg?.enabled` is
                      the drop folder switched off, which is the tick box and the
                      sentences on the settings tab of this same screen, not a field with
                      a value to supply. Writing into a folder the council has not
                      switched on is exactly the press that must not happen. */}
                  <button className="lg-btn--ghost" title="The drop folder is switched off, so switch it on in the settings tab first." disabled={running || !canConfigure || !cfg?.enabled} onClick={() => { void doRun(); }}>
                    {busy === 'run' ? 'Writing… this can take a while' : 'Write one pass'}
                  </button>
                  <button className="lg-btn--ghost" title="The drop folder is switched off, so switch it on in the settings tab first." disabled={running || !canConfigure || !cfg?.enabled} onClick={() => { void doBacklog(); }}>
                    {busy === 'backlog' ? 'Queueing…' : 'Queue the backlog'}
                  </button>
                  {/* Mounted empty, written into. A live region that appears at the
                      same moment as its text is not announced, which for a progress
                      message is the whole of its job. */}
                  <span role="status" aria-live="polite">
                    {busy === 'run' && <span className="lg-fs-md lg-text-muted">
                      One pass is running. It is safe to leave this screen; pressing the button again would not write anything twice.
                    </span>}
                  </span>
                </div>
                {!cfg?.enabled && anyRoots && (
                  <div className="lg-mt-3 lg-edrms-drop-folder__prose">
                    The adapter is off, so nothing is being written. Choose a folder and switch it on above; the check can
                    still be run, and will tell you what would happen.
                  </div>
                )}
                <Explainer summary="What “Queue the backlog” is for" className="lg-edrms-drop-folder__explainer-i6">
                  <b>Queue the backlog</b> is for the documents described <i>before</i> this was switched on. From the moment
                  it is on, a document is queued by being described — there is no separate step to remember — but nothing
                  queues what is already there, which on a council with twenty years of files is all of it.
                </Explainer>

                {/* ---- The dry run's answer ------------------------------------
                    The live region is the OUTER wrapper, always in the DOM; the rule
                    and the spacing stay on the inner element so an empty region draws
                    nothing. Mounting the region and its first message together is the
                    one shape assistive technology does not announce. */}
                <div role="status" aria-live="polite">
                {preview && (
                  <div className="lg-mt-4 lg-pt-4 lg-edrms-drop-folder__box-8">
                    <div className="lg-group-head lg-edrms-drop-folder__box-2">What one pass would do, and nothing has been written</div>
                    <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
                      <Figure label="Documents it would write" value={num(preview.wouldWrite)} />
                      <Figure label="Held by an unmapped marking" value={num(preview.unmappedMarkings.reduce((n, m) => n + m.documents, 0))}
                        tone={preview.unmappedMarkings.length ? 'warn' : 'plain'} />
                      <Figure label="Markings with no mapping" value={num(preview.unmappedMarkings.length)}
                        tone={preview.unmappedMarkings.length ? 'warn' : 'plain'} />
                      <Figure label="Written to" value={preview.destination?.path ?? 'Nowhere — no folder resolves'} />
                      <Figure label="Metadata" value={`${preview.sidecarFormat} sidecar · ${preview.manifestFormat} manifest`} />
                    </div>
                    {preview.refusal ? (
                      /* A REFUSAL IS A RESULT. It is the adapter's answer, rendered as
                         the sentence it is — not a red box that reads like a fault. */
                      <div className="lg-edrms-drop-folder__wash">
                        <b>A pass would not run.</b> {preview.refusal}
                      </div>
                    ) : (
                      <div className="lg-fs-md lg-text-ink lg-edrms-drop-folder__box-4">{preview.note}</div>
                    )}

                    {/* ==========================================================
                        4. RULE 3, MADE TRIVIAL
                        A confidential legal advice waits until the council says what
                        their EDRMS calls that access level, because a document sent
                        with no access control takes the ingestion's default, which on
                        most installs is everyone. So the fix is a text box, here,
                        beside the number.
                        ======================================================== */}
                    {preview.unmappedMarkings.length > 0 && (
                      <div className="lg-mt-4 lg-p-4 lg-edrms-drop-folder__panel-2">
                        <div className="lg-fs-base lg-fw-700 lg-text-ink lg-mb-2">
                          {preview.unmappedMarkings.length} security marking(s) are holding documents back
                        </div>
                        <div className="lg-mb-3 lg-text-ink lg-edrms-drop-folder__prose">
                          A confidential legal advice, a closed-session report and an ordinary works order are three different
                          things to your EDRMS's access control and one thing to a folder. Until you say what your records
                          system calls each marking, those documents wait — because a document sent with no access control
                          takes the ingestion's default, which on most installs is <i>everyone</i>. Type the name your EDRMS
                          uses and they are written on the next pass.
                        </div>
                        <table className="lg-table lg-edrms-drop-folder__max-w-720">
                          <thead>
                            <tr>
                              <th className="lg-th--last">Marking in iConciergeCRM</th>
                              <th className="lg-th--last lg-text-right" >Documents waiting</th>
                              <th className="lg-th--last">What your EDRMS calls it</th>
                            </tr>
                          </thead>
                          <tbody>
                            {preview.unmappedMarkings.map((m) => (
                              <tr key={m.marking}>
                                <td className="lg-td"><b>{m.marking}</b></td>
                                <td className="lg-td lg-text-right" >{num(m.documents)}</td>
                                <td className="lg-td">
                                  <input className="lg-input lg-mb-0" value={mapDraft[m.marking] ?? ''} disabled={!canConfigure || running} placeholder="e.g. Restricted" aria-label={`What the council's records system calls the security marking ${m.marking}`} onChange={(e) => setMapDraft((d) => ({ ...d, [m.marking]: e.target.value }))} />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <div className="lg-mt-3 lg-flex lg-gap-3 lg-items-center lg-wrap">
                          <button className="lg-btn" disabled={!canConfigure || running} onClick={() => { void saveMappings(); }}>
                            {busy === 'save' ? 'Saving…' : 'Save these mappings'}
                          </button>
                          <span className="lg-fs-sm lg-text-muted">
                            Saved into the access mapping on the Settings tab. Leave a box empty to decide it later.
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                </div>

                {/* ---- The pass that just ran ----------------------------------
                    Live region on the wrapper, mounted empty. See the dry run above. */}
                <div role="status" aria-live="polite">
                {lastRun && (
                  <div className="lg-mt-4 lg-pt-4 lg-edrms-drop-folder__box-8">
                    <div className="lg-group-head lg-edrms-drop-folder__box-2">The last pass from this screen</div>
                    {lastRun.status === 'refused' ? (
                      <div className="lg-edrms-drop-folder__wash"><b>The pass refused, and wrote nothing.</b> {lastRun.detail}</div>
                    ) : (
                      <>
                        <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
                          <Figure label="Written into the outbox" value={num(lastRun.written)} />
                          <Figure label="Held for a mapping" value={num(lastRun.skipped)} tone={lastRun.skipped ? 'warn' : 'plain'} />
                          <Figure label="Failed" value={num(lastRun.failed)} tone={lastRun.failed ? 'warn' : 'plain'} />
                          <Figure label="Size" value={humanBytes(lastRun.bytes)} />
                        </div>
                        <div className="lg-fs-md lg-text-ink lg-edrms-drop-folder__box-4">{lastRun.detail}</div>
                        {lastRun.rows.some((r) => r.status !== 'written') && (
                          <ul className="lg-p-0 lg-fs-md lg-text-ink lg-edrms-drop-folder__list-2">
                            {lastRun.rows.filter((r) => r.status !== 'written').slice(0, 20).map((r) => (
                              <li key={r.token} className="lg-mb-1">
                                <StatusChip label={r.status === 'held' ? 'Held' : 'Failed'} tone={toneOf(r.status === 'held' ? 'warn' : 'bad')} />{' '}
                                <b>{r.title || r.token}</b> — {r.detail}
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </div>
                )}
                </div>
              </div>

              {/* ---- Every pass, refusals included ---------------------------- */}
              <div className="lg-group-head lg-mt-2" >Passes on this server</div>
              <DataGrid gridId="edrms-batches" columns={batchCols} rows={batches} error={batchesErr}
                empty="No pass has run on this server yet." />

            </>),
          },
          {
            key: 'returns',
            label: 'Read answers',
            lead: <>Reading the return file your ingestion writes is the only way custody passes from iConciergeCRM to your EDRMS.</>,
            render: () => (<>
              {/* ================================================================
                  5. READING THE RETURN FILE
                  This is where custody actually passes. The lines that matched
                  NOTHING are the reason the module keeps every line, so they are
                  shown first and are never behind an expander.
                  ============================================================== */}
              <div className="lg-edrms-drop-folder__panel">
                <div className="lg-group-head lg-edrms-drop-folder__box-2">What the records system sent back</div>
                <Explainer summary="How a return file transfers custody" className="lg-edrms-drop-folder__explainer-i5">
                  Your ingestion writes a result file into the return folder naming iConciergeCRM's token and its own record number.
                  Reading it is the <b>only</b> way custody passes. A file is read once — the same file read again does
                  nothing — and every file is moved into <code>return/processed</code> afterwards rather than deleted, so a
                  disagreement about what your EDRMS said can be settled by reading what it actually sent.
                </Explainer>
                <div className="lg-flex lg-gap-3 lg-items-center lg-wrap">
                  <button className="lg-btn" disabled={running || !canConfigure} onClick={() => { void doReadReturns(); }}>
                    {busy === 'returns' ? 'Reading… this can take a while' : 'Read the return folder'}
                  </button>
                  {/* Mounted empty, written into. See the pass-running message above. */}
                  <span role="status" aria-live="polite">
                    {busy === 'returns' && <span className="lg-fs-md lg-text-muted">
                      Reading. Pressing the button again is harmless, each file is claimed by its checksum, so a second read applies nothing.
                    </span>}
                  </span>
                  {!cfg?.returnEnabled && (
                    <StatusChip label="Return files are switched off" tone="warning" />
                  )}
                </div>
                {!cfg?.returnEnabled && (
                  <div className="lg-mt-3 lg-edrms-drop-folder__prose">
                    With returns off, iConciergeCRM writes documents out and never takes custody of them: every one stays at
                    "written" and iConciergeCRM goes on behaving as though it owned the record. Switch them back on in Settings, or
                    ask your records team where their ingestion writes its result file.
                  </div>
                )}

                {/* Live region on the wrapper, mounted empty. See the dry run above. */}
                <div role="status" aria-live="polite">
                {lastRead && (
                  <div className="lg-mt-4 lg-pt-4 lg-edrms-drop-folder__box-8">
                    {lastRead.refused ? (
                      <div className="lg-edrms-drop-folder__wash"><b>Nothing was read.</b> {lastRead.detail}</div>
                    ) : (
                      <>
                        <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
                          <Figure label="Files read" value={num(lastRead.files.length)} />
                          <Figure label="Documents captured" value={num(lastRead.matched)} tone="plain" />
                          <Figure label="Lines that matched nothing" value={num(lastRead.unmatched)} tone={lastRead.unmatched ? 'warn' : 'plain'} />
                        </div>
                        <div className="lg-fs-md lg-text-ink lg-edrms-drop-folder__box-4">{lastRead.detail}</div>
                        {lastRead.files.map((f) => (
                          <div key={f.sha256 || f.fileName} className="lg-mt-3 lg-edrms-drop-folder__box-9">
                            <div className="lg-fw-700 lg-text-ink lg-fs-md">
                              {f.fileName}{' '}
                              <StatusChip label={f.status === 'read' ? 'Read' : f.status === 'partly_read' ? 'Partly read' : f.status === 'ignored' ? 'Already read before' : 'Could not be read'} tone={toneOf(f.status === 'read' ? 'brand' : f.status === 'ignored' ? 'off' : 'warn')} />
                            </div>
                            <div className="lg-fs-md lg-text-ink lg-mt-1 lg-edrms-drop-folder__box-10">{f.detail}</div>
                            <div className="lg-fs-sm lg-text-muted lg-mt-1">
                              {num(f.lineCount)} line(s) · {num(f.matched)} captured ·{' '}
                              <b className={`${(f.unmatched) ? 'lg-edrms-drop-folder__b-i8--v1a' : 'lg-edrms-drop-folder__b-i8--v1b'}`}>{num(f.unmatched)} matched nothing</b>
                              {f.movedTo ? <> · moved to <code>{f.movedTo}</code></> : ''}
                            </div>
                            {Object.entries(f.outcomes).filter(([k]) => k !== 'captured').length > 0 && (
                              <div className="lg-mt-2 lg-flex lg-gap-2 lg-wrap">
                                {Object.entries(f.outcomes).filter(([k]) => k !== 'captured').map(([k, n]) => (
                                  <StatusChip key={k} tone={toneOf(OUTCOME_TONE[k as EdrmsReturnOutcome] ?? 'warn')}
                                    label={`${n} × ${OUTCOME_LABEL[k as EdrmsReturnOutcome] ?? k}`} />
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                )}
                </div>

                {/* ---- Every return file ever read, and its lines --------------- */}
                <div className="lg-group-head lg-mt-5" >Return files read on this server</div>
                {returns.length === 0 ? (
                  <div className="lg-edrms-drop-folder__prose">
                    No return file has been read yet. Until one is, every document iConciergeCRM has written stays at "written" and
                    iConciergeCRM keeps custody of all of them.
                  </div>
                ) : returns.map((f) => (
                  <div key={f.id} className="lg-mb-2 lg-edrms-drop-folder__box-11">
                    <button type="button" onClick={() => { void openLines(f.id); }}
                      aria-expanded={openFile === f.id}
                      className="lg-w-full lg-text-left lg-pointer lg-edrms-drop-folder__btn">
                      <span className="lg-text-brand lg-mr-2 lg-fs-xs">{openFile === f.id ? '▼' : '▶'}</span>
                      <b className="lg-text-ink lg-fs-md">{f.fileName}</b>{' '}
                      <span className="lg-fs-sm lg-text-muted">
                        {fmtDateTime(f.readAt)} · {num(f.lineCount)} line(s) · {num(f.matched)} captured
                      </span>{' '}
                      {f.unmatched > 0
                        ? <StatusChip label={<>{num(f.unmatched)} matched nothing</>} tone="warning" />
                        : <StatusChip label="Every line matched" tone="progress" />}
                    </button>
                    {openFile === f.id && (
                      <div className="lg-edrms-drop-folder__box-12">
                        {f.detail && <div className="lg-fs-md lg-text-ink lg-mb-2 lg-edrms-drop-folder__box-10">{f.detail}</div>}
                        {!fileLines[f.id] ? <div className="lg-text-muted lg-fs-md">Loading the lines…</div> : (
                          <table className="lg-table lg-fs-md" >
                            <thead>
                              <tr>
                                <th className="lg-th lg-edrms-drop-folder__head-cell">Line</th>
                                <th className="lg-th lg-edrms-drop-folder__head-cell">What became of it</th>
                                <th className="lg-th lg-edrms-drop-folder__head-cell">iConciergeCRM token</th>
                                <th className="lg-th lg-edrms-drop-folder__head-cell">Their record number</th>
                                <th className="lg-th lg-edrms-drop-folder__head-cell">What the file said</th>
                              </tr>
                            </thead>
                            <tbody>
                              {fileLines[f.id].map((l) => (
                                <tr key={l.id}>
                                  <td className="lg-td lg-edrms-drop-folder__head-cell">{l.lineNo}</td>
                                  <td className="lg-td lg-edrms-drop-folder__head-cell">
                                    <StatusChip label={OUTCOME_LABEL[l.outcome] ?? l.outcome} tone={toneOf(OUTCOME_TONE[l.outcome] ?? 'warn')} />
                                    {l.detail && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-edrms-drop-folder__text">{l.detail}</div>}
                                  </td>
                                  <td className="lg-td lg-edrms-drop-folder__head-cell"><code>{l.captureToken || '—'}</code></td>
                                  <td className="lg-td lg-edrms-drop-folder__head-cell">{l.recordNumber || '—'}</td>
                                  <td className="lg-td lg-edrms-drop-folder__head-cell">
                                    {l.errorText && <div className="lg-text-ink">{l.errorText}</div>}
                                    {l.rawLine && <code className="lg-fs-sm lg-text-muted lg-edrms-drop-folder__code">{l.rawLine}</code>}
                                    {!l.errorText && !l.rawLine && <span className="lg-text-muted">—</span>}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        {/* THE ONE CAP ON THIS SCREEN THAT IS DELIBERATELY NOT PAGED.
                            A return file is read whole: this is what somebody is looking
                            at when they are asked "what did the EDRMS say about these
                            twenty-three documents", and paginating that answer is how the
                            twenty-fourth gets missed. The 20,000 is there against a file
                            nobody meant to send, not as a page size — so it does not get a
                            count endpoint of its own. It does not need one: the file's own
                            row already carries `lineCount`, written when the file was
                            read, so the screen can compare the two numbers it already
                            holds. Which is the point — the cap was silent, not unknowable.
                            A file this large is a mistake at the other end, and saying so
                            is more use than another page of it. */}
                        {/* The live region is mounted whether or not there is anything in
                            it, and the MESSAGE is what is conditional — role="status" only
                            announces a CHANGE to something already in the accessibility
                            tree, so a region inserted together with its own text announces
                            nothing. Same rule as CappedRegisterNotice.tsx, and
                            db/residentmoduletest.js asserts it. */}
                        <div role="status" aria-live="polite">
                          {fileLines[f.id] && f.lineCount > fileLines[f.id].length ? (
                            <Lead tone="plain" className="lg-edrms-drop-folder__lead-i9">
                              <b>This file has {num(f.lineCount)} lines and the first {num(fileLines[f.id].length)} are shown.</b>{' '}
                              A return file is meant to answer for one batch, so one this long is almost certainly a mistake at the
                              records system&rsquo;s end — a full export rather than a return. Every line in it has still been read
                              and acted on; what is missing is only the display. Check what produced the file before reading
                              anything into the lines below.
                            </Lead>
                          ) : null}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>),
          },
          {
            key: 'settings',
            label: 'Settings',
            lead: <>How the folder is written, and how the return file is read.</>,
            render: () => (!cfg ? <div className="lg-text-muted">Loading…</div>
              : <Settings cfg={cfg} canEdit={canConfigure && !running} onSave={saveConfig} />),
          },
          {
            key: 'cm-live',
            label: 'Content Manager (live)',
            lead: <>Send documents straight to OpenText Content Manager through its Service API, with the record number back on the item at once. The drop folder stays as the fallback.</>,
            render: () => <ContentManagerConnector canConfigure={canConfigure} />,
          },
        ]} />

      </div>
      {confirm.node}
    </div>
  );
}

/* =============================================================================
 * The pieces
 * ===========================================================================*/

/** One figure with its label. Deliberately not a chip: these are numbers a
 *  person reads, not statuses they scan. */
function Figure({ label, value, tone = 'plain' }: { label: string; value: ReactNode; tone?: 'plain' | 'warn' }) {
  return (
    <div>
      <div className="lg-fs-xs lg-text-muted lg-fw-700 lg-uppercase lg-edrms-drop-folder__figure-box">{label}</div>
      <div className={`lg-fs-xl lg-fw-700 lg-mt-1 ${(tone === 'warn') ? 'lg-edrms-drop-folder__div-i10--v1a' : 'lg-edrms-drop-folder__div-i10--v1b'}`}>{value ?? '—'}</div>
    </div>
  );
}

/** A count that is also a link into the work list. A real <button>, so it takes
 *  the app's focus ring and reads as the control it is; the number and the words
 *  are both in the accessible name, because a tile that meant something by its
 *  colour would mean nothing to half the people reading it. */
function Tile({ label, value, tone = 'plain', onClick }: {
  label: string; value: number | null | undefined; tone?: 'plain' | 'brand' | 'warn' | 'bad'; onClick: () => void;
}) {
  const n = Number(value ?? 0);
  const colour = tone === 'brand' ? PURPLE : tone === 'warn' ? 'var(--lg-orange-700)' : tone === 'bad' ? 'var(--lg-red-650-3)' : INK;
  return (
    <button type="button" onClick={onClick}
      aria-label={`${n.toLocaleString()} ${label}. Show these in the work list.`}
      className={`lg-pointer lg-text-left lg-edrms-drop-folder__tile-btn lg-edrms-drop-folder__button-i11 ${(tone === 'brand') ? 'lg-edrms-drop-folder__button-i11--v1a' : 'lg-edrms-drop-folder__button-i11--v1b'}`} style={cssVars({ '--lg-edrms-drop-folder-i11-border': cssPx(`1px solid ${tone === 'brand' ? BRAND_EDGE : BD}`) })}>
      <div className="lg-fw-800 lg-edrms-drop-folder__tile-box lg-edrms-drop-folder__div-i12" style={cssVars({ '--lg-edrms-drop-folder-i12-color': cssPx(colour) })}>{n.toLocaleString()}</div>
      <div className="lg-fs-sm lg-text-muted lg-fw-600 lg-mt-1 lg-edrms-drop-folder__tile-box-2">{label}</div>
    </button>
  );
}

/**
 * The configuration, closed by default.
 *
 * THERE IS NO TEXT BOX FOR A PATH IN HERE AND THERE MUST NEVER BE ONE — the
 * sentence is on the screen as well as in this comment, because the next person
 * asked for one deserves the reason rather than a refusal. Which folder is
 * chosen at the top of the screen, from the list the administrator declared.
 *
 * Everything is saved field by field. The API COALESCEs every column, so a
 * screen that sends one field cannot blank the other fifteen — the same
 * draft-preservation rule the rest of the product follows.
 */
function Settings({ cfg, canEdit, onSave }: {
  cfg: EdrmsDropConfig; canEdit: boolean; onSave: (patch: Partial<EdrmsDropConfig>, note: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<EdrmsDropConfig>(cfg);
  useEffect(() => { setDraft(cfg); }, [cfg]);

  const set = <K extends keyof EdrmsDropConfig>(k: K, v: EdrmsDropConfig[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const field = (label: string, hint: string, control: ReactNode) => (
    <div className="lg-edrms-drop-folder__settings-max-w-420 lg-edrms-drop-folder__div-i13">
      <div className="lg-label">{label}</div>
      {control}
      <div className="lg-hint lg-edrms-drop-folder__text">{hint}</div>
    </div>
  );

  const mapText = (m: Record<string, string>) => Object.entries(m).map(([k, v]) => `${k}=${v}`).join('\n');
  const [access, setAccess] = useState(mapText(cfg.accessControlMap));
  const [types, setTypes] = useState(mapText(cfg.recordTypeMap));
  useEffect(() => { setAccess(mapText(cfg.accessControlMap)); setTypes(mapText(cfg.recordTypeMap)); }, [cfg]);
  const parseMap = (s: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const line of s.split('\n')) {
      const at = line.indexOf('=');
      if (at <= 0) continue;
      const k = line.slice(0, at).trim();
      const v = line.slice(at + 1).trim();
      if (k && v) out[k] = v;
    }
    return out;
  };

  return (
    <div>
      <div className="lg-mb-4 lg-edrms-drop-folder__prose">
        <b>There is no text box for a path on this screen and there must never be one.</b> The list of folders comes
        from <code>EDRMS_DROP_ROOTS</code>, which an administrator sets in the server's environment file, because a
        path typed into a browser and handed to an unattended writer is arbitrary file write on the council's server.
      </div>

      <div className="lg-flex lg-wrap lg-gap-4 lg-items-end lg-mb-4">
        {field('Ingestion', 'Changes the SHAPE of what is written — field names, the manifest dialect, whether a completion marker is expected. Nothing else.', (
          <select className="lg-input lg-mb-0" value={draft.profile} disabled={!canEdit} aria-label="Which ingestion the drop folder is written for" onChange={(e) => set('profile', e.target.value as EdrmsDropConfig['profile'])}>
            {Object.entries(PROFILE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        ))}
        {field('Sidecar beside each document', 'The metadata file most ingestions are configured to trigger on. It is written AFTER the document, so a watcher never reads a sidecar whose document is not there yet.', (
          <select className="lg-input lg-mb-0" value={draft.sidecarFormat} disabled={!canEdit} aria-label="Sidecar format" onChange={(e) => set('sidecarFormat', e.target.value as EdrmsDropConfig['sidecarFormat'])}>
            <option value="json">JSON</option><option value="xml">XML</option><option value="none">None</option>
          </select>
        ))}
        {field('Manifest per batch', 'Keep at least one of the sidecar and the manifest: a document written with neither is a FILE, not a record, and an ingestion that takes it invents the metadata from the filename.', (
          <select className="lg-input lg-mb-0" value={draft.manifestFormat} disabled={!canEdit} aria-label="Manifest format" onChange={(e) => set('manifestFormat', e.target.value as EdrmsDropConfig['manifestFormat'])}>
            <option value="csv">CSV</option><option value="tsv_utf16">Tab-separated, UTF-16</option><option value="none">None</option>
          </select>
        ))}
      </div>

      <div className="lg-flex lg-wrap lg-gap-4 lg-items-end lg-mb-4">
        {field('Folder layout', 'A watcher usually wants flat. The other two are for a person checking the folder over somebody\'s shoulder.', (
          <select className="lg-input lg-mb-0" value={draft.folderLayout} disabled={!canEdit} aria-label="Folder layout" onChange={(e) => set('folderLayout', e.target.value as EdrmsDropConfig['folderLayout'])}>
            {Object.entries(LAYOUT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        ))}
        {field('Documents per pass', 'Between 1 and 2000. A pass holds a batch open while it runs and a council\'s corpus is six figures, so the queue is worked off in passes rather than one run.', (
          <input type="number" min={1} max={2000} className="lg-input lg-mb-0" value={draft.batchSize} disabled={!canEdit} aria-label="How many documents one pass writes" onChange={(e) => set('batchSize', Number(e.target.value))} />
        ))}
        {field('Chase after', 'Days. This is the number that decides when a document written into the outbox and never answered for reaches the chase-up list — the difference between finding out in a fortnight and finding out at audit.', (
          <input type="number" min={1} max={365} className="lg-input lg-mb-0" value={draft.staleAfterDays} disabled={!canEdit} aria-label="How many days before an unanswered document reaches the chase-up list" onChange={(e) => set('staleAfterDays', Number(e.target.value))} />
        ))}
      </div>

      <div className="lg-items-start lg-flex lg-edrms-drop-folder__settings-row-box">
        <label className="lg-fs-md lg-inline-flex lg-items-start lg-gap-2 lg-edrms-drop-folder__settings-max-w-420">
          <input type="checkbox" checked={draft.completionMarker} disabled={!canEdit}
            onChange={(e) => set('completionMarker', e.target.checked)} />
          <span>Write a <code>.done</code> marker after each document<br />
            <span className="lg-hint">For an ingestion that wants an explicit signal rather than trusting the order files appear in.</span>
          </span>
        </label>
        <label className="lg-fs-md lg-inline-flex lg-items-start lg-gap-2 lg-edrms-drop-folder__settings-max-w-460">
          <input type="checkbox" checked={draft.requireAccessMapping} disabled={!canEdit}
            onChange={(e) => set('requireAccessMapping', e.target.checked)} />
          <span>Hold a document whose security marking has no mapping<br />
            <span className="lg-hint">Turn this off only where the council has decided, in writing, that the ingestion's default access is right
              for confidential material — on most installs that default is <i>everyone</i>.</span>
          </span>
        </label>
        <label className="lg-fs-md lg-inline-flex lg-items-start lg-gap-2 lg-edrms-drop-folder__settings-max-w-420">
          <input type="checkbox" checked={draft.returnEnabled} disabled={!canEdit}
            onChange={(e) => set('returnEnabled', e.target.checked)} />
          <span>Read return files<br />
            <span className="lg-hint">With this off, iConciergeCRM writes documents out and never takes custody of them — every one stays at "written".</span>
          </span>
        </label>
        <label className="lg-fs-md lg-inline-flex lg-items-start lg-gap-2 lg-edrms-drop-folder__settings-max-w-460">
          <input type="checkbox" checked={draft.autoRun} disabled={!canEdit}
            onChange={(e) => set('autoRun', e.target.checked)} />
          <span>Write and read on their own, without anybody pressing a button<br />
            <span className="lg-hint">On by default, and the whole point of the adapter: a document captured on Tuesday is a record in your
              records system on Tuesday. Turn it off only if your records team would rather choose the moment — with this off, nothing
              is written and no return file is read until somebody presses "Run one pass now".</span>
          </span>
        </label>
      </div>

      <div className="lg-group-head lg-edrms-drop-folder__settings-box">The column names in their return file</div>
      <div className="lg-mb-3 lg-edrms-drop-folder__prose">
        Every ingestion spells these differently and none of them will change for us. Matched case- and
        space-insensitively. The token and the record number are both required: our token with no record number is an
        acknowledgement, and an acknowledgement is not custody.
      </div>
      <div className="lg-flex lg-wrap lg-gap-4 lg-items-end lg-mb-4">
        {field('iConciergeCRM token column', 'Required.', (
          <input className="lg-input lg-mb-0" value={draft.returnTokenColumn} disabled={!canEdit} aria-label="The column in their return file holding iConciergeCRM's token" onChange={(e) => set('returnTokenColumn', e.target.value)} />
        ))}
        {field('Record number column', 'Required. Custody passes on this value.', (
          <input className="lg-input lg-mb-0" value={draft.returnNumberColumn} disabled={!canEdit} aria-label="The column in their return file holding the EDRMS record number" onChange={(e) => set('returnNumberColumn', e.target.value)} />
        ))}
        {field('Link column', 'Optional. Leave empty if their file has none.', (
          <input className="lg-input lg-mb-0" value={draft.returnUriColumn ?? ''} disabled={!canEdit} aria-label="The column in their return file holding a link to the record" onChange={(e) => set('returnUriColumn', e.target.value)} />
        ))}
        {field('Checksum column', 'Optional, and worth asking for: a checksum that is not what iConciergeCRM wrote means the bytes in the EDRMS are not the bytes we sent, and custody is refused rather than passed to the wrong record.', (
          <input className="lg-input lg-mb-0" value={draft.returnChecksumColumn ?? ''} disabled={!canEdit} aria-label="The column in their return file holding the checksum" onChange={(e) => set('returnChecksumColumn', e.target.value)} />
        ))}
        {field('Error column', 'Optional. Where their ingestion says why it refused a document.', (
          <input className="lg-input lg-mb-0" value={draft.returnErrorColumn ?? ''} disabled={!canEdit} aria-label="The column in their return file holding a rejection reason" onChange={(e) => set('returnErrorColumn', e.target.value)} />
        ))}
      </div>

      <div className="lg-group-head lg-edrms-drop-folder__settings-box">Security markings, and what their EDRMS calls them</div>
      <div className="lg-mb-2 lg-edrms-drop-folder__prose">
        One per line, as <code>marking=what your EDRMS calls it</code>. The quickest way to fill this in is the check
        at the top of the screen, which lists only the markings that are actually holding documents up.
      </div>
      <textarea className="lg-input lg-mb-3 lg-edrms-drop-folder__settings-textarea" value={access} disabled={!canEdit}
        aria-label="Security marking to EDRMS access level, one per line"
        onChange={(e) => setAccess(e.target.value)} />

      <div className="lg-group-head lg-edrms-drop-folder__settings-box">Register fallbacks for their record type</div>
      <div className="lg-mb-2 lg-edrms-drop-folder__prose">
        One per line, as <code>register=their record type</code>. A fallback, not a second answer: where a record type
        already carries an EDRMS record type, that wins.
      </div>
      <textarea className="lg-input lg-mb-3 lg-edrms-drop-folder__settings-textarea" value={types} disabled={!canEdit}
        aria-label="Register code to EDRMS record type, one per line"
        onChange={(e) => setTypes(e.target.value)} />

      <button className="lg-btn" disabled={!canEdit}
        onClick={() => {
          void onSave({
            profile: draft.profile, sidecarFormat: draft.sidecarFormat, manifestFormat: draft.manifestFormat,
            completionMarker: draft.completionMarker, folderLayout: draft.folderLayout,
            batchSize: draft.batchSize, staleAfterDays: draft.staleAfterDays,
            requireAccessMapping: draft.requireAccessMapping,
            accessControlMap: parseMap(access), recordTypeMap: parseMap(types),
            returnEnabled: draft.returnEnabled, autoRun: draft.autoRun,
            returnTokenColumn: draft.returnTokenColumn, returnNumberColumn: draft.returnNumberColumn,
            returnUriColumn: draft.returnUriColumn ?? '', returnChecksumColumn: draft.returnChecksumColumn ?? '',
            returnErrorColumn: draft.returnErrorColumn ?? '',
          }, 'Settings saved.');
        }}>
        Save settings
      </button>
    </div>
  );
}
