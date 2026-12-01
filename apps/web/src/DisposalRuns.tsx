import { useEffect, useRef, useState } from 'react';
import { getToken, withToken, ensureDownloadTicket } from './api';
import { fmtDate, fmtDateTime, useFlash, StatusChip, type StatusTone } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { ScreenTabs, TabBadge, Lead } from './ScreenTabs';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
/* THE ONE CONTROL. A rule's class is chosen exactly the way a mapping's class
 * and a per-document override's class are chosen — browse first, headings not
 * selectable, the authorities ranked for this kind of record. There is exactly
 * one of these in the staff app and db/typemappingtest.js fails if a second
 * appears. See apps/web/src/ClassificationChooser.tsx. */
import { ClassificationChooser, classRef } from './ClassificationChooser';
/* THE PRODUCT'S OWN DIALOG, not the browser's. Every consequential action on
 * this screen used to ask through `window.confirm`, and releasing a hold asked
 * through `window.prompt` — which cannot require an answer, so a hold could be
 * released with an empty reason. See the header of Dialog.tsx. */
import { useConfirm } from './Dialog';
/* RECORDING A TRIGGER DATE AND RECORDING A REVIEW DECISION: the two acts this
 * screen exists to make possible and could not perform. One implementation,
 * shared with the panel that sits on a business record and with the review tab
 * on the authorities screen, because three dialogs asking "which event happened
 * and when" is three chances to put a termination date into the date-of-birth
 * leg. See RecordTriggerDate.tsx. */
import { RecordTriggerDateDialog, ReviewDecisionDialog, TriggerTarget } from './RecordTriggerDate';
import { CappedRegisterNotice, RegisterCountLine, countUnavailable, type CountState } from './CappedRegisterNotice';
import './styles/screens/batch3.css';

/* =============================================================================
 * Records → Disposal: the due list, holds, and the runs that destroy things.
 *
 * FOUR THINGS THE SHAPE OF THIS SCREEN IS TRYING TO SAY
 * -----------------------------------------------------------------------------
 * 1. WHAT IS EXCLUDED IS AS IMPORTANT AS WHAT IS DUE. The dangerous version of
 *    this screen shows fourteen records and says nothing about the two hundred
 *    it filtered out, so a records officer reads "fourteen things to deal with"
 *    where the truth is "two hundred I am not allowed to touch and here is why".
 *    Every category is a chip with a count, including the ones you cannot act
 *    on, and clicking one shows those records with the reason on each row.
 *
 * 2. HOLDS COME FIRST, LITERALLY. The holds tab is next to the due list rather
 *    than filed under settings, because placing a hold is the URGENT action on
 *    this screen — a GIPA application arrives and something has to be frozen
 *    within the hour — and the disposal run is the slow one.
 *
 * 3. THE TWO-PERSON RULE IS VISIBLE BEFORE IT IS ENFORCED. A run shows who
 *    proposed it and that somebody else has to authorise it, so the refusal is
 *    never a surprise at the moment of pressing the button.
 *
 * 4. NOTHING HERE HIDES A DESTRUCTION. Every run shows destroyed / held /
 *    failed counts, and the certificate — the thing a council files and answers
 *    a GIPA application from — is one click from the run, not buried.
 *
 * There is deliberately no "destroy" button on the due list itself. The only
 * path to a destruction is propose → a second officer authorises → execute.
 *
 * CHROME: the register chrome is GridChrome's, drawn by <DataGrid> — one search
 * header row, no second search bar. Colour comes from the brand tokens in ui.ts.
 * ===========================================================================*/

/* ---------------------------------------------------------------------------
 * A LOCAL FETCH HELPER RATHER THAN AN ADDITION TO api.ts.
 *
 * api.ts is a 2,000-line shared file and this screen was written alongside the
 * rest of the disposal module by a different hand; two sets of hands editing one
 * file is how a merge loses an endpoint. Everything below uses the same base-URL
 * resolution and the same session token as api.ts, and nothing here is a second
 * way to authenticate.
 * ------------------------------------------------------------------------- */
const API_BASE: string = (() => {
  const trim = (u: string) => u.replace(/\/+$/, '');
  const cfg = (window as any).__LGERP__ as { apiUrl?: string; apiPort?: string | number } | undefined;
  if (cfg?.apiUrl) return trim(String(cfg.apiUrl));
  const loc = window.location;
  if (loc.protocol === 'http:' || loc.protocol === 'https:') {
    if (cfg?.apiPort) return trim(`${loc.protocol}//${loc.hostname}:${cfg.apiPort}`);
    if (!loc.port) return trim(`${loc.protocol}//${loc.host}`);
    return trim(`${loc.protocol}//${loc.hostname}:3000`);
  }
  return trim((import.meta as any).env?.VITE_API_BASE ?? 'http://localhost:3000');
})();

async function call(path: string, method = 'GET', body?: any) {
  const r = await fetch(API_BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Council-Code': 'DEMO',
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) throw new Error(json?.message || `Request failed (${r.status})`);
  return json;
}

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

/* THE CATEGORY WORDS COME FROM THE SERVER.
 *
 * This screen used to keep its own copy of them, which meant the same category
 * could be called one thing here and another on the authorities screen — and it
 * silently printed the raw code for any category added on the server since. The
 * list now lives beside CATEGORY_REASON in apps/api/src/disposal/run/
 * disposal-run.sql.ts, comes back on the due list as `labels`, and this is only
 * the fallback for the moment before the first response arrives. */
const CATEGORY_FALLBACK: Record<string, string> = { due: 'Due now', held: 'Held' };
/* Colour is presentation and stays here: a chip's tone is a property of this
   screen's palette, not of what the category means. */
const CATEGORY_TONE: Record<string, 'brand' | 'warn' | 'bad' | 'off' | 'good'> = {
  due: 'brand', coming: 'off', held: 'warn', review: 'warn', edrms: 'off',
  outcome_review: 'warn',
  authority_not_loaded: 'bad', authority_superseded: 'bad', class_withdrawn: 'bad',
  undescribed: 'bad', no_authority: 'bad',
};
const OUTCOME_LABEL: Record<string, string> = {
  destroyed: 'Destroyed', skipped_hold: 'Held back', skipped_changed: 'Changed — skipped',
  failed: 'Failed', retained: 'Retained', transferred: 'Transferred',
};
const RUN_TONE: Record<string, 'brand' | 'warn' | 'off' | 'good'> = {
  draft: 'off', proposed: 'warn', authorised: 'brand', executed: 'good', cancelled: 'off',
};

export function DisposalRuns({ canPropose = false, canAuthorise = false, canExecute = false, canHold = false, canConfigure = false, canRecordDates = false }: {
  canPropose?: boolean; canAuthorise?: boolean; canExecute?: boolean; canHold?: boolean;
  /** `disposal.edit`. Recording the event a retention runs from, and recording
   *  the decision on a class where no date falls due on its own. Deliberately
   *  NOT `admin.config`: db/seed/0097_disposal_roles.sql says a records officer
   *  should not need the keys to the machine to do their job, and this is the
   *  most ordinary thing they do. */
  canRecordDates?: boolean;
  /** `admin.config`. Writing the rules is a different decision from working the
   *  queue they produce — see apps/api/src/disposal/outcome.controller.ts. */
  canConfigure?: boolean;
}) {
  const [tab, setTab] = useState<'due' | 'runs' | 'holds' | 'outcome' | 'privacy'>('due');
  const [due, setDue] = useState<any | null>(null);
  const [category, setCategory] = useState<string>('due');
  const [register, setRegister] = useState('');
  const [authority, setAuthority] = useState('');
  const [runs, setRuns] = useState<any[]>([]);
  const [run, setRun] = useState<any | null>(null);
  const [holds, setHolds] = useState<any[]>([]);
  const [waiting, setWaiting] = useState<any | null>(null);
  const [newHold, setNewHold] = useState<any>({ kind: 'gipa', scopeKind: 'container', reason: '', reference: '', container: '', registerCode: '' });
  /* THE RECORD A HOLD OVER ONE DOCUMENT, OR A HOLD OVER ONE CLASS, IS ABOUT.
     Both scopes are reached from the due list rather than typed: nobody knows a
     blob table, a column and a row id by heart, and a class typed by number is a
     hold that silently holds nothing on the control whose whole job is to stop a
     destruction within the hour. */
  const [holdRecord, setHoldRecord] = useState<any | null>(null);
  const [holdClass, setHoldClass] = useState<any | null>(null);
  /** The document whose trigger date, or whose review decision, is being
   *  recorded. Null when neither dialog is open. */
  const [dating, setDating] = useState<TriggerTarget | null>(null);
  const [deciding, setDeciding] = useState<TriggerTarget | null>(null);
  /* OUTCOME SENTENCING. FA450 classes a development application by what HAPPENED
     to it, which is not knowable when it is lodged, so the rules re-sentence the
     file at determination — and two things then need a person: a judgement no
     system may guess (is this a significant application, kept for ever as a
     State archive?) and a file the outcome would have made destroyable
     immediately. Both are here, beside the due list, because that is where the
     records officer already is. */
  const [queue, setQueue] = useState<any | null>(null);
  const [rules, setRules] = useState<any[]>([]);
  /* WHICH REGISTER'S RULES. This tab was hard-wired to planning applications,
   * and `GET /api/disposal/outcome/entities` has always listed more than one:
   * permits publish the same facts and had no screen at all, so a council that
   * wanted permit rules could write them through the API and then not see them.
   * The registers come from the SERVER rather than from a list kept here,
   * because a register added to outcome-facts.ts has to appear on this screen
   * the same day or it is a register nobody can configure. */
  const [ruleEntities, setRuleEntities] = useState<any[]>([]);
  const [ruleEntity, setRuleEntity] = useState('planning_application');
  /** The vocabulary is per register, so it is cached per register: switching to
   *  permits and back must not offer a permit rule the planning facts. */
  const [vocabFor, setVocabFor] = useState<string | null>(null);
  /** The facts, the tests and the two actions — fetched once, on first use of
   *  the editor, because it is the same list for every rule. */
  const [vocab, setVocab] = useState<any | null>(null);
  /** The rule being written or changed. `{}` is a new one. */
  const [ruleEdit, setRuleEdit] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  /* The confirmation is the shared one now: one duration for the whole product,
     cleared when the screen unmounts. This screen used to hold its own `msg`
     state and its own timer, which was one of the nine different lengths of
     time the product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* ---- ONE ERROR PER FETCH, not one for the screen -------------------------
   * `err` above is the banner for whatever the officer just pressed. These
   * seven belong to the seven reads behind the registers, and each register is
   * given the failure of ITS OWN read.
   *
   * This screen is the reason that distinction matters more here than anywhere
   * else in the product. Every register on it is a statement about what the
   * council is ALLOWED to destroy, and a refused read rendered as "Nothing is
   * due for disposal." or "No open erasure request is waiting on a retention"
   * is a sentence a records officer acts on by doing nothing — which is exactly
   * the outcome a failure must never be able to produce here. What is EXCLUDED
   * from a disposal list is the whole protection, so a list that could not be
   * read has to say so in the place the list would have been.
   *
   * The rows are emptied alongside the error for the same reason: the due list
   * is reloaded whenever the category, register or authority filter changes, so
   * without that the previous filter's records would sit under the failure
   * looking like the answer to the question just asked. */
  const [dueErr, setDueErr] = useState<string | null>(null);
  const [runsErr, setRunsErr] = useState<string | null>(null);
  const [runErr, setRunErr] = useState<string | null>(null);
  const [holdsErr, setHoldsErr] = useState<string | null>(null);
  const [waitingErr, setWaitingErr] = useState<string | null>(null);
  const [queueErr, setQueueErr] = useState<string | null>(null);
  const [rulesErr, setRulesErr] = useState<string | null>(null);

  const flash = (m: string) => { setErr(null); setFlash(m); };
  const errOf = (e: any) => e?.message || String(e);
  const oops = (e: any) => setErr(errOf(e));

  /* `ask(…)` returns null on a cancel and the typed reason (or '') on a yes, so
   * every call site keeps the `if (… === null) return;` shape the `window.confirm`
   * calls had — which is what keeps each consequence sentence in the code that
   * acts on the answer rather than in a callback somewhere else. */
  const { ask, node: confirmNode } = useConfirm();

  const q = () => {
    const p = new URLSearchParams();
    if (register) p.set('register', register);
    if (authority) p.set('authority', authority);
    if (category) p.set('category', category);
    return p.toString() ? `?${p.toString()}` : '';
  };

  const loadDue = () => call(`/api/disposal/due${q()}`)
    .then((d) => { setDue(d); setDueErr(null); })
    .catch((e) => { setDueErr(errOf(e)); oops(e); });
  const loadRuns = () => call('/api/disposal/runs')
    .then((r) => { setRuns(r); setRunsErr(null); })
    .catch((e) => { setRuns([]); setRunsErr(errOf(e)); oops(e); });
  /* HOW MANY RUNS THERE REALLY ARE.
     The register returns the newest 200 and the grid filters, sorts and pages THOSE
     in the browser. These are the least deletable records in the product: a run is
     one authorised destruction under a retention authority, with a certificate, the
     officer who proposed it and a different officer who authorised it. They are the
     council's evidence that a destruction was lawful, and they are what an auditor
     or the State Archives asks to see — years afterwards, by date. Newest-first, so
     the old run somebody has gone looking for is exactly the one that fell off the
     end, and the officer who typed its reference into the column filter was told it
     does not exist.
     `countUnavailable()` in the catch rather than null: null reads as "not asked
     yet" and takes the notice off the screen, which is the defect restored on the
     register where it matters most. See CappedRegisterNotice.tsx. */
  const [runsCount, setRunsCount] = useState<CountState>(null);
  const loadRunsCount = () => call('/api/disposal/runs/count')
    .then((c) => setRunsCount(c as CountState))
    .catch(() => setRunsCount(countUnavailable()));
  const loadHolds = () => call('/api/disposal/holds')
    .then((h) => { setHolds(h); setHoldsErr(null); })
    .catch((e) => { setHolds([]); setHoldsErr(errOf(e)); oops(e); });
  const loadWaiting = () => call('/api/disposal/erasure-conflicts')
    .then((w) => { setWaiting(w); setWaitingErr(null); })
    .catch((e) => { setWaitingErr(errOf(e)); oops(e); });
  const loadQueue = () => call('/api/disposal/outcome/queue')
    .then((qq) => { setQueue(qq); setQueueErr(null); })
    .catch((e) => { setQueueErr(errOf(e)); oops(e); });
  const loadEntities = () => call('/api/disposal/outcome/entities').then((e) => setRuleEntities(e || [])).catch(oops);
  /** The rules of whichever register is selected. `e` is passed explicitly where
   *  the caller is CHANGING the register, because a state setter has not landed
   *  by the time the fetch is built and the screen would show the old
   *  register's rules under the new register's name. */
  const loadRules = (e = ruleEntity) =>
    call(`/api/disposal/outcome/rules/${e}`)
      .then((r) => { setRules(r); setRulesErr(null); })
      .catch((x) => { setRules([]); setRulesErr(errOf(x)); oops(x); });
  const loadVocab = (e = ruleEntity) =>
    call(`/api/disposal/outcome/editor/${e}`).then((v) => { setVocab(v); setVocabFor(e); }).catch(oops);

  /** A category's name, in the server's words. See CATEGORY_FALLBACK. */
  const catLabel = (k: string) => (due?.labels?.[k] as string) || CATEGORY_FALLBACK[k] || k;

  useEffect(() => { void loadDue(); void loadRuns(); void loadHolds(); return () => { if (timer.current) clearTimeout(timer.current); }; }, []);
  useEffect(() => { void loadDue(); }, [category, register, authority]);
  useEffect(() => { if (tab === 'privacy' && !waiting) void loadWaiting(); }, [tab]);
  // Loaded on first use rather than on mount: it is a second screenful of
  // queries and most visits to this screen are about the due list.
  useEffect(() => {
    if (tab !== 'outcome') return;
    if (!queue) void loadQueue();
    if (!ruleEntities.length) void loadEntities();
  }, [tab]);
  /* The rules follow the chosen register. Separate from the mount effect above
   * so switching register re-reads them — and it re-reads rather than filtering
   * a cached set, because the sequence numbers, the unreachable markings and
   * the catch-all are all properties of ONE register's rule set. */
  useEffect(() => { if (tab === 'outcome') void loadRules(ruleEntity); }, [tab, ruleEntity]);
  // The editor's vocabulary is only needed by somebody who can write a rule,
  // and it is a different vocabulary for each register.
  useEffect(() => {
    if (tab === 'outcome' && canConfigure && vocabFor !== ruleEntity) void loadVocab(ruleEntity);
  }, [tab, canConfigure, ruleEntity]);

  /* The poll while a run is executing. `finished` comes from the SERVER and is
   * the WHOLE condition: a client that waited for a state of its own choosing
   * would poll for ever on a run that finished with failed items — a bug this
   * product has made before, which is why nothing here keeps its own copy.
   *
   * This used to read `r.finished && !r.pending` — a client-side patch over a
   * server that said `finished` too early. Pressing "Retry N failed" queues
   * another pass WITHOUT changing the run's state (the authorisation and the
   * register entries are unchanged, correctly), so `finished` was true with
   * items still to do. The guard on the way IN, one line below, carried no such
   * patch: it saw `run.finished` and never restarted the poll at all, so the
   * officer who pressed Retry watched a frozen screen — "0 still to do", the old
   * failure count — while records were being destroyed behind it.
   *
   * The server now answers this properly (DisposalRunService, header section 6),
   * so one condition is the right number of conditions. */
  useEffect(() => {
    if (!run || run.finished) return;
    let live = true;
    const tick = async () => {
      try {
        const r = await call(`/api/disposal/runs/${run.id}`);
        if (!live) return;
        setRun(r);
        if (r.finished) { void loadRuns(); void loadDue(); return; }
      } catch { /* a lost poll is not a lost run */ }
      if (live) timer.current = setTimeout(tick, 1500);
    };
    timer.current = setTimeout(tick, 1500);
    return () => { live = false; if (timer.current) clearTimeout(timer.current); };
  }, [run?.id, run?.state, run?.pending]);

  const openRun = (id: string) => call(`/api/disposal/runs/${id}`)
    .then((r) => { setRun(r); setRunErr(null); })
    .catch((e) => { setRunErr(errOf(e)); oops(e); });

  const propose = async () => {
    setBusy(true);
    try {
      const r = await call('/api/disposal/runs', 'POST', { filter: { registerCode: register || null, authorityNumber: authority || null } });
      setRun(r); setRunErr(null); setTab('runs'); await loadRuns(); await loadDue();
      flash(`${r.reference} proposed with ${r.itemCount} record(s). It cannot be executed until a second officer authorises it.`);
    } catch (e) { oops(e); } finally { setBusy(false); }
  };

  const act = async (id: string, path: string, body: any, done: string) => {
    setBusy(true);
    try { const r = await call(`/api/disposal/runs/${id}/${path}`, 'POST', body); flash(done); await openRun(id); await loadRuns(); return r; }
    catch (e) { oops(e); } finally { setBusy(false); }
  };

  /** Answer one question a rule asked. 'yes' applies the class the rule names —
   *  for significance a permanent retention, which can only lengthen what the
   *  record has. 'no' is recorded so it is never asked again. */
  const answerQuestion = async (q: any, answer: 'yes' | 'no') => {
    setBusy(true);
    try {
      const r = await call(`/api/disposal/outcome/questions/${q.id}/answer`, 'POST', { answer });
      flash(r?.message || (answer === 'yes'
        ? `${q.reference || 'The record'} is now filed under ${q.classRef}.`
        : 'Recorded. The record keeps the class its outcome already gave it.'));
      await loadQueue(); await loadDue();
    } catch (e) { oops(e); } finally { setBusy(false); }
  };

  /** Release a file safety rule 1 is holding: record the date its retention runs
   *  from, having looked at it. The unconfirmed call answers with the sentence
   *  the officer is agreeing to, and writes nothing. */
  const releaseHeld = async (r0: any) => {
    setBusy(true);
    try {
      const pre = await call(`/api/disposal/outcome/release/${r0.entityCode}/${r0.recordId}`, 'POST', {});
      if (pre?.requiresConfirmation) {
        if (await ask({
          title: `Start the retention on ${r0.reference || 'this record'}?`,
          /* THE SERVER'S OWN SENTENCE, unchanged: it is the one that names how
             many files this makes destroyable and on what date, which is the
             thing the officer is agreeing to. */
          consequence: `${pre.message}\n\nThey become destroyable from that date like any other record.`,
          confirmLabel: 'Start the retention',
        }) === null) return;
        const done = await call(`/api/disposal/outcome/release/${r0.entityCode}/${r0.recordId}`, 'POST', { confirm: true });
        flash(done?.message || 'Released.');
      } else {
        flash(pre?.message || 'Nothing was being held.');
      }
      await loadQueue(); await loadDue();
    } catch (e) { oops(e); } finally { setBusy(false); }
  };

  const confirmRule = async (r0: any) => {
    try { const x = await call(`/api/disposal/outcome/rules/${r0.id}/confirm`, 'POST', {}); flash(x?.message || 'Confirmed.'); await loadRules(); }
    catch (e) { oops(e); }
  };

  /* -------------------------------------------------------------------------
   * WRITING THE RULES.
   *
   * Every one of these answers with the whole rule set, so the screen redraws
   * from what the SERVER now holds rather than from what this component guessed
   * it did. Order is meaning here: a local update that got the new sequence
   * subtly wrong would show a records manager a rule order that is not the one
   * being evaluated, on the screen whose entire subject is the order.
   * ----------------------------------------------------------------------- */
  const ruleWrite = async (path: string, body: any, fallback: string) => {
    setBusy(true);
    try {
      const x = await call(path, 'POST', body);
      if (Array.isArray(x?.rules)) setRules(x.rules); else await loadRules();
      flash(x?.message || fallback);
      return x;
    } catch (e) { oops(e); return null; } finally { setBusy(false); }
  };

  /**
   * SAVE ONE RULE, AND HAND THE REFUSAL BACK TO THE FORM.
   *
   * Returns the server's message on a refusal rather than flashing it onto the
   * screen behind, because the editor is an overlay: an error banner at the top
   * of the page under a drawer is an error nobody sees, and every refusal here
   * is a sentence telling somebody exactly what to change on the form they are
   * looking at ("FA450-09.01 is a heading…", "there can only be one
   * catch-all…"). Null means it saved.
   */
  const saveRule = async (draft: any): Promise<string | null> => {
    const body = {
      label: draft.label, factCode: draft.factCode || null, operator: draft.operator || null,
      value: draft.value || null, action: draft.action || 'sentence',
      classId: draft.classId || null, question: draft.question || null, reason: draft.reason || null,
    };
    const path = draft.id
      ? `/api/disposal/outcome/rules/${draft.id}/update`
      : `/api/disposal/outcome/rules/${ruleEntity}/create`;
    setBusy(true);
    try {
      const x = await call(path, 'POST', body);
      if (Array.isArray(x?.rules)) setRules(x.rules); else await loadRules();
      flash(x?.message || (draft.id ? 'The rule was changed.' : 'The rule was added.'));
      setRuleEdit(null);
      await loadQueue();
      return null;
    } catch (e: any) {
      return String(e?.message || e);
    } finally { setBusy(false); }
  };

  /** Switch a rule off, or back on. The consequence is stated BEFORE the click,
   *  because switching off the catch-all changes what happens to every
   *  application no other rule names, and switching off any rule changes the
   *  class every future application it would have caught is filed under. */
  const toggleRule = async (r0: any) => {
    if (r0.isActive) {
      const consequence = r0.isCatchAll
        ? 'It is the CATCH-ALL: with it off, an application that matches none of the remaining rules keeps the class its record '
          + 'type is mapped to rather than being filed by its outcome.'
        : `Applications that would have been filed as ${r0.classRef || 'this class'} by it will fall to whichever rule below it matches.`;
      if (await ask({
        title: `Switch off “${r0.label}”?`,
        consequence: `${consequence}\n\n`
          + 'Records it has already decided keep the class it gave them — nothing is re-sentenced by this, and nothing is destroyed. '
          + 'The rule is kept on this screen, switched off, so what it said stays legible. You can switch it back on.',
        confirmLabel: 'Switch it off', danger: true,
      }) === null) return;
    }
    await ruleWrite(`/api/disposal/outcome/rules/${r0.id}/active`, { active: !r0.isActive },
      r0.isActive ? 'The rule is switched off.' : 'The rule is on again.');
    await loadQueue();
  };

  const removeRule = async (r0: any) => {
    if (await ask({
      title: `Remove “${r0.label}” completely?`,
      consequence: 'This council created it and it has never decided anything, so nothing loses its explanation. '
        + 'If you would rather keep the record of having tried it, switch it off instead.',
      confirmLabel: 'Remove the rule', danger: true,
    }) === null) return;
    await ruleWrite(`/api/disposal/outcome/rules/${r0.id}/delete`, {}, 'The rule was removed.');
  };

  /**
   * MOVE ONE RULE TO A GIVEN PLACE.
   *
   * Buttons and a typed position rather than dragging: this is the control that
   * decides which class a whole register is sentenced under, it has to be
   * reachable from a keyboard, and a drag that lands one row out is a change
   * with no error and a different retention.
   *
   * The ↑/↓ buttons stay — they are the right control for "this one is one place
   * too low", they are two Tab stops away, and they cannot land on the wrong
   * row. The typed position is what six rules did not need and twenty do:
   * moving rule 18 above rule 3 is seventeen clicks and seventeen round trips
   * with arrows alone, and a records manager counting clicks stops rearranging
   * the rules rather than getting the order right.
   *
   * `to` is 1-based, the way the Order column reads, because a control whose
   * numbers do not match the column beside it is a control that gets used once.
   */
  const moveRuleTo = async (r0: any, to: number) => {
    const ids = rules.map((r: any) => r.id);
    const at = ids.indexOf(r0.id);
    const target = Math.round(to) - 1;
    if (at < 0 || target < 0 || target >= ids.length || target === at) return;
    ids.splice(target, 0, ids.splice(at, 1)[0]);
    await ruleWrite(`/api/disposal/outcome/rules/${ruleEntity}/reorder`, { ruleIds: ids },
      `“${r0.label}” is now rule ${target + 1}. First match wins, so the order is the rule.`);
  };
  const moveRule = (r0: any, by: -1 | 1) => moveRuleTo(r0, (rules.findIndex((r: any) => r.id === r0.id) + 1) + by);

  const placeHold = async () => {
    /* THE ONE SCOPE WHOSE CONSEQUENCE IS NOT OBVIOUS FROM ITS NAME. "Everything"
       freezes every disposal the council can make, in every register, until
       somebody releases it — which is exactly right when it is what you meant
       and a silent halt to the whole module when it is not. Holding more is the
       safe direction, so this asks rather than refuses. */
    if (newHold.scopeKind === 'everything'
      && await ask({
        title: 'Place a hold over EVERYTHING?',
        consequence:
          'No record in any register can be destroyed while it is in force — every disposal run will report its records as held '
          + 'rather than destroying them. Nothing is destroyed or changed by placing it, and it can be released at any time.\n\n'
          + 'If the matter covers one register or one property or customer file, choose that instead: a narrower hold is easier to '
          + 'account for at audit.',
        confirmLabel: 'Hold everything',
      }) === null) return;
    setBusy(true);
    try {
      /* The two narrow scopes carry an identity the form cannot type. It is
         taken from the due-list row the officer chose and sent only for the
         scope it belongs to, so a leftover selection can never widen or
         mis-aim a hold placed at another scope. */
      const body = {
        ...newHold,
        ...(newHold.scopeKind === 'record' && holdRecord
          ? { blobTable: holdRecord.blobTable, blobColumn: holdRecord.blobColumn, rowId: holdRecord.rowId } : {}),
        ...(newHold.scopeKind === 'class' && holdClass ? { classId: holdClass.classId } : {}),
      };
      const r = await call('/api/disposal/holds', 'POST', body);
      flash(`Hold placed. It is currently stopping ${r.coveredNow} record(s) from being destroyed.`);
      setNewHold({ ...newHold, reason: '', reference: '', container: '' });
      setHoldRecord(null); setHoldClass(null);
      await loadHolds(); await loadDue();
    } catch (e) { oops(e); } finally { setBusy(false); }
  };

  /* RELEASING A HOLD REQUIRES A REASON, AND NOW ACTUALLY REQUIRES IT.
   *
   * This was a `window.prompt`, which cannot require anything: Cancel and an
   * empty box come back the same way, and " " passed `if (!reason)` — so a hold
   * that had stopped a destruction could be released with no recorded reason at
   * all, on the one control whose record IS the evidence. The dialog refuses an
   * empty or whitespace-only answer (see Dialog.tsx) rather than trusting the
   * call site to check. */
  const releaseHold = async (h: any) => {
    const reason = await ask({
      title: `Release the hold${h.reference ? ` ${h.reference}` : ''}?`,
      consequence: 'Releasing a hold makes these records destroyable again. They go back onto the due list and the next '
        + 'disposal run can include them. The hold itself is kept, released rather than deleted, because a hold that '
        + 'stopped a destruction is evidence.',
      confirmLabel: 'Release the hold', danger: true,
      reason: {
        label: 'Why is it being released?',
        placeholder: 'The access application has been finalised',
        hint: 'Kept on the hold permanently. This is what the council answers an audit with when asked why these records '
          + 'stopped being protected.',
      },
    });
    if (reason === null) return;
    try { await call(`/api/disposal/holds/${h.id}/release`, 'POST', { reason }); flash('Hold released.'); await loadHolds(); await loadDue(); }
    catch (e) { oops(e); }
  };

  const dueCols: GridCol[] = [
    { key: 'title', label: 'Document', render: (r) => (
        <span>{r.title || <i className="lg-text-muted">(not described)</i>}
          {r.container && <span className="lg-text-muted"> · {r.container}</span>}</span>) },
    { key: 'registerCode', label: 'Register', width: 150 },
    /* THE CLASS, AND WHAT IT ACTUALLY SAYS. A class may run from two or three
       dates with the LONGEST governing — "25 years after Date of Birth, or 7
       years after Termination Date". Showing the class number alone on the
       screen somebody proposes destructions from leaves them no way to see that
       the record's other leg has not been dated yet. */
    { key: 'classNo', label: 'Class', width: 260,
      render: (r) => (
        <div>
          <span>{r.authorityNumber || '—'} {r.classNo || ''}</span>
          {r.phrase && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-disposal-runs__box">{r.phrase}</div>}
        </div>),
      value: (r) => `${r.authorityNumber || ''} ${r.classNo || ''}` },
    /* Every leg with its own date, so "due in 2043 because the date of birth
       leg runs to then, even though the 7-year leg fell due in 2022" is
       readable rather than something a records officer has to reconstruct. A
       leg with no date is the one the record is waiting on, and it is marked. */
    { key: 'triggers', label: 'Runs from', width: 250,
      render: (r) => ((r.legs ?? []).length
        ? <div className="lg-fs-sm lg-disposal-runs__box-2">
            {r.legs.map((t: any) => (
              <div key={t.seq}>
                <span className="lg-text-muted">{t.text}</span>{' '}
                {t.date
                  ? <span>· {fmtDate(t.date)} → <b>{fmtDate(t.dueOn)}</b></span>
                  : <StatusChip label="no date yet" tone="warning" />}
              </div>
            ))}
            {(r.legs ?? []).length > 1 && (
              <div className="lg-text-muted lg-mt-1">{r.useEarliest ? 'Whichever is earlier' : 'Whichever is later'} governs</div>)}
          </div>
        : <span className="lg-text-muted">—</span>),
      value: (r) => (r.legs ?? []).map((t: any) => t.text).join('; ') },
    { key: 'dueOn', label: 'Due', width: 110,
      render: (r) => (
        <div>
          {fmtDate(r.dueOn)}
          {r.awaiting && <div className="lg-fs-xs lg-mt-1 lg-disposal-runs__tone">{r.awaiting}</div>}
        </div>),
      value: (r) => r.dueOn || '' },
    { key: 'category', label: 'State', width: 150,
      render: (r) => <StatusChip label={catLabel(r.category)} tone={toneOf(CATEGORY_TONE[r.category] || 'plain')} /> },
    { key: 'reason', label: 'Why', render: (r) => <span className="lg-text-muted">{r.reason}</span> },
  ];

  /* ---------------------------------------------------------------------------
   * WHAT A RECORDS OFFICER CAN DO TO A ROW OF THE DUE LIST.
   *
   * The list had no actions at all, which is why the module's central promise
   * was undeliverable: a record sitting under "Waiting on a trigger" said, in
   * the server's own words, that the event "has not happened yet, or has not
   * been recorded", and offered no way whatever to record it. Fourteen of the
   * twenty-four sentences in the shipped demonstration database are exactly
   * that, all of them waiting on a Disposal Date nobody could enter.
   *
   * Each action is hidden rather than disabled where it does not apply, because
   * a menu of greyed-out items on a register of four hundred thousand rows is a
   * menu nobody reads. The permission checks are the client stopping itself from
   * OFFERING work the officer cannot do; the API is the gate.
   * ------------------------------------------------------------------------- */
  const dueActions = [
    {
      label: 'Record the date…',
      /* Offered wherever a date can still be recorded — which is any row whose
         class runs from a date at all, not only the ones already marked as
         waiting. A date entered against the wrong record is corrected here too,
         and that correction is the reason the dialog can clear a leg. */
      hide: (r: any) => !canRecordDates || !(r.legs ?? []).length || r.category === 'edrms',
      onClick: (r: any) => setDating({ blobTable: r.blobTable, blobColumn: r.blobColumn, rowId: r.rowId, title: r.title }),
    },
    {
      label: 'Record the review decision…',
      /* Only on the class that says a person decides. Everything else gets its
         due date from its trigger, and a decision written over the top of that
         would be a second opinion about when the record falls due. */
      hide: (r: any) => !canRecordDates || r.category !== 'review',
      onClick: (r: any) => setDeciding({ blobTable: r.blobTable, blobColumn: r.blobColumn, rowId: r.rowId, title: r.title }),
    },
    {
      label: 'Hold just this document…',
      hide: () => !canHold,
      onClick: (r: any) => {
        setHoldRecord(r); setHoldClass(null);
        setNewHold({ ...newHold, scopeKind: 'record' });
        setTab('holds');
      },
    },
    {
      label: 'Hold this whole disposal class…',
      hide: (r: any) => !canHold || !r.classId,
      onClick: (r: any) => {
        setHoldClass(r); setHoldRecord(null);
        setNewHold({ ...newHold, scopeKind: 'class' });
        setTab('holds');
      },
    },
  ];

  const runCols: GridCol[] = [
    { key: 'reference', label: 'Run', width: 130 },
    { key: 'state', label: 'State', width: 120,
      render: (r) => <StatusChip label={r.state} tone={toneOf(RUN_TONE[r.state] || 'plain')} /> },
    { key: 'scopeNote', label: 'Scope' },
    { key: 'proposedByName', label: 'Proposed by', width: 160 },
    { key: 'authorisedByName', label: 'Authorised by', width: 160,
      render: (r) => r.authorisedByName || <span className="lg-text-muted">awaiting a second officer</span> },
    { key: 'itemCount', label: 'Records', width: 90, align: 'right' },
    { key: 'destroyedCount', label: 'Destroyed', width: 100, align: 'right' },
    { key: 'heldCount', label: 'Held', width: 80, align: 'right',
      render: (r) => (r.heldCount ? <StatusChip label={r.heldCount} tone="warning" /> : <span className="lg-text-muted">—</span>), value: (r) => r.heldCount },
    { key: 'failedCount', label: 'Failed', width: 80, align: 'right',
      render: (r) => (r.failedCount ? <StatusChip label={r.failedCount} tone="bad" /> : <span className="lg-text-muted">—</span>), value: (r) => r.failedCount },
  ];

  /* THE TWO REVIEW POPULATIONS. Separate grids rather than one, because they
     need different things done about them: a question needs an answer, and a
     held file needs somebody to accept that its retention starts from a date
     that has already passed. One grid with a mixed action column would put the
     wrong button in front of half the rows. */
  const askedCols: GridCol[] = [
    { key: 'reference', label: 'Record', width: 170,
      render: (r) => (
        <div>
          <b>{r.reference || '—'}</b>
          {r.summary && <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.summary}</div>}
        </div>) },
    { key: 'question', label: 'The question', render: (r) => (
        <div>
          <div className="lg-disposal-runs__box-2">{r.question}</div>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">Rule {r.seq} — {r.ruleLabel}</div>
        </div>) },
    { key: 'classNo', label: 'A "yes" files it as', width: 260,
      render: (r) => (
        <div>
          <span>{r.classRef || '—'}</span>
          {r.phrase && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-disposal-runs__box">{r.phrase}</div>}
        </div>),
      value: (r) => r.classRef || '' },
    { key: 'askedAt', label: 'Asked', width: 110, render: (r) => fmtDate(r.askedAt), value: (r) => r.askedAt || '' },
  ];

  const heldCols: GridCol[] = [
    { key: 'reference', label: 'Record', width: 170,
      render: (r) => (
        <div>
          <b>{r.reference || '—'}</b>
          {r.summary && <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.summary}</div>}
        </div>) },
    { key: 'classNo', label: 'Filed as', width: 260,
      render: (r) => (
        <div>
          <span>{r.classRef || '—'}</span>
          {r.phrase && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-disposal-runs__box">{r.phrase}</div>}
        </div>),
      value: (r) => r.classRef || '' },
    { key: 'documents', label: 'Documents', width: 100, align: 'right' },
    { key: 'note', label: 'Why it is held', render: (r) => <span className="lg-text-muted">{r.note}</span> },
    { key: 'heldSince', label: 'Since', width: 110, render: (r) => fmtDate(r.heldSince), value: (r) => r.heldSince || '' },
  ];

  /* ORDER IS THE RULE, SO ORDER IS A CONTROL.
     The sequence number alone showed the order without letting anybody change
     it, and a records manager who disagreed with LGERP's reading of FA450 had
     nothing to do about it but read the seed's own invitation to move a row. */
  const ruleCols: GridCol[] = [
    { key: 'seq', label: 'Order', width: 132,
      render: (r) => (
        <div className="lg-flex lg-items-center lg-gap-1">
          {/* ONE ROW AT A TIME, AND ALSO NOT.
              The arrows are the right control for "this one is one place too
              low" and they stay: two Tab stops, 26px targets, and they cannot
              land on the wrong row the way a drag can — a drag that lands one
              row out is a different retention with no error.
              The box beside them is what six rules did not need and twenty do.
              Moving rule 18 above rule 3 is seventeen clicks and seventeen
              round trips with arrows alone, and a records manager counting
              clicks stops rearranging the rules rather than getting the order
              right. It is a plain number input, so it is reachable, typable and
              spinnable from a keyboard, and it commits on Enter or on leaving
              the field rather than on every keystroke — a rule that reordered
              itself while somebody typed "18" would pass through 1. */}
          {canConfigure
            ? <RuleSeqBox rule={r} count={rules.length} busy={busy} onMove={(to) => { void moveRuleTo(r, to); }} />
            : <b className="lg-text-right lg-disposal-runs__b-i1">{r.seq}</b>}
          {canConfigure && (
            <>
              <button className="lg-btn--ghost lg-disposal-runs__move-btn" disabled={busy || r.seq <= 1} aria-label={`Move "${r.label}" up`}
                title="Evaluate this rule earlier" onClick={(e) => { e.stopPropagation(); void moveRule(r, -1); }}>↑</button>
              <button className="lg-btn--ghost lg-disposal-runs__move-btn" disabled={busy || r.seq >= rules.length} aria-label={`Move "${r.label}" down`}
                title="Evaluate this rule later" onClick={(e) => { e.stopPropagation(); void moveRule(r, 1); }}>↓</button>
            </>)}
        </div>),
      value: (r) => r.seq },
    { key: 'label', label: 'Rule', render: (r) => (
        <div>
          <b className={`${(r.isActive) ? 'lg-disposal-runs__b-i2--v1a' : 'lg-disposal-runs__b-i2--v1b'}`}>{r.label}</b>
          {!r.isActive && <StatusChip label="Switched off" tone="neutral" className="lg-ml-2" />}
          {r.isCatchAll && r.isActive && <StatusChip label="Catch-all" tone="neutral" className="lg-ml-2" />}
          <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.test}</div>
        </div>),
      value: (r) => r.label || '' },
    { key: 'action', label: 'Then', width: 120,
      render: (r) => <StatusChip label={r.action === 'review' ? 'Asks' : 'Files it'} tone={toneOf(r.action === 'review' ? 'warn' : 'brand')} /> },
    /* THE CLASS, AND WHAT IT ACTUALLY SAYS. "FA450-09.04" is not something a
       records manager can check against a legal instrument; "Destroy 20 years
       after the Completed Date" is. Both, always. */
    { key: 'classNo', label: 'As', width: 250,
      render: (r) => (
        <div>
          <span>{r.classRef || '—'}</span>
          {r.phrase && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-disposal-runs__box">{r.phrase}</div>}
        </div>),
      value: (r) => r.classRef || '' },
    { key: 'provenance', label: 'Where it came from',
      render: (r) => (
        <div>
          <span className={`${(r.needsConfirmation) ? 'lg-disposal-runs__span-i3--v1a' : 'lg-disposal-runs__span-i3--v1b'}`}>{r.provenance}</span>
          {r.problem && <div className="lg-fs-sm lg-mt-1 lg-disposal-runs__tone-2">{r.problem}</div>}
          {/* A RULE THAT CAN NEVER FIRE. Well-formed, active, a class beside it —
              and dead, because a catch-all above it matches everything and
              evaluation stops at the first rule that files. Nothing else on this
              screen would have said so. */}
          {r.unreachable && <div className="lg-fs-sm lg-mt-1 lg-disposal-runs__tone-2">{r.unreachable}</div>}
        </div>),
      value: (r) => r.provenance || '' },
  ];

  const ruleActions = [
    { label: 'Confirm', hide: (r: any) => !r.needsConfirmation || !canConfigure, onClick: (r: any) => { void confirmRule(r); } },
    { label: 'Edit', hide: () => !canConfigure, onClick: (r: any) => setRuleEdit({ ...r }) },
    { label: 'Switch off', hide: (r: any) => !canConfigure || !r.isActive, danger: true, onClick: (r: any) => { void toggleRule(r); } },
    { label: 'Switch back on', hide: (r: any) => !canConfigure || r.isActive, onClick: (r: any) => { void toggleRule(r); } },
    /* Deleting is only ever offered for a rule this council created. A shipped
       rule is switched off so that what the authority says stays legible beside
       what the council decided instead — and the server refuses it either way. */
    { label: 'Remove', hide: (r: any) => !canConfigure || !r.canDelete, danger: true, onClick: (r: any) => { void removeRule(r); } },
  ];

  const deadRules = rules.filter((r: any) => r.unreachable);
  const noCatchAll = rules.length > 0 && !rules.some((r: any) => r.isCatchAll && r.isActive);
  /* THE CHOSEN REGISTER, IN THE SERVER'S WORDS. The plural noun and the
     "no rules" sentence both come from outcome-facts.ts, so this screen says
     "permits" where a permit register is selected and cannot come to disagree
     with what the API says about the same register. The fallbacks are only for
     the moment before `entities` arrives. */
  const entity = ruleEntities.find((e: any) => e.entityCode === ruleEntity) ?? null;
  const entityRecords: string = entity?.recordLabelPlural || 'records of this register';
  const entityNote: string = entity?.noRulesNote
    || `There are no outcome rules for ${entityRecords}, so every one of them keeps the class its record type is mapped to.`;

  const holdCols: GridCol[] = [
    { key: 'reference', label: 'Reference', width: 140, render: (r) => r.reference || <span className="lg-text-muted">—</span> },
    { key: 'kind', label: 'Kind', width: 120 },
    { key: 'scopeKind', label: 'Covers', width: 260,
      render: (r) => <span>{r.scopeKind}{r.container ? ` · ${r.container}` : ''}{r.registerCode ? ` · ${r.registerCode}` : ''}{r.classNo ? ` · ${r.classNo}` : ''}</span> },
    { key: 'reason', label: 'Reason' },
    { key: 'state', label: 'State', width: 110,
      render: (r) => <StatusChip label={r.state.replace('_', ' ')} tone={toneOf(r.state === 'in_force' ? 'warn' : 'off')} /> },
    { key: 'placedByName', label: 'Placed by', width: 150 },
    { key: 'expiresOn', label: 'Expires', width: 110, render: (r) => fmtDate(r.expiresOn) },
  ];

  /* ---- THE FIVE QUEUES A RECORDS OFFICER WORKS ---------------------------
     Renderers rather than five inline blocks guarded by `tab === …`, so the
     shared strip can put each one inside a real tabpanel. This screen drew its
     own strip out of ghost buttons — no tab role at all, so not even the claim
     the other hand-rolled copies made: five stops in the keyboard tab order,
     nothing announced as a tab set, and nothing remembered, on a screen where
     the work is almost never on the first queue. */
  const queuePanel = (key: string) => {
    if (key === 'holds') return (
          <>
            <div className="lg-disposal-runs__panel">
              <div className="lg-group-head lg-disposal-runs__box-3">A hold beats a due date, always</div>
              <Lead tone="plain" className="lg-disposal-runs__lead-i4">
                A GIPA access application, litigation, an investigation or an audit freezes disposal of what it covers
                no matter what the authority says. Place the hold as soon as you know it exists — a hold can cover a
                whole register or a whole property file, so you do not need to know exactly which documents are caught.
                A held record is never destroyed, and a disposal run reports it as held rather than silently skipping it.
                Holds are released, never deleted: a hold that stopped a destruction is evidence.
              </Lead>
            </div>

            {canHold && (
              <div className="lg-disposal-runs__panel-2">
                <div className="lg-group-head lg-disposal-runs__box-3">Place a hold</div>
                <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
                  <label className="lg-fs-md lg-text-muted lg-fw-600">Kind{' '}
                    <select className="lg-input lg-disposal-runs__select" value={newHold.kind} onChange={(e) => setNewHold({ ...newHold, kind: e.target.value })} aria-label="Kind of hold">
                      <option value="gipa">GIPA application</option>
                      <option value="legal">Legal proceedings</option>
                      <option value="investigation">Investigation</option>
                      <option value="audit">Audit</option>
                      <option value="complaint">Complaint</option>
                      <option value="other">Other</option>
                    </select>
                  </label>
                  {/* FIVE SCOPES, BECAUSE THE API AND THE SCHEMA HAVE ALWAYS HAD FIVE.
                      Three were offered here, so a GIPA application over ONE
                      document had to be held as a whole property file or a whole
                      register. Over-holding is the safe direction and nothing was
                      ever destroyed by the gap, but the coverage screen's
                      per-hold narrowing exists to serve scopes nobody could
                      create, and a records officer who cannot say what the
                      application actually covers has a hold that is harder to
                      account for at audit, not easier. */}
                  <label className="lg-fs-md lg-text-muted lg-fw-600">Covers{' '}
                    <select className="lg-input lg-disposal-runs__select" value={newHold.scopeKind} aria-label="What the hold covers"
                      onChange={(e) => {
                        const scopeKind = e.target.value;
                        // A scope change abandons whatever the other scope was
                        // pointing at, so a hold can never be placed over a
                        // document that was chosen for a different question.
                        if (scopeKind !== 'record') setHoldRecord(null);
                        if (scopeKind !== 'class') setHoldClass(null);
                        setNewHold({ ...newHold, scopeKind });
                      }}>
                      <option value="record">One document</option>
                      <option value="container">One property or customer file</option>
                      <option value="class">A whole disposal class</option>
                      <option value="register">A whole register</option>
                      <option value="everything">Everything</option>
                    </select>
                  </label>
                  {/* THE TWO NARROW SCOPES ARE CHOSEN FROM THE DUE LIST, NOT TYPED.
                      A document is identified by its table, its column and its row
                      id, and a disposal class by a uuid; neither is something
                      anybody knows by heart, and a mistyped one is a hold that
                      silently holds nothing. So the due list carries the two row
                      actions that fill these in, and this says so rather than
                      offering a box that cannot be filled correctly. */}
                  {newHold.scopeKind === 'record' && (
                    <div className={`lg-fs-md lg-disposal-runs__box-4 ${(holdRecord) ? 'lg-disposal-runs__div-i5--v1a' : 'lg-disposal-runs__div-i5--v1b'}`} role="status">
                      {holdRecord
                        ? <>Holding <b>{holdRecord.title || 'this document'}</b>
                            {holdRecord.container ? ` · ${holdRecord.container}` : ''}
                            {holdRecord.classNo ? ` · ${holdRecord.authorityNumber} ${holdRecord.classNo}` : ''}</>
                        : <>Choose the document on the <b>Due list</b> tab and use “Hold just this document”. A document is
                            identified by the table and row it is stored in, which is not something to type.</>}
                    </div>)}
                  {newHold.scopeKind === 'class' && (
                    <div className={`lg-fs-md lg-disposal-runs__box-4 ${(holdClass) ? 'lg-disposal-runs__div-i6--v1a' : 'lg-disposal-runs__div-i6--v1b'}`} role="status">
                      {holdClass
                        ? <>Holding every record sentenced under <b>{holdClass.authorityNumber} {holdClass.classNo}</b>
                            {holdClass.classDescription ? ` — ${holdClass.classDescription}` : ''}</>
                        : <>Choose any record of the class on the <b>Due list</b> tab and use “Hold this whole disposal
                            class”. The hold then covers every record sentenced under it, including ones filed afterwards.</>}
                    </div>)}
                  {newHold.scopeKind === 'container' && (
                    <label className="lg-fs-md lg-text-muted lg-fw-600">Property / customer number{' '}
                      <input className="lg-input lg-disposal-runs__select" value={newHold.container} onChange={(e) => setNewHold({ ...newHold, container: e.target.value })} aria-label="Container" />
                    </label>)}
                  {newHold.scopeKind === 'register' && (
                    /* The same list the due list filters by, for the same
                       reason: a hold typed as "planning" against a register
                       stored as "planning_application" is a hold that silently
                       holds nothing, on the control whose whole job is to stop
                       a destruction within the hour. */
                    <label className="lg-fs-md lg-text-muted lg-fw-600">Register{' '}
                      <select className="lg-input lg-disposal-runs__select" value={newHold.registerCode} aria-label="Register"
                        onChange={(e) => setNewHold({ ...newHold, registerCode: e.target.value })}>
                        <option value="">Choose a register…</option>
                        {(due?.filters?.registers ?? []).map((r: any) => (
                          <option key={r.code} value={r.code}>{r.label} ({Number(r.count).toLocaleString('en-AU')} sentenced)</option>))}
                      </select>
                    </label>)}
                  <label className="lg-fs-md lg-text-muted lg-fw-600">Reference{' '}
                    <input className="lg-input lg-disposal-runs__select" value={newHold.reference} onChange={(e) => setNewHold({ ...newHold, reference: e.target.value })} placeholder="GIPA-2026-014" aria-label="Reference" />
                  </label>
                  <label className="lg-fs-md lg-text-muted lg-fw-600 lg-flex-1 lg-disposal-runs__label-i7">Reason{' '}
                    <input className="lg-w-full lg-input lg-disposal-runs__select" value={newHold.reason} onChange={(e) => setNewHold({ ...newHold, reason: e.target.value })} aria-label="Reason" />
                  </label>
                  <button className="lg-btn" onClick={() => { void placeHold(); }}
                    disabled={busy || !newHold.reason
                      || (newHold.scopeKind === 'register' && !newHold.registerCode)
                      || (newHold.scopeKind === 'container' && !newHold.container)
                      || (newHold.scopeKind === 'record' && !holdRecord)
                      || (newHold.scopeKind === 'class' && !holdClass)}>
                    Place the hold
                  </button>
                </div>
              </div>)}

            <DataGrid gridId="disposal-holds" columns={holdCols} rows={holds} error={holdsErr}
              actions={canHold ? [{ label: 'Release', hide: (r: any) => r.state !== 'in_force', onClick: (r: any) => { void releaseHold(r); } }] : []}
              empty={emptyState('Nothing is on hold.', 'A hold stops a record being destroyed while it is needed for a legal matter, a GIPA request or an investigation. Place one from the record itself; it overrides the disposal date until it is lifted.')} />
          </>
    );
    if (key === 'outcome') return (
          <>
            <div className="lg-disposal-runs__panel">
              <div className="lg-group-head lg-disposal-runs__box-3">The class follows the outcome</div>
              <Lead tone="plain" className="lg-disposal-runs__lead-i4">
                FA450 classes a development application by what <b>happened</b> to it — refused, approved subdivision,
                lapsed, significant — and none of that is known when it is lodged. So an application is filed under its
                type until it is determined, and the rules below re-sentence its whole file the moment the outcome is
                known. Two things then need a person, and they are the two lists here.
                <br /><br />
                A rule may <b>ask</b> instead of deciding. Significance turns on precedent, public interest and heritage;
                nothing in the register can tell those from an ordinary approval, and a wrong guess destroys a State
                archive that cannot be recovered — so iConciergeCRM asks rather than inferring it from a cost or an approval flag.
                <br /><br />
                And a rule <b>can never make a file destroyable today</b>. Determining an application lodged in 2009
                would otherwise produce a retention that ended years ago and hand the file to the next disposal run. The
                class is applied, but the date its period runs from is <b>not recorded</b> until you confirm it here, so
                nothing is due and nothing can be proposed in the meantime.
              </Lead>
            </div>

            <div className="lg-disposal-runs__panel-2">
              <div className="lg-group-head lg-disposal-runs__box-3">
                Waiting on a records decision{queue ? ` (${queue.totals.asked})` : ''}
              </div>
              <DataGrid gridId="disposal-outcome-asked" columns={askedCols} rows={queueErr ? [] : (queue?.asked || [])} error={queueErr}
                actions={canPropose ? [
                  { label: 'Yes', onClick: (r: any) => { void answerQuestion(r, 'yes'); } },
                  { label: 'No', onClick: (r: any) => { void answerQuestion(r, 'no'); } },
                ] : []}
                empty="No rule is waiting on a decision. A question appears here when a rule that ASKS matches a determined application. The shipped one asks whether an application is significant, because a significant application is kept for ever as a State archive and nothing in the register can tell that from an ordinary approval." />
            </div>

            <div className="lg-disposal-runs__panel-2">
              <div className="lg-group-head lg-disposal-runs__box-3">
                Held back — the outcome would have made these destroyable immediately{queue ? ` (${queue.totals.held})` : ''}
              </div>
              <DataGrid gridId="disposal-outcome-held" columns={heldCols} rows={queueErr ? [] : (queue?.held || [])} error={queueErr}
                actions={canPropose ? [{ label: 'Start the retention…', onClick: (r: any) => { void releaseHeld(r); } }] : []}
                empty="Nothing is being held back. A file appears here when its outcome moves it onto a class whose retention period had already ended (determining a 2009 application this morning), so that it cannot go straight into the next disposal run." />
            </div>

            <div className="lg-disposal-runs__panel-2">
              {/* THE REGISTER IS CHOSEN, NOT ASSUMED.
                  This panel was hard-wired to planning applications while the
                  server had always listed more than one register that publishes
                  facts. A council that wanted permit rules could write them
                  through the API and then had no screen that would show them
                  back — configuration you can make and cannot see. The selector
                  sits INSIDE the panel it governs, above the heading's own
                  paragraph and below nothing: no second search bar, no rule. */}
              <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-disposal-runs__box-3">
                <div className="lg-group-head lg-m-0" >The rules, in the order they are evaluated</div>
                <div className="lg-flex-1" />
                <label className="lg-fs-md lg-text-muted lg-fw-600">Register{' '}
                  <select className="lg-input lg-disposal-runs__select" value={ruleEntity} aria-label="Which register’s outcome rules"
                    /* The rules are CLEARED on the way out, not left showing
                       while the new register's arrive. Order, the catch-all and
                       the unreachable markings are all properties of one
                       register's rule set, and half a second of the planning
                       rules drawn under the heading "Permits and approvals" is
                       half a second of a records manager reading the wrong
                       register's retentions as this one's. */
                    onChange={(e) => { setRules([]); setRuleEntity(e.target.value); }}>
                    {(ruleEntities.length ? ruleEntities : [{ entityCode: ruleEntity, label: 'Planning applications' }])
                      .map((e: any) => <option key={e.entityCode} value={e.entityCode}>{e.label}</option>)}
                  </select>
                </label>
              </div>
              <div className="lg-fs-md lg-text-muted lg-mb-3 lg-disposal-runs__box-5">
                First match wins, so the order is the rule — a rule that files the record stops the scan, and a rule
                that <b>asks</b> does not. The ones marked as shipped came with iConciergeCRM from FA450 as a starting point:
                they run either way, because FA450&rsquo;s own distinctions are better than filing every record as
                &ldquo;other&rdquo;, but until your records manager confirms one it is iConciergeCRM&rsquo;s reading of the
                authority rather than your council&rsquo;s. {canConfigure
                  ? <>Change any of them — a shipped rule you disagree with is <b>switched off</b> rather than deleted,
                    so what the authority says stays beside what you decided instead. Nothing here re-sentences a record
                    that has already been decided, and nothing here destroys anything.</>
                  : <>Changing them needs the configuration permission.</>}
              </div>

              {/* A RULE THAT CAN NEVER FIRE, SAID ONCE AT THE TOP. It is on the
                  row too, but a records manager scanning six rules for the one
                  that is dead is the reader this is for. */}
              {deadRules.length > 0 && (
                <div className="lg-fs-md lg-mb-3 lg-disposal-runs__callout" role="status">
                  <b>{deadRules.length} rule{deadRules.length === 1 ? '' : 's'} can never fire.</b>{' '}
                  {deadRules.map((r: any) => `“${r.label}”`).join(', ')} {deadRules.length === 1 ? 'sits' : 'sit'} below the
                  catch-all, which matches every record — so evaluation never reaches {deadRules.length === 1 ? 'it' : 'them'}
                  {' '}and the {entityRecords} {deadRules.length === 1 ? 'it was' : 'they were'} written for are filed by the
                  catch-all instead. Move {deadRules.length === 1 ? 'it' : 'them'} up.
                </div>)}

              {noCatchAll && (
                <Lead>
                  <b>There is no catch-all.</b> One of these {entityRecords} that matches none of these rules keeps the
                  class its record type is mapped to at lodgement. That is a defensible answer — it is what happened
                  before outcome sentencing existed — but it means an ordinary approval is not filed by its outcome at all.
                </Lead>)}

              <DataGrid gridId="disposal-outcome-rules" empty={emptyState('No outcome rules yet.', 'A rule says that a record\'s class depends on how the matter ended, so a refused application is kept differently from an approved one. Add one where the outcome changes how long the record is kept.')} columns={ruleCols} rows={rules} error={rulesErr}
                actions={ruleActions}
                createLabel={canConfigure ? 'Add a rule' : undefined}
                onCreate={canConfigure ? () => setRuleEdit({ action: 'sentence' }) : undefined}
                /* A REGISTER WITH NO RULES EXPLAINS ITSELF, IN ITS OWN TERMS.
                   The sentence comes from the SERVER (outcome-facts.ts,
                   `noRulesNote`) because what an empty list MEANS is a fact
                   about the authority and it differs per register: for planning
                   applications it means the shipped rules have been removed and
                   significant applications are now being destroyed at ten
                   years; for permits it means nothing is wrong, because FA450
                   does not class permits by outcome and LGERP ships none. One
                   generic "no rules yet" would report the second council as
                   broken and the first as fine. */
                 />
            </div>
          </>
    );
    if (key === 'runs') return run ? (
          <>
            <div className="lg-disposal-runs__panel-2">
              <div className="lg-flex lg-items-center lg-gap-3 lg-wrap">
                <button className="lg-btn--ghost" onClick={() => { setRun(null); setRunErr(null); void loadRuns(); }}>← All runs</button>
                <b className="lg-fs-lg">{run.reference}</b>
                <StatusChip label={run.state} tone={toneOf(RUN_TONE[run.state] || 'plain')} />
                {run.immutable && <StatusChip label="immutable" tone="neutral" />}
                <div className="lg-flex-1" />
                {canAuthorise && run.state === 'proposed' && (
                  <button className="lg-btn" disabled={busy}
                    onClick={() => { void act(run.id, 'authorise', {}, 'Authorised. It can now be executed.'); }}>
                    Authorise this run
                  </button>)}
                {canExecute && run.state === 'authorised' && (
                  <button className="lg-btn" disabled={busy}
                    onClick={() => { void (async () => {
                      if (await ask({
                        title: `Destroy ${run.itemCount} record(s)?`,
                        consequence: `${run.itemCount} record(s) will be permanently destroyed. This cannot be undone.\n\n`
                          + 'Every record is checked again at the moment of destruction — a hold placed since this run was '
                          + 'proposed stops it, and the run reports it as held rather than destroying it.',
                        confirmLabel: `Destroy ${run.itemCount} record(s)`, danger: true,
                      }) === null) return;
                      void act(run.id, 'execute', {}, 'Running. Each record is checked again before it is destroyed.');
                    })(); }}>
                    Execute — destroy {run.itemCount} record(s)
                  </button>)}
                {canExecute && run.failedCount > 0 && (
                  <button className="lg-btn--ghost" disabled={busy}
                    onClick={() => { void act(run.id, 'retry-failed', {}, 'Retrying the failed items under the same authorisation.'); }}>
                    Retry {run.failedCount} failed
                  </button>)}
                {/* Opened with a short-lived download TICKET rather than the
                    session token, so a certificate link — which a records
                    officer will print, email and paste — never carries the
                    session in a URL, where it would reach logs and history. */}
                {run.state === 'executed' && (
                  <>
                    <button className="lg-btn--ghost" onClick={() => { void ensureDownloadTicket().then(() =>
                      window.open(withToken(`${API_BASE}/api/disposal/runs/${run.id}/certificate.html`), '_blank', 'noopener')); }}>
                      Certificate
                    </button>
                    <button className="lg-btn--ghost" onClick={() => { void ensureDownloadTicket().then(() =>
                      window.open(withToken(`${API_BASE}/api/disposal/runs/${run.id}/certificate.csv`), '_blank', 'noopener')); }}>
                      CSV
                    </button>
                  </>)}
              </div>
              <div className="lg-mt-3 lg-fs-md lg-text-ink lg-disposal-runs__box-6">
                {run.scopeNote}<br />
                Proposed by <b>{run.proposedByName || '—'}</b> {fmtDateTime(run.proposedAt)} ·{' '}
                {run.authorisedByName
                  ? <>Authorised by <b>{run.authorisedByName}</b> {fmtDateTime(run.authorisedAt)}</>
                  : <span className="lg-disposal-runs__tone">Awaiting a second officer — whoever proposed a run cannot authorise it</span>}
                {run.executedAt && <> · Executed {fmtDateTime(run.executedAt)}</>}
              </div>
              <div className="lg-mt-2 lg-flex lg-gap-2 lg-wrap">
                <StatusChip label={<>{run.itemCount} listed</>} tone="neutral" />
                <StatusChip label={<>{run.destroyedCount} destroyed</>} tone="good" />
                <StatusChip label={<>{run.heldCount} held back</>} tone="warning" />
                <StatusChip label={<>{run.failedCount} failed</>} tone={toneOf(run.failedCount ? 'bad' : 'off')} />
                {run.pending > 0 && <StatusChip label={<>{run.pending} still to do…</>} tone="progress" />}
              </div>
              {run.state === 'executed' && (
                <div className="lg-mt-3 lg-fs-sm lg-text-muted lg-disposal-runs__box-7">
                  The certificate is the council's evidence that these destructions were lawful, and the only answer
                  left to an access application for a record on it. Keep it permanently.
                </div>)}
            </div>

            <DataGrid gridId="disposal-run-items" columns={[
              { key: 'title', label: 'Document', render: (r) => r.title || <i className="lg-text-muted">(not described)</i> },
              { key: 'registerCode', label: 'Register', width: 140 },
              { key: 'classNo', label: 'Class', width: 190, render: (r) => `${r.authorityNumber || '—'} ${r.classNo || ''}` },
              { key: 'dueOn', label: 'Due', width: 110, render: (r) => fmtDate(r.dueOn) },
              { key: 'outcome', label: 'Outcome', width: 150, render: (r) => (
                  <StatusChip label={OUTCOME_LABEL[r.outcome] || 'Not actioned'} tone={toneOf(r.outcome === 'destroyed' ? 'good' : r.outcome === 'failed' ? 'bad' : r.outcome ? 'warn' : 'off')} />) },
              { key: 'outcomeDetail', label: 'Detail', render: (r) => <span className="lg-text-muted">{r.outcomeDetail}</span> },
            ]} rows={runErr ? [] : (run.items || [])} error={runErr} empty={emptyState('No records in this run.', 'Records are added to a run when it is built from the list of what is due for disposal. An empty run has not been populated yet.')} />
          </>
    ) : (
          <>
            <CappedRegisterNotice shown={runs.length} count={runsCount} noun="runs"
              advice={<>An older run has not gone anywhere: its certificate is permanent, and the items it destroyed still name it. Reach it from the record's own history, or from the certificate the council filed at the time.</>} />
            <DataGrid gridId="disposal-runs" columns={runCols} rows={runs} error={runsErr}
              onRowClick={(r) => { void openRun(r.id); }}
              toolbarExtra={<RegisterCountLine shown={runs.length} count={runsCount} noun="runs" />}
              empty={emptyState('No disposal runs yet.', 'A run is one authorised destruction: the records, who approved it, who carried it out and when. Start one from the records that are due, and the run becomes the council\'s evidence that it was done properly.')} />
          </>
    );
    if (key === 'privacy') return (
          <>
            <div className="lg-disposal-runs__panel">
              <div className="lg-group-head lg-disposal-runs__box-3">When a resident's erasure meets a retention</div>
              <Lead tone="plain" className="lg-disposal-runs__lead-i4">
                A resident can ask for their information to be destroyed, and some of it is under a retention the
                council is required by law to observe. Neither answer is automatic: iConciergeCRM will not silently destroy a
                record that is still required, and it will not silently refuse the resident either. The erasure is
                blocked with the class, the authority and the date it clears, and an officer with the privacy
                assessment permission may set that aside with a written reason, which is printed on the erasure
                certificate. A hold is different — it cannot be set aside, because it is somebody else's live legal
                process.
              </Lead>
            </div>
            <DataGrid gridId="disposal-erasure-waiting" columns={[
              { key: 'requestNumber', label: 'Request', width: 150 },
              { key: 'status', label: 'Status', width: 120 },
              { key: 'retentionConflicts', label: 'Under retention', width: 130, align: 'right' },
              { key: 'holdConflicts', label: 'Held', width: 90, align: 'right' },
              { key: 'earliestClearDate', label: 'Earliest clear date', width: 160, render: (r) => fmtDate(r.earliestClearDate) },
              { key: 'awaitingTrigger', label: 'No date yet', width: 120, align: 'right',
                render: (r) => (r.awaitingTrigger ? <StatusChip label={r.awaitingTrigger} tone="warning" /> : <span className="lg-text-muted">—</span>) },
              { key: 'raisedAt', label: 'Raised', width: 170, render: (r) => fmtDateTime(r.raisedAt) },
            ]} rows={waitingErr ? [] : (waiting?.requests || [])} error={waitingErr}
              empty="No open erasure request is waiting on a retention or a hold." />
            <Lead tone="plain" className="lg-disposal-runs__lead-i10">
              A request with records but <b>no date</b> is waiting on an event that has not happened yet — the file
              being closed, the property being sold. That is a normal state and can last years; tell the resident that
              plainly rather than giving them a date the council cannot keep.
            </Lead>
          </>
    );
    return (
          <>
            <div className="lg-disposal-runs__panel-2">
              <div className="lg-group-head lg-disposal-runs__box-3">What is due, and what is not</div>
              <Lead>
                A retention period runs from a TRIGGER — after the action is completed, after the file is closed, after
                the property is sold — and the trigger date is often not known when the document is captured. A record
                sitting here with no date is normal and can stay that way for a decade. Only <b>Due now</b> can be put
                into a disposal run; every other chip is here so you can see what the council holds and why nothing can
                be done with it yet.
                <br /><br />
                Some classes run from <b>more than one date</b> — "25 years after Date of Birth, or 7 years after
                Termination Date, whichever is the longer" — and every one of them is shown, with the date it has and
                the date it would fall due on. While <b>any</b> of them is missing the record is not due, however long
                ago the others passed. That is the whole of the protection: the classes with two dates are the ones
                about children, patients and people in care.
              </Lead>
              <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
                {Object.entries(due?.counts || {}).sort().map(([k, n]) => (
                  <button key={k} onClick={() => setCategory(category === k ? '' : k)}
                    className={`lg-btn--ghost lg-disposal-runs__button-i8 ${((category === k)) ? 'lg-disposal-runs__button-i8--v1a' : ''}`}>
                    {catLabel(k)} <b>{String(n)}</b>
                  </button>
                ))}
                {/* "Loading…" for ever was what a refused first read looked
                    like here, which on the row of category counts reads as a
                    council whose figures are still coming. */}
                {!due && <span className="lg-text-muted">{dueErr ? 'The counts could not be read.' : 'Loading…'}</span>}
                {due && !dueErr && !Object.keys(due.counts || {}).length && (
                  <span className="lg-text-muted lg-italic">
                    Nothing has been sentenced yet. Load a disposal authority's classes and sentence the register first.
                  </span>)}
              </div>
              {/* CHOSEN, NOT TYPED. These were two free-text boxes with the
                  placeholder "all": a records officer who typed "planning"
                  instead of "planning_application", or "FA 450" instead of
                  "FA450", got an empty list with nothing to say that the filter
                  was the problem — an empty due list reads as "nothing to
                  dispose of". Nobody should have to know a register code or an
                  authority number by heart on this screen. */}
              <div className="lg-flex lg-gap-3 lg-items-center lg-wrap">
                <label className="lg-fs-md lg-text-muted lg-fw-600">Register{' '}
                  <select className="lg-input lg-disposal-runs__select" value={register} onChange={(e) => setRegister(e.target.value)} aria-label="Register">
                    <option value="">Every register</option>
                    {(due?.filters?.registers ?? []).map((r: any) => (
                      <option key={r.code} value={r.code}>{r.label} ({Number(r.count).toLocaleString('en-AU')})</option>))}
                    {/* A register chosen before the options arrived, or one that
                        has since emptied, stays selectable rather than silently
                        resetting the filter under somebody's hand. */}
                    {register && !(due?.filters?.registers ?? []).some((r: any) => r.code === register) && (
                      <option value={register}>{register}</option>)}
                  </select>
                </label>
                <label className="lg-fs-md lg-text-muted lg-fw-600">Authority{' '}
                  <select className="lg-input lg-disposal-runs__select" value={authority} onChange={(e) => setAuthority(e.target.value)} aria-label="Authority">
                    <option value="">Every authority</option>
                    {(due?.filters?.authorities ?? []).map((a: any) => (
                      <option key={a.number} value={a.number}>{a.number} ({Number(a.count).toLocaleString('en-AU')})</option>))}
                    {authority && !(due?.filters?.authorities ?? []).some((a: any) => a.number === authority) && (
                      <option value={authority}>{authority}</option>)}
                  </select>
                </label>
                <div className="lg-flex-1" />
                {/* LEFT DEAD DELIBERATELY: what the button below is waiting for is
                    RECORDS that have fallen due, counted and shown on this panel,
                    not a field somebody fills in. `due` is also the read-back — a
                    disposal run must not be proposed before the screen has read
                    what would be in it. */}
                {canPropose && (
                  <button className="lg-btn" title="Nothing is due for disposal." disabled={busy || !(due?.counts?.due)} onClick={() => { void propose(); }}>
                    Propose a disposal run
                  </button>)}
              </div>
              {canPropose && (
                <div className="lg-fs-sm lg-text-muted lg-mt-2">
                  Proposing snapshots exactly what you can see. A second officer then has to authorise it, and every
                  record is checked again at the moment of destruction — a hold placed in between stops it.
                </div>)}
            </div>
            {/* AN EMPTY LIST IS NOT THE SAME AS AN EMPTY REGISTER, and telling
                the two apart is the whole job. "Nothing matches, try another
                category" was the same sentence whether the council had nothing
                sentenced at all, nothing due today, or two hundred records it
                is not allowed to touch. */}
            <DataGrid gridId="disposal-due" empty={emptyState('Nothing is due for disposal.', 'A record appears here once its retention period has run out and every trigger date on its class has passed. Nothing is listed until something is genuinely due, which on a new install means nothing for years.')} columns={dueCols} rows={dueErr ? [] : (due?.items || [])} error={dueErr}
              actions={dueActions}
               />
            {due?.truncated && (
              <div className="lg-fs-sm lg-text-muted lg-mt-2">
                Showing the first {due.shown} of {due.total}. The counts above are exact.
              </div>)}
          </>
    );
  };

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Records', 'Disposal')} />
      <div className="lg-p-5">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}

        {/* The shared tab strip. The badge on Outcome review is the count of
            files waiting for a judgement nobody may guess, which is why it is
            on the tab rather than inside the panel: it is the reason to open
            it. */}
        <ScreenTabs remember="records.disposal" value={tab} onChange={(k) => {
          setTab(k as typeof tab);
          if (k === 'runs') { void loadRuns(); void loadRunsCount(); }
        }} tabs={[
          { key: 'due', label: 'Due list', render: () => queuePanel('due') },
          { key: 'holds', label: 'Holds', render: () => queuePanel('holds') },
          { key: 'outcome', label: 'Outcome review', render: () => queuePanel('outcome'),
            badge: <TabBadge n={queue ? queue.totals.asked + queue.totals.held : 0} tone="warn"
              title="Files waiting for a judgement a system may not guess" /> },
          { key: 'runs', label: 'Disposal runs', render: () => queuePanel('runs') },
          { key: 'privacy', label: 'Erasure conflicts', render: () => queuePanel('privacy') },
        ]} />

        {ruleEdit && (
          /* The register goes in, so the class chooser ranks the authorities for
             a PERMIT when a permit rule is being written and the read-back
             sentence says "permit" rather than "application". A form that named
             the wrong register would offer the right control over the wrong
             authorities. */
          /* The vocabulary is only handed over once it is THIS register's. A
             permit rule offered `is_subdivision` because the planning facts
             were still cached would be a rule that matches nothing for ever,
             which is the one failure outcome-facts.ts exists to prevent. Null
             draws "Loading the facts this register answers…". */
          <OutcomeRuleEditor draft={ruleEdit} vocab={vocabFor === ruleEntity ? vocab : null} busy={busy}
            entityCode={ruleEntity} recordLabel={entity?.recordLabel || 'record'}
            onClose={() => setRuleEdit(null)} onSave={saveRule} />
        )}

        {/* RECORDING THE EVENT A RETENTION RUNS FROM. Both dialogs reload the
            due list on the way out rather than patching a row locally: a
            recorded date can move a record between three categories at once and
            change four of the counts above it, and a screen that guessed at that
            would show a records officer a due list that is not the one a run
            would be built from. See RecordTriggerDate.tsx. */}
        {dating && (
          <RecordTriggerDateDialog doc={dating} onClose={() => setDating(null)}
            onDone={(m) => { setDating(null); flash(m); void loadDue(); }} />
        )}
        {deciding && (
          <ReviewDecisionDialog doc={deciding} onClose={() => setDeciding(null)}
            onDone={(m) => { setDeciding(null); flash(m); void loadDue(); }} />
        )}

        {/* The product's own confirmation dialog, for every consequential action
            on this screen. See Dialog.tsx. */}
        {confirmNode}
      </div>
    </div>
  );
}

/**
 * THE RULE'S POSITION, TYPED.
 *
 * Its own component because it holds a draft: the cell shows what has been typed
 * while it is being typed, and only asks the server to move the rule when the
 * field is left or Enter is pressed. Keeping that draft in the parent would mean
 * one shared "being edited" value for a table of twenty rows, and re-rendering
 * the parent on every keystroke of a screen that is already polling.
 *
 * It is a `<input type="number">` rather than a `<select>` of positions: a
 * select of twenty options is twenty arrow presses to reach the last one, which
 * is the same problem as the arrows.
 *
 * An out-of-range or nonsense entry snaps back to the rule's real position
 * rather than being clamped and applied. Clamping is worse than refusing here —
 * somebody who types 30 in a list of 20 meant something, and quietly moving the
 * rule to 20 is a retention change they did not ask for.
 */
function RuleSeqBox({ rule, count, busy, onMove }: {
  rule: any; count: number; busy: boolean; onMove: (to: number) => void;
}) {
  const [draft, setDraft] = useState<string>('');
  const shown = draft === '' ? String(rule.seq ?? '') : draft;
  const commit = () => {
    const n = Number(draft);
    setDraft('');
    if (!draft.trim() || !Number.isFinite(n)) return;
    if (n < 1 || n > count || n === rule.seq) return;   // snap back, change nothing
    onMove(n);
  };
  return (
    <input type="number" min={1} max={count} value={shown} disabled={busy}
      aria-label={`Position of "${rule.label}" in the order, 1 to ${count}`}
      title="Type a position and press Enter to move this rule there"
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); commit(); }
        if (e.key === 'Escape') { e.preventDefault(); setDraft(''); }
      }}
      className="lg-text-center lg-fs-md lg-fw-700 lg-disposal-runs__rule-seq-box-input" />
  );
}

/* ===========================================================================
 * WRITING ONE OUTCOME RULE.
 *
 * ============================= WHAT A RULE IS ==============================
 *
 * A fact the register publishes, a test, a value, and then either a class to
 * file the record under or a question to put to a records officer. There is no
 * free text anywhere in the condition — migration 0232's header says why, and
 * it is the whole shape of this form: the alternative is a condition somebody
 * types, which is arbitrary SQL evaluated on a screen that decides
 * destructions. A council writes rules out of the facts the product knows how
 * to answer and cannot write one the product cannot answer honestly.
 *
 * ====================== WHY THE FORM READS AS A SENTENCE ===================
 *
 * The fields are laid out and captioned so the finished rule reads as the
 * English it is — "When the determination is one of refused, withdrawn, file it
 * under FA450-09.06 (destroy 7 years after the Completed Date)" — and the
 * sentence is printed back before it is saved. A records manager who cannot
 * read a rule cannot check it, and this table decides whether a development
 * file is kept for seven years, twenty, or for ever.
 *
 * ============================ THE CLASS IS CHOSEN ==========================
 *
 * …with the one control, exactly as a mapping's class and a per-document
 * override's class are chosen. Browse-first, headings not selectable, the
 * authorities ranked for this kind of record. Nothing here asks anybody to know
 * a class number by heart, and nothing here is a second picker.
 * ========================================================================= */
function OutcomeRuleEditor({ draft, vocab, busy, entityCode, recordLabel, onClose, onSave }: {
  draft: any; vocab: any | null; busy: boolean;
  /** The register the rule belongs to — planning applications, permits, or
   *  whatever else outcome-facts.ts publishes next. It selects the authorities
   *  the class chooser ranks and the noun the read-back sentence uses. */
  entityCode: string;
  recordLabel: string;
  onClose: () => void; onSave: (d: any) => Promise<string | null>;
}) {
  const [d, setD] = useState<any>({
    id: draft.id ?? null,
    label: draft.label ?? '',
    factCode: draft.factCode ?? '',
    operator: draft.operator ?? '',
    value: draft.value ?? '',
    action: draft.action ?? 'sentence',
    classId: draft.classId ?? null,
    question: draft.question ?? '',
    reason: draft.reason ?? '',
  });
  /* The class as the chooser hands it back, so the card can show the number,
     the path and the retention sentence without a second fetch. Seeded from the
     rule being edited so an existing choice is not shown as "nothing chosen". */
  const [pick, setPick] = useState<any | null>(draft.classId
    ? { id: draft.classId, number: draft.classRef || draft.classNo, name: draft.className || '', phrase: draft.phrase || null }
    : null);
  /* THE SCHEDULE CLASS, TRACKED SEPARATELY FROM WHAT IS DISPLAYED.
     The chooser hands back a CLASSIFICATION from its browse and search tabs and
     a SCHEDULE CLASS from its retention tab. Both carry `classId` — the class
     that actually sentences — but a classification that has no schedule class
     behind it carries a null one, and that is a real state: it files documents
     somewhere without saying how long they are kept. Kept apart so that case
     can be refused with a sentence instead of silently saving the class the
     rule had before. */
  const [classId, setClassId] = useState<string | null>(draft.classId ?? null);
  const choose = (c: any | null) => { setPick(c); setClassId(c ? (c.classId ?? null) : null); };
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const facts: any[] = vocab?.facts?.filter((f: any) => f.isActive !== false) ?? [];
  const operators: any[] = vocab?.operators ?? [];
  const fact = facts.find((f: any) => f.factCode === d.factCode) ?? null;
  const kind = String(fact?.valueKind ?? 'text');
  /* Only the tests that can MEAN anything about this kind of value. "approved"
     is not greater than "refused", and a form that offered the comparison would
     be inviting a retention decided on alphabetical order — the server refuses
     it, and a form that offers what the server refuses is a trap. */
  const ops = operators.filter((o: any) => !fact || o.kinds.includes(kind));
  const op = ops.find((o: any) => o.code === d.operator) ?? null;
  const isCatchAll = !d.factCode;
  const allowed: string[] = fact?.allowedValues ?? [];

  const set = (patch: any) => setD((x: any) => ({ ...x, ...patch }));

  /** The rule as one sentence, printed back before it is saved. */
  const preview = (() => {
    const when = isCatchAll
      ? `For every ${recordLabel} no rule above this one has filed`
      : `When ${(fact?.label || d.factCode || 'a fact').toLowerCase()} ${op ? op.label.toLowerCase() : '…'}`
        + (op?.needsValue ? ` ${d.value || '…'}` : '');
    const then = d.action === 'review'
      ? `ask a records officer: “${d.question || '…'}” — and file it under ${pick ? classRef(pick.classificationAuthority || pick.authority, pick.classNo || pick.number) : '…'} only if the answer is yes`
      : `file it under ${pick ? classRef(pick.classificationAuthority || pick.authority, pick.classNo || pick.number) : '…'}`;
    return `${when}, ${then}.`;
  })();

  const save = async () => {
    setErr(null); setSaving(true);
    try {
      /* The chooser hands back a CLASSIFICATION (which carries the schedule
         class it files to) from the browse and search tabs, and a SCHEDULE
         CLASS from the retention tab. Both name the class in `classId`; the
         classification's own `id` is not one, so it is never used here. */
      if (pick && !classId) {
        setErr('That classification has no retention class behind it, so a rule pointed at it would sentence nothing. '
          + 'Choose another, or use the Retention schedule tab to name the class directly.');
        return;
      }
      setErr(await onSave({ ...d, classId }));
    } finally { setSaving(false); }
  };

  return (
    <Drawer width={720} onClose={onClose}
      title={d.id ? 'Change an outcome rule' : 'Add an outcome rule'}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy || saving} onClick={() => { void save(); }}>
          {saving ? 'Saving…' : d.id ? 'Save the rule' : 'Add the rule'}
        </button>
      </>}>
      <div className="lg-drawer-body">
        {err && <div className="lg-err" role="alert">{err}</div>}
        {!vocab && <div className="lg-fs-md lg-text-muted lg-mb-3">Loading the facts this register answers…</div>}

        <div className="lg-fs-md lg-text-muted lg-mb-4 lg-disposal-runs__outcome-rule-editor-box">
          A rule tests one fact this register genuinely answers and then either files the record or asks you a
          question. It is built by choosing rather than by typing a condition, so a rule that iConciergeCRM cannot answer
          honestly cannot be written — and a rule that matches nothing for ever is invisible.
          {d.id && draft.isShipped && (
            <> This rule came with iConciergeCRM from FA450. Changing it clears its confirmation, because a confirmation is
              about the rule as it stood.</>)}
        </div>

        <div className="lg-field">
          <label className="lg-label" htmlFor="orl">What to call it</label>
          <input id="orl" className="lg-input" value={d.label} onChange={(e) => set({ label: e.target.value })}
            placeholder="Approved subdivision" />
          <div className="lg-hint">What the rules screen, the review queue and the record&rsquo;s own panel call it.</div>
        </div>

        <div className="lg-field">
          <label className="lg-label" htmlFor="orf">When…</label>
          <div className="lg-flex lg-gap-2 lg-wrap">
            <select id="orf" className="lg-input lg-mb-0 lg-disposal-runs__outcome-rule-editor-select lg-disposal-runs__select-i11"
              value={d.factCode} onChange={(e) => set({ factCode: e.target.value, operator: '', value: '' })}>
              <option value="">Everything else — the catch-all</option>
              {facts.map((f: any) => <option key={f.factCode} value={f.factCode}>{f.label}</option>)}
            </select>
            {!isCatchAll && (
              <select className="lg-input lg-mb-0 lg-disposal-runs__outcome-rule-editor-select lg-disposal-runs__select-i12" aria-label="The test"
                value={d.operator} onChange={(e) => set({ operator: e.target.value, value: '' })}>
                <option value="">Choose a test…</option>
                {ops.map((o: any) => <option key={o.code} value={o.code}>{o.label}</option>)}
              </select>)}
            {!isCatchAll && op?.needsValue && (
              allowed.length
                /* A CLOSED SET IS CHOSEN, NEVER TYPED. `allowed_values` is read
                   from the council's OWN catalogue when the facts are published,
                   so a status this council renamed shows its new spelling — and
                   a rule cannot be built on a code that stopped existing. */
                ? (op.multi
                    ? <input className="lg-input lg-mb-0 lg-disposal-runs__outcome-rule-editor-select lg-disposal-runs__input-i13" aria-label="Values, separated by commas"
                        list="orl-allowed" value={d.value} onChange={(e) => set({ value: e.target.value })}
                        placeholder={allowed.slice(0, 2).join(', ')} />
                    : <select className="lg-input lg-mb-0 lg-disposal-runs__outcome-rule-editor-select lg-disposal-runs__select-i14" aria-label="The value"
                        value={d.value} onChange={(e) => set({ value: e.target.value })}>
                        <option value="">Choose a value…</option>
                        {allowed.map((v) => <option key={v} value={v}>{v}</option>)}
                      </select>)
                : <input className="lg-input lg-mb-0 lg-disposal-runs__outcome-rule-editor-select lg-disposal-runs__input-i15" aria-label="The value"
                    value={d.value} onChange={(e) => set({ value: e.target.value })}
                    placeholder={kind === 'date' ? '2026-07-01' : kind === 'number' ? '0' : 'a value'} />)}
          </div>
          <datalist id="orl-allowed">{allowed.map((v) => <option key={v} value={v} />)}</datalist>
          <div className="lg-hint">
            {isCatchAll
              ? `A rule with no test matches EVERY record, so it must be last and there can only be one. It is what catches an ordinary ${recordLabel} no other rule names.`
              : fact?.description || 'Only the facts this register genuinely answers are offered, so a rule cannot match nothing for ever.'}
            {!isCatchAll && op?.multi && allowed.length ? ` Separate several with commas. This fact can be: ${allowed.join(', ')}.` : ''}
          </div>
        </div>

        <div className="lg-field">
          <label className="lg-label" htmlFor="ora">…then</label>
          <select id="ora" className="lg-input" value={d.action} onChange={(e) => set({ action: e.target.value })}>
            {(vocab?.actions ?? [{ code: 'sentence', label: 'File it under a class' }, { code: 'review', label: 'Ask a records officer' }])
              .map((a: any) => <option key={a.code} value={a.code}>{a.label}</option>)}
          </select>
          <div className="lg-hint">
            {(vocab?.actions ?? []).find((a: any) => a.code === d.action)?.description
              || 'A rule either files the record, or asks a records officer and lets the rules below it decide meanwhile.'}
          </div>
        </div>

        {d.action === 'review' && (
          <div className="lg-field">
            <label className="lg-label" htmlFor="orq">The question</label>
            <input id="orq" className="lg-input" value={d.question} onChange={(e) => set({ question: e.target.value })}
              placeholder="Is this a significant application — one of precedent, substantial public interest, or affecting a heritage item?" />
            <div className="lg-hint">
              Written so a records officer can answer it from the file. A judgement is never guessed: nothing in the
              register can tell precedent or public interest from an ordinary approval, and a wrong guess destroys a
              State archive that cannot be recovered.
            </div>
          </div>)}

        <div className="lg-field">
          <label className="lg-label">{d.action === 'review' ? 'A “yes” files it under' : 'Files it under'}</label>
          <ClassificationChooser value={pick} entityCode={entityCode} register={entityCode}
            allowSchedule onPickSchedule={choose} onPick={choose} />
          {pick && !classId && (
            <div className="lg-fs-md lg-mt-2 lg-disposal-runs__outcome-rule-editor-callout" role="alert">
              That classification has no retention class behind it, so it says where a document files and nothing about
              how long it is kept — a rule pointed at it would sentence nothing. Choose another, or set its schedule
              class on Administration → Records Mapping first.
            </div>)}
          <div className="lg-hint">
            The same control as everywhere else. A heading cannot be chosen — it is a function or an activity, carries
            no retention period and authorises nothing, so a rule pointed at one would sentence nothing while looking
            configured.
          </div>
        </div>

        <div className="lg-field">
          <label className="lg-label" htmlFor="orr">Why (kept on every sentence this rule makes)</label>
          <input id="orr" className="lg-input" value={d.reason} onChange={(e) => set({ reason: e.target.value })}
            placeholder="FA450-09.04 — approved subdivisions, destroy 20 years after the Completed Date, because the lot layout outlives the file." />
          <div className="lg-hint">
            Written onto the record, so &ldquo;why is this file kept for twenty years&rdquo; has an answer that is not
            archaeology.
          </div>
        </div>

        {/* THE RULE READ BACK, BEFORE IT IS SAVED. */}
        <div className="lg-fs-md lg-text-ink lg-disposal-runs__outcome-rule-editor-panel">
          <div className="lg-fw-700 lg-mb-1">This rule says</div>
          {preview}
          <div className="lg-text-muted lg-mt-2">
            First match wins. A new rule is placed above the catch-all so it is reached; move it afterwards with the
            arrows on the rules list.
          </div>
        </div>
      </div>
    </Drawer>
  );
}
