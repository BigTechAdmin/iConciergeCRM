import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { api } from './api';
import { PURPLE, BD, StatusChip, cssVars, cssPx } from './ui';
import './styles/screens/batch5.css';

/* =============================================================================
 * THE ONE CONTROL FOR SAYING WHERE A RECORD FILES.
 *
 * ============================ WHY THERE IS ONLY ONE =========================
 *
 * A NSW local-government records specialist, in her own words:
 *
 *     "I'm still really struggling to search using these methods that you've
 *      created. Can you simplify the way a user maps a retention or a
 *      classification against an item within a module… It doesn't matter where
 *      you are in the system, the way you map to the disposal/classification
 *      must be the same and clear."
 *
 * There used to be four controls doing this job — the picker inside the mapping
 * form, the schedule search beside it, the per-document override's own inline
 * list, and the "which of these files here" chooser. Four screens, four
 * orderings, four ideas of what a person may choose and what a heading is. A fix
 * applied to one of them was a fix applied to one of them.
 *
 * So there is now exactly one, and db/typemappingtest.js FAILS if a second ever
 * appears in apps/web/src: nothing but this file may call `api.classifications`,
 * `api.classificationScheme` or `api.scheduleClasses`. That assertion is the
 * only thing that keeps "the same everywhere" true a year from now.
 *
 * ==================== WHY IT OPENS ON BROWSE, NOT ON SEARCH =================
 *
 * Free-text search across 1,472 classifications was the primary interaction, and
 * it was CONFIDENTLY WRONG. Typing "Abandoned Vehicles" on a Service Request
 * Type answered, with a "Use this" button beside each:
 *
 *     028.08.02.01  Acquisition of vehicles and vehicle accessories
 *     028.08.01.01  Incidents involving vehicles maintained or used by the org
 *     028.08.04.02  Use of vehicles not involving financial arrangements
 *     028.08.07.01  Disposal of vehicles                    … nine more
 *
 * Every one of those is GA 28 › FLEET MANAGEMENT — the council's OWN utes and
 * trucks. An abandoned vehicle on a street is core local government business and
 * belongs under FA450. A records officer would catch it; the customer-service
 * supervisor who actually configures a request type would not, and every
 * abandoned-vehicle report that council ever takes would be filed under fleet
 * management for ever with nothing anywhere complaining.
 *
 * The scheme is not a haystack. It is a SHALLOW TREE WITH PLAIN-ENGLISH TOPS —
 * FA450 has twenty-two functions, and anybody can pick from twenty-two named
 * functions:
 *
 *     450.01 AMALGAMATIONS AND BOUNDARY CHANGES   450.12 ENVIRONMENTAL MANAGEMENT
 *     450.02 ANIMAL WELFARE                       450.17 LAWS, ENFORCEMENT, …
 *     450.09 DEVELOPMENT AND BUILDING CONTROLS    450.21 ROADS AND TRANSPORT
 *     450.11 EMERGENCY SERVICES                   450.22 WASTE MANAGEMENT   …
 *
 * So BROWSE is the primary path — authority › function › activity › class, with
 * breadcrumbs, a way back and the count of classes inside every heading — and
 * SEARCH is the secondary one, one tab away, with the authority and the full
 * path on every result so that "GA 28 › FLEET MANAGEMENT" reads as the warning
 * it is.
 *
 * ===================== WHAT THE SERVER DOES AND THIS DOES NOT ===============
 *
 *   THE RANKING is the server's (migration 0229 + TypeMappingService). Which
 *   authority is likely for this register, which is unlikely, which one the
 *   browse opens on and why — all of it arrives as data with a reason attached.
 *   Nothing here re-sorts a list or decides an authority is irrelevant.
 *
 *   THE RETENTION SENTENCE is the server's, built once by
 *   apps/api/src/disposal/disposal.vocabulary.ts and shipped ready to print. A
 *   second phrasing written here would be a second chance to render one leg of a
 *   two-leg class, which is a destruction date up to eighteen years early. Where
 *   a class runs from several dates, EVERY leg is printed with the authority's
 *   own fold ("whichever is later").
 *
 *   THE SCHEME IS NEVER SHIPPED TO THE BROWSER. Nothing here filters a list; one
 *   level, or one page of results, at a time.
 *
 * ========================= WHAT IS REFUSED, AND HOW =========================
 *
 *   A HEADING CAN NEVER BE CHOSEN. It is structure — a function or an activity,
 *   carrying no retention period and authorising nothing. It is grey, it has a
 *   count and a way in, it carries NO warning paragraph, and the one sentence
 *   explaining what a heading is appears ONCE above the list rather than on
 *   every row. (The server refuses one too, at the point it would be saved.)
 *
 *   A SUGGESTION CANNOT BE TAKEN IN ONE CLICK. When the picker seeds its own
 *   search with the record type's name, the rows are labelled as guesses and
 *   their button says "Look at this…", which opens the class in full — path,
 *   scope note, authority, retention — with the choosing button THERE. A wrong
 *   classification that arrives looking decided is worse than an empty field,
 *   because nobody goes back to check it.
 *
 * ---- Chrome ----------------------------------------------------------------
 * ONE header row, which is the mode toggle and (in search mode) the search box
 * itself. Nothing above it: no second search bar, no rule, no toolbar band.
 * Brand tokens only, never a literal brand hex. Every row is a real <button> so
 * the tree is reachable by keyboard, with arrow keys, Home/End and Escape on top
 * of ordinary tabbing (WCAG 2.2 AA).
 * ===========================================================================*/




/**
 * THE CLASS'S FULL REFERENCE, WITHOUT SAYING THE AUTHORITY TWICE.
 *
 * Every published class carries its authority in its own number — 'FA450-12.01'
 * — so pasting the authority in front gives "FA450 FA450-12.01", which a records
 * officer reads and immediately distrusts. A class a COUNCIL created by hand may
 * not be prefixed, and then the authority genuinely is missing. Mirrors
 * `classRef` in apps/api/src/disposal/disposal.sql.ts.
 */
export function classRef(authority?: string | null, classNo?: string | null): string {
  const a = String(authority ?? '').trim();
  const n = String(classNo ?? '').trim();
  if (!n) return a;
  return !a || n.toUpperCase().startsWith(a.toUpperCase()) ? n : `${a} ${n}`;
}

/**
 * WHERE AN ENTRY SITS, as one line.
 *
 * "Key records" is the name of eight different classifications in the shipped
 * schemes. On its own it answers nothing; under "450 Local Government › 450.12
 * ENVIRONMENTAL MANAGEMENT" it does. The path comes from the server (migration
 * 0224 stores it) rather than being reassembled here, because the authority's own
 * parent links do not always agree with its numbers — the parent of 450.10.01 is
 * written 450.1 — and a path guessed from the dots silently drops a whole
 * function out of the breadcrumb.
 */
export function PathLine({ path, authority }: {
  path?: Array<{ number: string; name: string }> | null; authority?: string | null;
}) {
  const p = path ?? [];
  if (!p.length && !authority) return null;
  return (
    // No opacity trick to make it "quieter": MUT on white is 5.9:1 and fading it
    // takes an 11px line under the 4.5:1 WCAG 1.4.3 floor. Size and colour do the
    // work; the contrast does not get to be the thing that gives.
    <div className="lg-fs-xs lg-text-muted lg-mt-1">
      {/* THE AUTHORITY, FIRST AND ALWAYS. It is the half of the path that makes
          "028.08.02.01 Acquisition of vehicles" legible as somebody else's
          filing cabinet rather than as an answer. */}
      {authority && <span className="lg-fw-700 lg-classification-chooser__mono">{authority}</span>}
      {p.map((a, i) => (
        <span key={a.number}>
          {(i > 0 || authority) && <span aria-hidden="true"> › </span>}
          <span className="lg-classification-chooser__mono">{a.number}</span> {a.name}
        </span>
      ))}
    </div>
  );
}

/** How relevant this authority is to what is being classified, in one chip. */
function AffinityChip({ affinity, recordLabel }: { affinity?: string | null; recordLabel?: string | null }) {
  const what = recordLabel ? String(recordLabel).toLowerCase() : 'this kind of record';
  if (affinity === 'likely') return <StatusChip label={<>Usual authority for {what}</>} tone="progress" />;
  if (affinity === 'unlikely') return <StatusChip label={<>Not usually {what}</>} tone="warning" />;
  return null;
}

export type ChooserMode = 'browse' | 'search' | 'schedule';

/* ===========================================================================
 * THE CONTROL.
 * ========================================================================= */
export function ClassificationChooser({
  value, onPick, disabled, entityCode, register, suggestFor,
  allowSchedule, onPickSchedule, mode: modeProp, onMode, open: openProp, onClose,
}: {
  /** The classification currently chosen, or null. */
  value: any | null;
  /** Chosen, or cleared. Never called with a heading — one cannot be reached. */
  onPick: (c: any | null) => void;
  disabled?: boolean;
  /** What is being classified. Either is enough; both is fine. They rank the
   *  authorities and decide where the browse opens (migration 0229). */
  entityCode?: string | null;
  register?: string | null;
  /** The record type's own name. Seeds SUGGESTIONS — labelled as guesses, and
   *  never selectable in one click. */
  suggestFor?: string | null;
  /** Offer the retention schedule as a third way in — for the council that
   *  sentences without a business classification scheme at all. */
  allowSchedule?: boolean;
  onPickSchedule?: (c: any) => void;
  /** Optional controlled mode, so a caller's own "change the schedule" button
   *  opens THIS control rather than a second one of its own. */
  mode?: ChooserMode;
  onMode?: (m: ChooserMode) => void;
  /**
   * FORCE THE PANEL OPEN even though something is already chosen.
   *
   * The one caller that needs it is the mapping form's "Change the schedule",
   * which has to reach the retention-schedule tab WITHOUT throwing away the
   * classification first. Without this it would have to grow a search box of its
   * own, which is exactly how this product came to have three pickers.
   */
  open?: boolean;
  /** Left the panel with the existing choice untouched. */
  onClose?: () => void;
}) {
  const [modeState, setModeState] = useState<ChooserMode>('browse');
  /** Opened by the "Change" button on the chosen card. `openProp` is the same
   *  thing asked for from outside; either one shows the panel. */
  const [openState, setOpenState] = useState(false);
  const mode = modeProp ?? modeState;
  const setMode = (m: ChooserMode) => { setModeState(m); onMode?.(m); };

  const [scheme, setScheme] = useState<any | null>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  /* Every load in here ended in `setRows([])` or `setSched([])`, so a refused or
     broken read of the scheme drew "Nothing below this entry." or "Nothing in
     the scheme matches" — a picker telling a records officer the class they are
     looking for does not exist, when in fact it was never asked for. */
  const [err, setErr] = useState<string | null>(null);
  const [trail, setTrail] = useState<any[]>([]);     // breadcrumb, deepest last
  const [q, setQ] = useState('');
  /** True while the box still holds the record type's own name and nobody has
   *  typed. It is the difference between "here is what you asked for" and "here
   *  is a guess to check", and the list says which. */
  const [seeded, setSeeded] = useState(false);
  /** A class being LOOKED AT before it can be taken. The suggestion path. */
  const [inspect, setInspect] = useState<any | null>(null);
  const [sched, setSched] = useState<any[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const uid = useId();

  const ctx = { entityCode: entityCode || undefined, register: register || undefined };

  /* ---- WHERE THE BROWSE OPENS, and why ------------------------------------
   * Asked once, of the server, which is the only thing that knows the affinity.
   * The answer carries the reason in words: a ranking with no reason on it is
   * indistinguishable from a bug, and the first question a records specialist
   * asks about a re-ordered list is who decided. */
  useEffect(() => {
    let live = true;
    api.classificationScheme(ctx)
      .then((s: any) => {
        if (!live) return;
        setScheme(s);
        if (s?.openAt) { setTrail([{ ...s.openAt, id: s.openAt.authorityId }]); loadLevel(s.openAt.number, s.openAt.authorityId); }
        else loadLevel(null, null);
      })
      /* DELIBERATE: this call only decides WHERE the browse opens. If it cannot
         be answered the picker still works from the top of the tree, and the
         level load below is what reports anything genuinely wrong. */
      .catch(() => { if (live) loadLevel(null, null); });
    return () => { live = false; };
  }, [entityCode, register]);

  /** One level of the tree. `parent` null means the authorities themselves. */
  const loadLevel = (parent: string | null, authorityId: string | null) => {
    setBusy(true); setInspect(null); setErr(null);
    api.classifications(parent
      ? { parent, authorityId: authorityId || undefined, limit: 400, ...ctx }
      : { roots: true, limit: 100, ...ctx })
      .then((r) => setRows(r || []))
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); })
      .finally(() => setBusy(false));
  };

  /* ---- SEARCH ------------------------------------------------------------
   * Debounced, and a response is DISCARDED if another keystroke has been typed
   * since it was asked for. Without that, a slow answer to "450" lands after a
   * fast answer to "450.12" and the list silently goes back to the wrong thing. */
  useEffect(() => {
    if (mode !== 'search') return;
    if (!q.trim()) { setRows([]); setErr(null); return; }
    let live = true;
    setBusy(true); setErr(null);
    const t = setTimeout(() => {
      api.classifications({ q: q.trim(), limit: 40, ...ctx })
        .then((r) => { if (live) setRows(r || []); })
        .catch((e: any) => { if (live) { setRows([]); setErr(e?.message || String(e)); } })
        .finally(() => { if (live) setBusy(false); });
    }, 180);
    return () => { live = false; clearTimeout(t); };
  }, [q, mode, entityCode, register]);

  useEffect(() => {
    if (mode !== 'schedule') return;
    let live = true;
    setBusy(true); setErr(null);
    const t = setTimeout(() => {
      api.scheduleClasses({ q: q.trim(), limit: 30 })
        .then((r) => { if (live) setSched(r || []); })
        .catch((e: any) => { if (live) { setSched([]); setErr(e?.message || String(e)); } })
        .finally(() => { if (live) setBusy(false); });
    }, 180);
    return () => { live = false; clearTimeout(t); };
  }, [q, mode]);

  /** Open the search with the record type's own name in it — as a SUGGESTION. */
  const openSearch = (withSeed: boolean) => {
    setMode('search'); setInspect(null);
    const seed = String(suggestFor ?? '').trim();
    if (withSeed && !q && seed) { setQ(seed); setSeeded(true); } else setSeeded(false);
  };

  const openBrowse = () => {
    setMode('browse'); setInspect(null); setSeeded(false);
    const t = trail[trail.length - 1];
    loadLevel(t ? t.number : null, t ? (t.authorityId || t.id) : null);
  };

  const drill = (r: any) => {
    setTrail((t) => [...t, r]);
    setMode('browse');
    loadLevel(r.number, r.authorityId || r.authority_id || null);
  };
  const upTo = (i: number) => {
    const next = trail.slice(0, i + 1);
    setTrail(next);
    const t = next[next.length - 1];
    loadLevel(t ? t.number : null, t ? (t.authorityId || t.id) : null);
  };
  const toTop = () => { setTrail([]); loadLevel(null, null); };

  const take = (r: any) => {
    if (!r?.selectable) return;              // a heading can never be chosen
    onPick(r); setInspect(null); setSeeded(false); setOpenState(false); onClose?.();
  };

  /* ---- KEYBOARD ------------------------------------------------------------
   * Every row is a real <button>, so tabbing already works and Enter already
   * activates. This adds what a person expects of a TREE on top of that: arrows
   * to move, Home/End to jump, Escape to come back up a level. It moves FOCUS
   * rather than a highlight, so what the screen reader announces and what the
   * eye is on cannot disagree. */
  const onListKey = (e: React.KeyboardEvent) => {
    const btns = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-row]') ?? []);
    if (!btns.length) return;
    const at = btns.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[Math.min(at + 1, btns.length - 1)]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); btns[Math.max(at - 1, 0)]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); btns[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); btns[btns.length - 1]?.focus(); }
    else if (e.key === 'Escape' && mode === 'browse' && trail.length) { e.preventDefault(); upTo(trail.length - 2); }
  };

  /* ======================================================================
   *  ALREADY CHOSEN — the resting state.
   * ==================================================================== */
  const panelOpen = !value || openProp === true || openState;

  if (value && !panelOpen) {
    return (
      <div className="lg-classification-chooser__box lg-classification-chooser__div-i1">
        <div className="lg-fs-base lg-fw-700 lg-text-brand">
          <span className="lg-classification-chooser__mono">{value.number}</span> {value.name}
        </div>
        <PathLine path={value.path} authority={value.classificationAuthority} />
        {value.phrase && <div className="lg-fs-md lg-text-ink lg-mt-1">{value.phrase}</div>}
        {(value.legs ?? []).length > 1 && <Legs legs={value.legs} useEarliest={value.useEarliest} />}
        {!disabled && (
          <div className="lg-mt-2 lg-flex lg-gap-2">
            <button type="button" className="lg-btn--sm" onClick={() => { setOpenState(true); openBrowse(); }}>Change</button>
            <button type="button" className="lg-btn--sm" onClick={() => onPick(null)}>Clear</button>
          </div>
        )}
      </div>
    );
  }

  const level = trail[trail.length - 1] ?? null;
  const hasHeading = rows.some((r) => !r.selectable && r.hasChildren);
  const recordLabel = scheme?.recordLabel ?? null;

  return (
    <div className="lg-classification-chooser__box-2 lg-classification-chooser__div-i2">

      {/* ---- THE ONE HEADER ROW ------------------------------------------
          The mode toggle and, in the modes that have one, the search box, in a
          single band. There is nothing above it — no second search bar, no rule,
          no toolbar of its own. */}
      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-classification-chooser__box-3 lg-classification-chooser__div-i3">
        <div role="group" aria-label="How to find the classification" className="lg-flex">
          <Tab on={mode === 'browse'} first onClick={openBrowse} disabled={disabled}>Browse</Tab>
          <Tab on={mode === 'search'} last={!allowSchedule} onClick={() => openSearch(true)} disabled={disabled}>Search</Tab>
          {allowSchedule && (
            <Tab on={mode === 'schedule'} last onClick={() => { setMode('schedule'); setQ(''); setInspect(null); }} disabled={disabled}>
              Retention schedule
            </Tab>
          )}
        </div>
        {mode !== 'browse' && (
          /* search-ok: this IS the header row of the picker, not a second search
             box above one. There is no grid on this control for it to duplicate. */
          <input
            id={`${uid}-q`}
            className="lg-input lg-flex-1 lg-mb-0 lg-classification-chooser__input-i4"
            disabled={disabled}
            value={q}
            onChange={(e) => { setQ(e.target.value); setSeeded(false); setInspect(null); }}
            aria-label={mode === 'schedule'
              ? 'Search the retention schedule'
              : 'Search the classification scheme'}
            placeholder={mode === 'schedule'
              ? 'FA450-12.04, or words like tree, waste, rates'
              : 'What the record IS — dumping, rates notice, tree — or a number like 450.12'} />
        )}
      </div>

      {/* ---- WHAT IS ALREADY CHOSEN -----------------------------------------
          Only when the panel was forced open over an existing choice. It sits
          BELOW the header row, never above it: the header row is the one band
          this control has, and nothing gets to be drawn on top of it. */}
      {value && (
        <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap lg-fs-sm lg-text-ink lg-classification-chooser__box-4 lg-classification-chooser__div-i5" role="status">
          <span>Currently <b><span className="lg-classification-chooser__mono">{value.number}</span> {value.name}</b></span>
          <button type="button" className="lg-classification-chooser__link-btn"
            onClick={() => { setOpenState(false); onClose?.(); }}>Keep it</button>
        </div>
      )}

      {/* ---- WHERE WE ARE ------------------------------------------------- */}
      {mode === 'browse' && (
        <div className="lg-fs-sm lg-text-muted lg-classification-chooser__box-5">
          <button type="button" className="lg-classification-chooser__link-btn" onClick={toTop}>All authorities</button>
          {trail.map((t, i) => (
            <span key={`${t.number}-${i}`}>
              <span aria-hidden="true">{' › '}</span>
              <button type="button" className="lg-classification-chooser__link-btn" onClick={() => upTo(i)}>
                <span className="lg-classification-chooser__mono">{t.number}</span> {t.name}
              </button>
            </span>
          ))}
        </div>
      )}

      {/* ---- WHY IT OPENED HERE, said once ---------------------------------
          A list that has been re-ordered without saying so is a list nobody can
          audit. This is the one line that says which authority the browse landed
          on and why, and it is not repeated on a single row. */}
      {mode === 'browse' && trail.length === 1 && scheme?.openReason && (
        <div className="lg-fs-sm lg-text-ink lg-classification-chooser__box-6 lg-classification-chooser__div-i5" role="status">
          Opened on <b>{trail[0].number} {trail[0].name}</b> — {scheme.openReason}
          {' '}<button type="button" className="lg-classification-chooser__link-btn" onClick={toTop}>See the other authorities</button>
        </div>
      )}

      {/* ---- SUGGESTIONS, SAID AS SUGGESTIONS ------------------------------ */}
      {mode === 'search' && seeded && !busy && !!rows.length && (
        <div className="lg-fs-sm lg-text-ink lg-classification-chooser__box-7 lg-classification-chooser__div-i5" role="status">
          Guesses from the record type's own name — <b>nothing is chosen, and none of these can be taken
          without opening it first</b>. Check one against your authority, or type what you are actually looking for.
        </div>
      )}

      {/* ---- WHAT A HEADING IS, said ONCE ---------------------------------- */}
      {hasHeading && !inspect && (
        <div className="lg-fs-xs lg-text-muted lg-classification-chooser__box-8">
          Grey rows are headings — functions and activities. They cannot be chosen; records are
          sentenced under the classes inside them.
        </div>
      )}

      {/* ---- THE LIST ------------------------------------------------------ */}
      <div ref={listRef} onKeyDown={onListKey} className="lg-classification-chooser__box-9">
        {inspect ? (
          <Inspect r={inspect} recordLabel={recordLabel} disabled={disabled}
            onBack={() => setInspect(null)} onTake={() => take(inspect)} />
        ) : busy ? (
          <div className="lg-p-3 lg-fs-md lg-text-muted">Loading…</div>
        ) : err ? (
          /* Ahead of every empty message below: a load that failed must never be
             reported as a scheme with nothing in it. */
          <div role="alert" className="lg-p-3 lg-fs-md lg-text-danger lg-classification-chooser__box-10">
            The classification scheme could not be read, so nothing here is the council's scheme. {err}
          </div>
        ) : mode === 'schedule' ? (
          <ScheduleRows rows={sched} q={q} disabled={disabled} onTake={(c) => onPickSchedule?.(c)} />
        ) : mode === 'search' && !q.trim() ? (
          <div className="lg-p-3 lg-fs-md lg-text-muted lg-classification-chooser__box-10">
            Type what the record IS. The search covers the class number, its title, its scope note and the
            headings above it — and ranks the authorities that suit {recordLabel ? `a ${String(recordLabel).toLowerCase()}` : 'this kind of record'} first.
          </div>
        ) : !rows.length ? (
          <div className="lg-p-3 lg-fs-md lg-text-muted lg-classification-chooser__box-10">
            {mode === 'search'
              ? <>Nothing in the scheme matches “{q}”. Try a plainer word (“waste”, “rates”, “tree”), or{' '}
                  <button type="button" className="lg-classification-chooser__link-btn" onClick={openBrowse}>browse the scheme</button> instead.</>
              : 'Nothing below this entry.'}
          </div>
        ) : (
          rows.map((r) => (
            <Row key={r.id} r={r}
              /* The path belongs on a SEARCH result, where a row arrives out of
                 nowhere. In browse it is the breadcrumb above, and repeating it
                 on every row is noise. */
              showPath={mode === 'search'}
              recordLabel={recordLabel}
              /* AT THE AUTHORITY LEVEL a row is a whole instrument, and it says
                 what the instrument is FOR. That sentence is what makes
                 "GA 28 — Administrative Records" legible to somebody who has
                 never opened a disposal authority. */
              atAuthority={mode === 'browse' && trail.length === 0}
              /* A GUESS CANNOT BE TAKEN IN ONE CLICK — and there are two kinds
                 of guess. One is a search the picker seeded itself, from the
                 record type's own name. The other is a row the SERVER matched on
                 only SOME of the words (`matchTier` 4, the loose fallback): it is
                 there so the screen is never blank, not because it is an answer,
                 and "Abandoned Vehicles" is exactly the query that produces
                 them. Both open the class in full before it can be taken. */
              mustInspect={(mode === 'search' && seeded) || Number(r.matchTier) === 4}
              disabled={disabled}
              onOpen={() => drill(r)}
              onInspect={() => setInspect(r)}
              onTake={() => take(r)} />
          ))
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * One tab of the header row. A real button with a pressed state, because a
 * div with a background colour is not something a screen reader can report.
 * ------------------------------------------------------------------------- */
function Tab({ on, first, last, onClick, disabled, children }: {
  on: boolean; first?: boolean; last?: boolean; onClick: () => void; disabled?: boolean; children: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={on}
      className={`lg-fs-md lg-fw-700 lg-classification-chooser__tab-btn lg-classification-chooser__button-i8 ${(disabled) ? 'lg-classification-chooser__button-i8--v1a' : 'lg-classification-chooser__button-i8--v1b'} ${(last) ? 'lg-classification-chooser__button-i8--v2a' : 'lg-classification-chooser__button-i8--v2b'} ${(on) ? 'lg-classification-chooser__button-i8--v3a' : 'lg-classification-chooser__button-i8--v3b'}`} style={cssVars({ '--lg-classification-chooser-i8-border': cssPx(`1px solid ${on ? PURPLE : BD}`), '--lg-classification-chooser-i8-border-radius': cssPx(first ? '6px 0 0 6px' : last ? '0 6px 6px 0' : 0) })}>{children}</button>
  );
}

/**
 * A MULTI-TRIGGER CLASS SHOWS EVERY LEG AND THE FOLD.
 *
 * 36 of the published classes run from more than one date. "25 years after Date
 * of Birth, or 7 years after Termination Date — whichever is later" rendered as
 * one of its legs is a destruction date up to eighteen years early, so the whole
 * rule is printed, in the server's own words.
 */
function Legs({ legs, useEarliest }: { legs: any[]; useEarliest?: boolean }) {
  return (
    <ul className="lg-p-0 lg-fs-sm lg-text-muted lg-classification-chooser__legs-list">
      {legs.map((l: any) => <li key={l.seq}>{l.text}</li>)}
      <li className="lg-mt-1 lg-italic lg-classification-chooser__legs-item">
        {useEarliest ? '— whichever is earlier' : '— whichever is later'}
      </li>
    </ul>
  );
}

/* ---------------------------------------------------------------------------
 * ONE ENTRY.
 *
 * A CLASS says the number, the name, where it sits, and — the thing the row a
 * records specialist gave up on never said — WHAT CHOOSING IT DOES, as the
 * sentence the API's own phrase builder produces.
 *
 * A HEADING says how many classes are inside it and offers a way in. It is grey,
 * it carries no warning paragraph, and it is not a dead end. The whole row is
 * the button, because "open this heading" is the only thing it does.
 *
 * AN ENTRY THAT CANNOT BE CHOSEN FOR ANY OTHER REASON — the four in the shipped
 * schemes whose schedule class is not in the published export — keeps its
 * sentence, in amber, because that one really is an exception: a records officer
 * needs to know the scheme has a hole in it rather than wonder why a row will
 * not respond.
 * ------------------------------------------------------------------------- */
function Row({ r, showPath, atAuthority, mustInspect, disabled, recordLabel, onOpen, onInspect, onTake }: {
  r: any; showPath?: boolean; atAuthority?: boolean; mustInspect?: boolean; disabled?: boolean;
  recordLabel?: string | null;
  onOpen: () => void; onInspect: () => void; onTake: () => void;
}) {
  const isHeading = !r.selectable && r.hasChildren;
  const brokenLink = !r.selectable && !r.hasChildren;
  const inside = Number(r.classesInside ?? 0);

  if (isHeading) {
    return (
      <button type="button" data-row onClick={onOpen} disabled={disabled}
        className={`lg-block lg-w-full lg-text-left lg-classification-chooser__row-btn ${(disabled) ? 'lg-classification-chooser__button-i9--v1a' : 'lg-classification-chooser__button-i9--v1b'}`}>
        <span className="lg-flex lg-gap-3 lg-items-baseline">
          <span className="lg-fs-sm lg-fw-700 lg-text-muted lg-classification-chooser__mono lg-classification-chooser__span-i10">{r.number}</span>
          <span className="lg-flex-1 lg-fs-md lg-text-ink lg-fw-600">{r.name}</span>
          {atAuthority && <AffinityChip affinity={r.authorityAffinity} recordLabel={recordLabel} />}
          {/* A COUNT, NOT A WARNING. "8 classes inside" is what a person needs
              from a heading; what a heading IS is said once, above the list. */}
          <StatusChip label={<>{inside === 1 ? '1 class inside' : `${inside} classes inside`}</>} tone="neutral" />
          <StatusChip label="Open ›" tone="progress" />
        </span>
        {atAuthority && (
          <span className="lg-block lg-fs-xs lg-text-muted lg-mt-1 lg-classification-chooser__row-text">
            {r.classificationAuthority ? <b className="lg-text-muted lg-classification-chooser__mono">{r.classificationAuthority}</b> : null}
            {r.classificationAuthorityTitle ? ` — ${r.classificationAuthorityTitle}` : ''}
            {r.authorityAffinityReason ? ` · ${r.authorityAffinityReason}` : ''}
          </span>
        )}
        {showPath && <span className="lg-block lg-classification-chooser__row-text">
          <PathLine path={r.path} authority={r.classificationAuthority} /></span>}
      </button>
    );
  }

  return (
    <div className="lg-classification-chooser__row-box">
      <div className="lg-flex lg-gap-3 lg-items-baseline">
        <span className={`lg-fs-sm lg-fw-700 lg-classification-chooser__mono lg-classification-chooser__span-i10 ${(r.selectable) ? 'lg-classification-chooser__span-i11--v1a' : 'lg-classification-chooser__span-i11--v1b'}`}>{r.number}</span>
        <span className={`lg-flex-1 lg-fs-md ${(r.selectable) ? 'lg-classification-chooser__span-i12--v1a' : 'lg-classification-chooser__span-i12--v1b'}`}>{r.name}</span>
        {r.authorityAffinity === 'unlikely' && !atAuthority && (
          <AffinityChip affinity={r.authorityAffinity} recordLabel={recordLabel} />
        )}
        {/* MATCHED ON SOME OF THE WORDS, not all of them. Said on the row, because
            a partial match that looks like an exact one is how somebody takes the
            first thing on the list. */}
        {Number(r.matchTier) === 4 && <StatusChip label="partial match" tone="neutral" />}
        {r.selectable && (
          mustInspect
            /* THE GUESS PATH. "Use this" beside a row the picker itself guessed
               at is how a wrong classification gets taken without being read. */
            ? <button type="button" data-row className="lg-btn--sm" disabled={disabled} onClick={onInspect}>Look at this…</button>
            : <button type="button" data-row className="lg-btn--sm" disabled={disabled} onClick={onTake}>Use this</button>
        )}
      </div>
      {showPath && <div className="lg-classification-chooser__row-text"><PathLine path={r.path} authority={r.classificationAuthority} /></div>}
      {/* WHAT CHOOSING IT DOES, in English, before it is chosen. */}
      {r.selectable && r.phrase && (
        <div className="lg-fs-sm lg-text-ink lg-mt-1 lg-classification-chooser__row-text">
          <span className="lg-text-muted lg-classification-chooser__mono">{classRef(r.authority, r.classNo)}</span> — {r.phrase}
        </div>
      )}
      {brokenLink && r.notSelectableBecause && (
        <div className="lg-fs-sm lg-mt-1 lg-classification-chooser__row-box-2">{r.notSelectableBecause}</div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * LOOKING AT A CLASS BEFORE TAKING IT.
 *
 * The step between a guess and a decision. It exists because the picker's own
 * suggestions used to arrive with a "Use this" button beside them, and a
 * classification that arrives looking decided is one nobody goes back to check —
 * which is exactly how twelve GA 28 fleet classes came to be the answer to
 * "Abandoned Vehicles".
 *
 * It shows everything the row could not: the authority and what that instrument
 * is FOR, the full path, the authority's own scope note, and the retention with
 * every leg. Then the button.
 * ------------------------------------------------------------------------- */
function Inspect({ r, recordLabel, disabled, onBack, onTake }: {
  r: any; recordLabel?: string | null; disabled?: boolean; onBack: () => void; onTake: () => void;
}) {
  return (
    <div className="lg-classification-chooser__inspect-box">
      <button type="button" data-row className="lg-mb-2 lg-classification-chooser__link-btn" onClick={onBack}>‹ Back to the list</button>

      {/* WHICH INSTRUMENT THIS IS OUT OF — first, because it is the half that
          was missing when the fleet classes looked like the answer. */}
      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-2">
        <StatusChip label={r.classificationAuthority} tone="progress" />
        <AffinityChip affinity={r.authorityAffinity} recordLabel={recordLabel} />
      </div>
      {r.classificationAuthorityTitle && (
        <div className="lg-fs-sm lg-text-muted lg-mb-2">{r.classificationAuthorityTitle}</div>
      )}
      {r.authorityAffinity === 'unlikely' && r.authorityAffinityReason && (
        <div className="lg-fs-md lg-mb-3 lg-classification-chooser__inspect-box-2" role="note">
          {r.authorityAffinityReason} You can still file here — check it is what you mean.
        </div>
      )}

      <div className="lg-fs-base lg-fw-700 lg-text-ink">
        <span className="lg-classification-chooser__mono">{r.number}</span> {r.name}
      </div>
      <PathLine path={r.path} authority={r.classificationAuthority} />

      {r.notes && (
        <div className="lg-fs-md lg-text-ink lg-mt-2 lg-pre-wrap lg-classification-chooser__inspect-box-3">
          {r.notes}{r.notesTruncated ? '…' : ''}
        </div>
      )}

      <div className="lg-mt-3 lg-classification-chooser__box lg-classification-chooser__div-i1">
        <div className="lg-fs-md lg-fw-700 lg-text-brand lg-classification-chooser__mono">{classRef(r.authority, r.classNo)}</div>
        {r.className && <div className="lg-fs-md lg-text-ink lg-mt-1">{r.className}</div>}
        <div className="lg-fs-md lg-text-ink lg-mt-1">{r.phrase}</div>
        {(r.legs ?? []).length > 1 && <Legs legs={r.legs} useEarliest={r.useEarliest} />}
      </div>

      <div className="lg-flex lg-gap-2 lg-mt-3">
        {/* LEFT DEAD DELIBERATELY: `!r.selectable` is a HEADING in the classification
            scheme, and a heading carries no retention period and authorises nothing, so
            it cannot be taken — which the hint under this picker says in words. It is a
            row in a tree, not a field: there is nothing to fill in and nowhere to put a
            cursor. */}
        <button type="button" data-row className="lg-btn" title="This entry is a heading, so it cannot be used as a class." disabled={disabled || !r.selectable} onClick={onTake}>
          Use this class
        </button>
        <button type="button" data-row className="lg-btn--ghost" onClick={onBack}>Not this one</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * THE RETENTION SCHEDULE, SEARCHED DIRECTLY — for the council that sentences
 * without a business classification scheme at all.
 *
 * This is a MODE of the one control rather than a control of its own, because
 * "the same everywhere" has to include the council that does it the other way
 * round. Every row says how many places in the scheme file to it, because that
 * is what decides whether choosing it can also set the classification — and a
 * person is entitled to see which of the three answers they are about to get
 * BEFORE they click rather than after.
 * ------------------------------------------------------------------------- */
function ScheduleRows({ rows, q, disabled, onTake }: {
  rows: any[]; q: string; disabled?: boolean; onTake: (c: any) => void;
}) {
  if (!rows.length) {
    return (
      <div className="lg-p-3 lg-fs-md lg-text-muted">
        {q.trim() ? <>No class in this council's register matches “{q}”.</>
                  : 'Search the retention schedule by class number or by words from its title.'}
      </div>
    );
  }
  return (
    <>
      {rows.map((c) => (
        <div key={c.classId} className="lg-classification-chooser__box-5">
          <div className="lg-flex lg-gap-3 lg-items-baseline">
            <span className="lg-fs-sm lg-fw-700 lg-text-brand lg-classification-chooser__mono lg-classification-chooser__span-i14">
              {classRef(c.authority, c.classNo)}
            </span>
            <span className="lg-flex-1 lg-fs-md lg-text-ink">{c.className}</span>
            <StatusChip label={<>{Number(c.classificationCount) === 0 ? 'no place in the scheme'
                : Number(c.classificationCount) === 1 ? '1 place in the scheme'
                : `${c.classificationCount} places in the scheme`}</>} tone="neutral" />
            <button type="button" data-row className="lg-btn--sm" disabled={disabled} onClick={() => onTake(c)}>Use this</button>
          </div>
          <div className="lg-fs-sm lg-text-ink lg-mt-1 lg-classification-chooser__schedule-rows-box">{c.phrase}</div>
          {(c.legs ?? []).length > 1 && (
            <div className="lg-classification-chooser__schedule-rows-box"><Legs legs={c.legs} useEarliest={c.useEarliest} /></div>
          )}
        </div>
      ))}
    </>
  );
}
