import { useEffect, useMemo, useRef, useState } from 'react';
import { ImplementationGuide, GuideForStep } from './ImplementationGuide';
import { Lead } from './ScreenTabs';
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import { api, downloadMigrationPackage } from './api';
import { PURPLE, fmtDate, fmtDateTime, fmtMoney, cssVars, cssPx } from './ui';
import { PageShell } from './ScreenChrome';
import { RegisterHead, RegisterScroll } from './GridChrome';
import { chunkByBytes, sampleSlice, toCsv, downloadText } from './csv';
import { ReadinessPanel, LedgerPanel, type FixResolver } from './MigrationReadiness';
/* THE RECORDS STEP. Not a dataset — nothing is uploaded — which is why it is a
 * component rather than another entry in the server's plan: the work is a
 * DECISION a council makes about its own filing, and the wizard is where that
 * decision is finally asked for. See MigrationRecords.tsx for why an unmapped
 * council is described but not sentenced. */
import { RecordsStep } from './MigrationRecords';
import { CivicaAuthorityKit } from './CivicaAuthorityKit';
import { useConfirm } from './Dialog';
import './styles/screens/batch4.css';
import './styles/screens/migration50.css';
import { StatusChip, type StatusTone } from './ui';

/* =============================================================================
 * MigrationWizard — "set up your council": get a council's world into LGERP.
 *
 * ---- What this screen is now, and what it used to be -----------------------
 * It used to parse the CSV in the browser and POST every row as one request
 * body. That worked for a template file and for nothing else: the body limit is
 * 30 MB and 100,000 properties is 30–60 MB, so a real property register failed
 * outright; under the limit it froze the tab for fifteen to twenty-five minutes
 * inside a single HTTP request; and there was no undo, no resume and no way to
 * re-run a corrected file without creating duplicates.
 *
 * None of that is true any more, and none of it is fixed here — it is fixed in
 * the API. What this file does is stop being the bottleneck:
 *
 *   1. open a batch            POST /api/migration/batches      → { batchId, maxChunkBytes }
 *   2. upload the RAW file     POST …/batches/:id/chunk { seq, content }   (4 MB slices)
 *   3. start it                POST …/batches/:id/start         → returns at once
 *   4. poll                    GET  …/batches/:id               → rows seen / applied / failed / stage
 *
 * No request is held open for the duration of a load, so the size limit, the
 * query timeout and the frozen tab are all gone. Closing the tab does nothing to
 * the load — it is a job row drained by the server's worker — and this screen
 * REATTACHES to a batch that is still running when the operator comes back (see
 * `Reattach` below).
 *
 * ---- The status vocabulary, which is the trap ------------------------------
 * A batch finishes in one of several terminal statuses, and `partially_completed`
 * — every row decided, at least one failed — is one of them. On a real council
 * extract it is the NORMAL outcome: the good rows are in. A poller that waits
 * for `completed` alone waits forever on a load that finished ten minutes ago
 * and looks, to the operator, exactly like a hang.
 *
 * So terminality is never decided here. The progress response carries `finished`
 * and the whole vocabulary in `terminalStatuses`; `batchFinished()` below reads
 * them and this file contains no list of statuses of its own. If the server ever
 * adds one, this screen already knows about it.
 *
 * ---- Where the CSV is parsed ----------------------------------------------
 * On the server. The browser slices the text for the upload and takes a leading
 * sample for `POST /api/migration/analyse`, which is what reports the headers,
 * the auto-mapping and the distinct lookup values. There is no parser in this
 * file — see csv.ts for the one the two remaining row-posting screens share.
 *
 * ---- The race that used to be in here --------------------------------------
 * The old `ingest` read its field list out of a `useEffect` fetch. Picking a file
 * before that fetch resolved mapped every column to "don't import", with no
 * message, and it never recovered. Nothing here reads a field list to build a
 * mapping: the mapping comes back from `analyse`, in the response to the file
 * itself, and the field list for the dropdowns arrives with the plan before a
 * step can be rendered at all.
 * ===========================================================================*/

type Field = { code: string; label: string; required?: boolean; hint?: string | null; kind?: string };
type NaturalKey = { field: string; label: string; describe: string; sequence?: string | null };
type Step = {
  key: string; label: string; order: number; tiesToAccount: string | null;
  guidance?: string | null; naturalKey: NaturalKey; dependsOn: string[]; fields: Field[];
  links?: Array<{ column: string; required: boolean; how: string | null }>; linksTo?: string[]; extraColumns?: number;
  /** An EXTRA permission this dataset needs on top of migration.run, or null.
   *  Staff Sign-ins declares admin.users: that loader creates sign-in accounts
   *  with the role named in the file, which is the same act as creating one by
   *  hand and asks for the same permission. Sent by the server so this screen
   *  can say so before an officer prepares a file to be refused. */
  permission?: string | null;
  /** 'source-folder' when this dataset's CSV is an INDEX of files rather than
   *  the data itself. The documents step is the only one: a council's scanned
   *  material is far too large to upload, so the manifest comes through the
   *  browser and the files are read from a folder the ADMINISTRATOR declared on
   *  the server. Null everywhere else. */
  filesFrom?: string | null;
  /** Build 50: where the step sits in the load order, and its group. */
  position?: number; group?: string; groupLabel?: string;
};

/* Build 50 (Changes v13): the two icons on every step. Drawn here rather than
   taken from a font so they print and read the same everywhere. */
/** "Chart of Accounts" reads as "your chart of accounts file"; an acronym keeps its capitals. */
function lowerFirst(label: string) { return label.split(' ').map((w) => (/^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase())).join(' '); }
export function ImportIcon() { return <svg className="lg-mig50__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12" /><path d="M7 10l5 5 5-5" /><path d="M4 17v3h16v-3" /></svg>; }
export function ExportIcon() { return <svg className="lg-mig50__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3" /><path d="M7 8l5-5 5 5" /><path d="M4 17v3h16v-3" /></svg>; }

/**
 * Has this load stopped changing?
 *
 * The ONE place this screen decides that, and it decides it with what the server
 * said rather than with a list of its own. `finished` is computed by the API from
 * `TERMINAL_BATCH_STATUSES`; `terminalStatuses` is that list, sent on every
 * progress response so a caller never has to carry a copy that can go stale.
 * `partially_completed` is in it — a file with one bad row still loaded.
 */
export function batchFinished(p: any): boolean {
  if (!p) return false;
  if (typeof p.finished === 'boolean') return p.finished;
  const vocabulary: string[] = Array.isArray(p.terminalStatuses) ? p.terminalStatuses : [];
  return vocabulary.includes(String(p.status ?? ''));
}

/**
 * The same question about a LISTED batch, which does not carry the vocabulary
 * with it — `GET /batches` is a summary, not a progress response.
 *
 * `vocabulary` is what a progress response told us, learned once and reused. The
 * fallback while it is unknown is "finished", deliberately: a batch that has
 * stopped and is reported as still running puts a banner on the screen that
 * never goes away, and there is no arrangement of dates that distinguishes the
 * two — a run that FAILED has no finish time either, which is exactly how a
 * refused file came to be described as "loading now…".
 */
function listedRunning(b: any, vocabulary: string[] | null): boolean {
  if (!vocabulary) return false;
  return !vocabulary.includes(String(b?.status ?? ''));
}

/** The stage words the API uses, as something to read. Presentation only —
 *  nothing branches on these, and an unknown one is shown as it arrives. */
const STAGE_WORDS: Record<string, string> = {
  uploading: 'Receiving the file',
  queued: 'Waiting for a worker',
  parsing: 'Reading the file',
  checking: 'Checking the file as a whole',
  validating: 'Checking every row',
  applying: 'Writing rows',
  sequences: 'Advancing the number generators',
  finalising: 'Posting journals and reconciling',
  done: 'Finished',
  failed: 'Stopped',
  // `refused` is the file being decided against rather than the run breaking.
  // It is terminal on the FIRST attempt — see the two-kinds-of-failure note in
  // loader.types.ts — so this word never has to be reconciled with the load
  // appearing to start over, which is exactly what it used to do.
  refused: 'Refused',
  // An upload whose slices stopped arriving and was swept by the maintenance
  // job: the partial file has been deleted and the batch closed as `cancelled`,
  // which is terminal, so it stops being offered for reattach. Not `failed` —
  // nothing broke and nothing will retry it — and not `refused`, which means we
  // read the file and decided against it. See the ABANDONED UPLOADS note in
  // MaintenanceService.
  abandoned: 'Abandoned',
  reverting: 'Undoing',
  reverted: 'Undone',
};

/** Which grouping of the plan a dataset belongs to, from its order. The plan is
 *  ordered by dependency, and these are the four places the order changes
 *  character — foundations, then the roll, then the money, then the org chart. */
/* ---- WHY THIS IS A BAND TABLE AND NOT A MAP KEYED ON THE WHOLE NUMBER ----
 *
 * It used to be `Record<number, string>` looked up with `Math.floor(order)`,
 * which works only while every band happens to be a whole number apart. Two
 * families share the eights: the four disposal-authority steps (8.05 to 8.2)
 * and the service request steps (8.1, 8.2), so every one of them floored to 8
 * and drew under the recordkeeping heading. On the screen that reads as
 * "Disposal Authority Classes, Service Request History, Disposal Class
 * Mapping, Service Request Notes", all four under "the rules a record is kept
 * and destroyed by" — which is true of two of them.
 *
 * A step under the wrong heading is a step somebody skips, which is the same
 * sentence the note below this one was written for. A list of bands with a
 * range each says what it means, holds fractions, and lets a family be
 * inserted between two others without renumbering anything.
 * ----------------------------------------------------------------------- */
const PHASE_BANDS: Array<{ from: number; to: number; label: string }> = [
  { from: 0, to: 2, label: 'Foundations — load these first' },
  /* Water sits in the rate roll band because that is what a water account hangs
     off: the account's assessment is NOT NULL and the payer is kept in step with
     the assessment's ratepayer by trigger, so the accounts cannot be loaded
     before the roll. The readings are the reason the band had to be renamed —
     a water bill is the difference between two numbers somebody read off a
     dial, so the history is not optional. */
  { from: 2, to: 3, label: 'The rate roll, and the water accounts that hang off it' },
  { from: 3, to: 5.4, label: 'Sub-ledgers and opening balances' },
  /* Job costing, plant and fleet, and the store. They sit after the opening
     balances because the opening stock is posted against a control account, and
     before the organisation because a machine's maintenance job is a job. */
  { from: 5.4, to: 6, label: 'The works, the plant and the store' },
  { from: 6, to: 6.5, label: 'The organisation — the elected council and what approvals route to' },
  /* The registers a council BUILDS rather than brings. They sit after the
     organisation and before the paper because that is the order a council does
     them in: the money, the people, then the things the council offers. Each
     of these has a staff screen made for it; the steps are for the council with
     eighty halls and a spreadsheet rather than four and an afternoon. */
  { from: 6.5, to: 6.8, label: 'What the council hires out, and what a development contributes' },
  /* The contracts come before the three registers because a lease can sit under
     a contract and a legal document can be filed against one, and because a
     contract is the thing most likely to be mid-flight on the day of go-live. */
  { from: 6.8, to: 6.84, label: 'Contracts, their variations and the contractors’ certificates' },
  /* The cemetery register is the largest single volume in the product and a
     State archive kept permanently. It is in the wizard rather than on a screen
     because there is no version of a cutover in which somebody keys a century
     of interments. */
  { from: 6.84, to: 7, label: 'The cemeteries, the leases and the legal register' },
  { from: 7, to: 7.5, label: 'The paper — everything the registers hang off' },
  /* The catalogue a service request hangs off, and then the history itself.
     Five configuration steps that did not exist until a council pointed out
     that "set up your council" sent them to another screen to key two hundred
     request types by hand. */
  { from: 7.5, to: 8.04, label: 'Service requests — the catalogue, then the history' },
  { from: 8.04, to: 9, label: 'Recordkeeping — the rules a record is kept and destroyed by' },
];

function phaseLabel(order: number): string {
  return PHASE_BANDS.find((b) => order >= b.from && order < b.to)?.label ?? '';
}

/** Entity → the count in `GET /api/migration/status` that proves it is loaded,
 *  whichever route the data came in by. Datasets with no count of their own fall
 *  back to their batch history. */
const COUNT_OF: Record<string, string> = {
  accounts: 'accounts', suburbs: 'suburbs', streets: 'streets', property: 'properties',
  customer: 'customers', assessments: 'assessments', debtors: 'debtors', creditors: 'creditors', assets: 'assets',
  /* NINE OF TWENTY-TWO COULD PROVE THEMSELVES LOADED, and the other thirteen
     fell back to this session's batch history — so a council that had loaded
     their valuations, their ownership or their org structure on an earlier
     install, or restored a database, was shown an unticked step and invited to
     load it all again. The counts are register counts, which is the honest
     question for a step whose job is to populate a register. */
  valuations: 'valuations', ownership: 'ownership', arrears: 'arrears', fees: 'fees',
  org_unit: 'orgUnits', position: 'positions', employee: 'employees',
  cost_centres: 'costCentres', gl_projects: 'glProjects', gl_sub_projects: 'glSubProjects',
  disposal_classes: 'disposalClasses', disposal_authority_schedule: 'disposalClasses',
  disposal_authority_classification: 'disposalClassifications',
  /* Counted as MIGRATED requests and migrated notes rather than as every
     request and every note — otherwise the step would tick itself the moment a
     resident reported a pothole, and a council that had not loaded its history
     would be told that it had. */
  requests: 'requests', request_notes: 'requestNotes',
  budget: 'budget', reserves: 'reserves', investments: 'investments',
  borrowings: 'borrowings', grants: 'grants',
  /* THE TWENTY-SEVEN STEPS FOR THE SIX MODULES BUILT AFTER THIS MAP WAS
     WRITTEN. Every one of them is a register whose job is to be populated, so
     every one can prove itself loaded, and a council that loaded its water
     readings last week is not invited to load them again. */
  water_schemes: 'waterSchemes', water_tariffs: 'waterTariffs', water_accounts: 'waterAccounts',
  water_meters: 'waterMeters', water_readings: 'waterReadings',
  job_codes: 'jobCodes', job_types: 'jobTypes', jobs: 'jobs',
  plant_groups: 'plantGroups', plant: 'plant', plant_rates: 'plantRates',
  plant_meters: 'plantMeters',
  stock_locations: 'stockLocations', stock_items: 'stockItems',
  /* Counted as OPENING MOVEMENTS, not as items carrying a quantity: on hand is
     a cache of the movement ledger, and counting the cache would tick this step
     for a store whose figures came from receipts entered by hand. */
  stock_onhand: 'stockOnHand',
  contracts: 'contracts', contract_variations: 'contractVariations',
  contractor_compliance: 'contractorCompliance',
  /* The eight go-live datasets added on 2 November (loaders.go-live.ts). Pay
     details count employees that have a tax scale and a bank account, which is
     what the step exists to supply. */
  trust_holdings: 'trustHoldings', asset_components: 'assetComponents', employee_pay: 'employeePay',
  leave_balances: 'leaveBalances', employee_allowances: 'employeeAllowances',
  employee_deductions: 'employeeDeductions', risks: 'risks', contract_securities: 'contractSecurities',
  cemeteries: 'cemeteries', cemetery_sections: 'cemeterySections',
  cemetery_plots: 'cemeteryPlots', cemetery_rights: 'cemeteryRights',
  cemetery_interments: 'cemeteryInterments', cemetery_memorials: 'cemeteryMemorials',
  leases: 'leases', lease_charges: 'leaseCharges', legal_documents: 'legalDocuments',
};

type Phase = 'file' | 'map' | 'values' | 'run';

type StepState = {
  fileName: string;
  /** The raw text, kept so a preview can be committed without re-picking the
   *  file. Never parsed here — it is uploaded in slices. */
  text: string;
  /** One sentence when the file's character set had to be inferred — a council
   *  export is usually Windows-1252 and decoding it as UTF-8 silently corrupts
   *  every accent. See csv-encoding.mjs. */
  encodingNote?: string | null;
  analysis: any | null;
  /** their header → our field code. The shape `POST /batches` expects. */
  mapping: Record<string, string>;
  /** our field code → { their value: our value }. */
  valueMap: Record<string, Record<string, string>>;
  dateFormat: 'DMY' | 'MDY' | 'ISO';
  phase: Phase;
  batchId: string | null;
  batchMode: 'preview' | 'commit';
  uploading: { sent: number; total: number } | null;
  /** Which declared source folder this manifest's paths are relative to — an
   *  ID from the server's list, never a path typed here. Documents only. */
  sourceRoot: string;
};
const blankStep = (): StepState => ({
  fileName: '', text: '', analysis: null, mapping: {}, valueMap: {}, dateFormat: 'DMY',
  phase: 'file', batchId: null, batchMode: 'preview', uploading: null, sourceRoot: '',
});

const errText = (e: any) => String(e?.message || e);

/**
 * `canRun` — every write on this screen needs the `migration.run` permission,
 * and so does the file ANALYSIS: /api/migration/analyse is gated with the rest
 * because it reads a council's extract. The nav entry is gated too, so normally
 * you never reach here without it; this is the second half, for the case where
 * the screen is reached some other way. Without it the wizard is still worth
 * opening — the plan, the dependency order, the templates and the whole go-live
 * checklist are reads — so it shows those and says plainly that choosing a file
 * needs an authorised officer, rather than offering a picker that 403s.
 *
 * `resolveFix` turns a readiness item's `fixHref` into the navigation that fixes
 * it, or null where this build has no screen for that target.
 */
export function MigrationWizard({ canRun = true, can, resolveFix }:
  { canRun?: boolean; can?: (perm: string) => boolean; resolveFix?: FixResolver }) {
  const [steps, setSteps] = useState<Step[]>([]);
  /* -1 is "Before you start" (build 50), 0..steps.length-1 the datasets, then
     steps.length is Records and steps.length + 1 the go-live checklist. */
  const [idx, setIdx] = useState(-1);
  const [store, setStore] = useState<Record<string, StepState>>({});
  const [batches, setBatches] = useState<any[]>([]);
  /** The server's list of statuses that mean "this load will not change again",
   *  learned from a progress response and reused for the batch LIST, which does
   *  not carry it. Never written down here — see loader.types.ts for why. */
  const [vocabulary, setVocabulary] = useState<string[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [status, setStatus] = useState<any>(null);
  /* THE STEPS THIS COUNCIL IS NOT BEING OFFERED, and why. The server decides
     this, from the same module switches the authorisation guard enforces, so
     the screen cannot disagree with what a load will actually be allowed to do.
     Said out loud rather than silently leaving the rail shorter: an operator
     following a written cutover plan must not be left wondering whether the
     wizard has lost a step. */
  const [offModules, setOffModules] = useState<Array<{ key: string; label: string; steps: number }>>([]);
  /* HOW EVERY OTHER MODULE IS SET UP, which this screen could not say before.
     The rail is the datasets that arrive as a FILE. A module whose
     configuration is a screen did not appear here at all, so there was no
     difference between "this one needs no file" and "nobody ever wrote the
     loader": both looked like silence, and five modules were in the second
     state. The server now answers for every module in the catalogue, staff and
     resident, and names the screen and the reason.
     apps/api/src/migration/setup-coverage.ts says why. */
  const [setupMap, setSetupMap] = useState<Array<{
    module: string; side: 'staff' | 'resident'; label: string;
    via: 'loaders' | 'screen'; steps: string[]; where: string | null; why: string | null;
  }>>([]);
  const [setupOpen, setSetupOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.migPlan()
      .then((p) => {
        const list: Step[] = p.steps;
        setSteps(list);
        setOffModules(Array.isArray(p.offModules) ? p.offModules : []);
        setSetupMap(Array.isArray(p.moduleSetup) ? p.moduleSetup : []);
        const s: Record<string, StepState> = {};
        list.forEach((st) => { s[st.key] = blankStep(); });
        setStore(s);
      })
      .catch((e) => setError(errText(e)));
    refreshBatches();
    // DELIBERATE: the row counts are a progress read beside the wizard, not the
    // wizard. The plan above reports its own failure into `error`, and a missing
    // count shows as no count rather than as a wrong one.
    api.migStatus().then((r) => { setStatus(r); setCounts(r?.counts ?? {}); }).catch(() => undefined);
  }, []);

  async function refreshBatches() {
    try {
      const list = await api.migBatches();
      setBatches(list);
      // One progress read teaches this screen the terminal vocabulary for every
      // row in the list. Only ever done when we do not already have it.
      if (!vocabulary && list.length) {
        const p = await api.migBatch(list[0].id).catch(() => null);
        if (Array.isArray(p?.terminalStatuses)) setVocabulary(p.terminalStatuses);
      }
    } catch { /* the wizard still works without the history */ }
  }

  /* ---------------------------------------------------------------------------
   * THE TWO STEPS THAT ARE NOT DATASETS, AND WHY THEY ARE IN THIS ORDER.
   *
   * `idx` walks the server's plan, and then two steps that upload nothing:
   *
   *   idx === steps.length       RECORDS. Where the council's records file and
   *                              how long they are kept. It is LAST of the work
   *                              because the wizard's order is a dependency
   *                              order and both of its dependencies point here:
   *                              a mapping is only meaningful once the disposal
   *                              AUTHORITIES are loaded (the recordkeeping
   *                              datasets immediately above), and sentencing
   *                              only matters once the DOCUMENTS exist (the
   *                              Scanned Documents step). Put it earlier and it
   *                              is a screen asking a council to file records it
   *                              does not have yet against authorities it has
   *                              not loaded.
   *
   *   idx === steps.length + 1   ARE WE READY TO GO LIVE — the checklist, which
   *                              now counts the records work with everything
   *                              else, so a council that skipped this step is
   *                              told so there rather than finding out when a
   *                              destruction cannot be authorised.
   * ------------------------------------------------------------------------- */
  const onOverview = idx < 0;
  const onRecords = steps.length > 0 && idx === steps.length;
  const onFinal = steps.length > 0 && idx > steps.length;
  const step = onRecords || onFinal || onOverview ? null : steps[idx];
  const st = step ? store[step.key] : null;

  function patch(key: string, p: Partial<StepState>) {
    setStore((s) => ({ ...s, [key]: { ...s[key], ...p } }));
  }

  // ---- What is already loaded, and what is still running -------------------
  const byEntity = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const b of batches) {
      if (!m.has(b.entity)) m.set(b.entity, []);
      m.get(b.entity)!.push(b);
    }
    return m;
  }, [batches]);

  const loaded = useMemo(() => {
    const set = new Set<string>();
    for (const [entity, key] of Object.entries(COUNT_OF)) if (Number(counts[key] ?? 0) > 0) set.add(entity);
    for (const [entity, list] of byEntity) {
      if (list.some((b) => b.mode === 'commit' && !b.revertedAt && Number(b.rowsApplied ?? 0) > 0)) set.add(entity);
    }
    return set;
  }, [counts, byEntity]);

  /** Build 50: steps whose latest load is in the register but has not been
   *  accepted (kept) or rewound yet. */
  const awaiting = useMemo(() => {
    const set = new Set<string>();
    for (const [entity, list] of byEntity) {
      /* A load that has stopped changing (by the server's own vocabulary, never a list of ours) and wrote rows. */
      const last = list.filter((b) => b.mode === 'commit' && Number(b.rowsApplied ?? 0) > 0 && !listedRunning(b, vocabulary))
        .sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)))[0];
      if (last && !last.revertedAt && !last.acceptedAt) set.add(entity);
    }
    return set;
  }, [byEntity, vocabulary]);
  const [workbooks, setWorkbooks] = useState<Array<{ area: string; title: string; steps: number }>>([]);
  useEffect(() => { api.migWorkbooks().then(setWorkbooks).catch(() => setWorkbooks([])); }, []);

  /** The batches this screen is still waiting on — classified with the server's
   *  own terminal vocabulary, never with a list of our own. */
  const running = useMemo(() => batches.filter((b) => listedRunning(b, vocabulary)), [batches, vocabulary]);
  /** The still-running batches worth OFFERING, which is not all of them: the one
   *  already open on the step in front of you is not something to reattach to. */
  const elsewhere = running.filter((b) => !(step && b.entity === step.key && b.id === st?.batchId));

  const labelOf = (key: string) => steps.find((s) => s.key === key)?.label ?? key;
  const missingDeps = (s: Step) => (s.dependsOn ?? []).filter((d) => !loaded.has(d));

  // ---- Opening a file ------------------------------------------------------
  // Nothing about the mapping is decided in the browser. The text is read, a
  // leading sample goes to the server, and the server answers with the headers,
  // its best guess at each column and the distinct values of every lookup field.
  async function onFile(e: any) {
    const f = e.target.files?.[0];
    if (!f || !step) return;
    setError(null);
    /* NOT `f.text()`, which decodes as UTF-8 whatever the file is. A council's
       export is almost always Windows-1252, and decoding that as UTF-8 turns
       every accent and smart quote into a replacement character — silently, and
       permanently, because a migration is not re-run. See csv-encoding.mjs. */
    /* Build 46 (demo D2): a workbook is read on the server, one tab at a time,
       and arrives here as the same text a CSV would. */
    let text = ''; let note: string | null = null;
    if (/\.xlsx$/i.test(f.name)) {
      try {
        const b64 = await new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result || '').replace(/^data:[^,]*,/, '')); r.onerror = () => bad(new Error('The workbook could not be read.')); r.readAsDataURL(f); });
        const x = await api.migXlsxToCsv({ dataBase64: b64 });
        text = x.text; note = `Read the "${x.sheet}" tab of the workbook${x.sheets.length > 1 ? ` (it also has ${x.sheets.filter((n: string) => n !== x.sheet).join(', ')}; save another tab on its own to load it)` : ''}.`;
      } catch (err: any) { setError(errText(err)); return; }
    } else {
      const read = await readCsvFile(f);
      text = read.text; note = encodingNotice(read);
    }
    if (!text.trim()) { setError('That file is empty.'); return; }
    patch(step.key, { fileName: f.name, text, encodingNote: note, analysis: null, mapping: {}, valueMap: {}, batchId: null, phase: 'map' });
    setBusy(true);
    try {
      const a = await api.migAnalyse({ entity: step.key, sample: sampleSlice(text) });
      const mapping: Record<string, string> = {};
      for (const c of a.columns as any[]) if (c.field) mapping[c.header] = c.field;
      patch(step.key, { analysis: a, mapping, dateFormat: (a.defaultDateFormat as any) || 'DMY' });
    } catch (err: any) {
      setError(errText(err));
      patch(step.key, { phase: 'file' });
    } finally { setBusy(false); }
  }

  // ---- Upload and start ----------------------------------------------------
  async function runBatch(mode: 'preview' | 'commit') {
    if (!step || !st) return;
    setError(null);
    try {
      const created = await api.migCreateBatch({
        entity: step.key, fileName: st.fileName, mapping: st.mapping,
        options: {
          dateFormat: st.dateFormat, valueMap: st.valueMap,
          // An ID out of the server's own list. The browser never sends a path:
          // a folder that is not one the administrator declared cannot be named
          // into existence here, which is what keeps "run the cutover" from
          // meaning "read any file on the server".
          ...(step.filesFrom === 'source-folder' && st.sourceRoot ? { sourceRoot: st.sourceRoot } : {}),
        },
        mode,
      });
      const slices = chunkByBytes(st.text, Number(created.maxChunkBytes) || 4 * 1024 * 1024);
      patch(step.key, { phase: 'run', batchId: null, uploading: { sent: 0, total: slices.length } });
      for (let i = 0; i < slices.length; i++) {
        await api.migUploadChunk(created.batchId, i, slices[i]);
        patch(step.key, { uploading: { sent: i + 1, total: slices.length } });
      }
      await api.migStartBatch(created.batchId);
      patch(step.key, { batchId: created.batchId, batchMode: mode, uploading: null });
      refreshBatches();
    } catch (e: any) {
      setError(errText(e));
      patch(step.key, { phase: 'values', uploading: null });
    }
  }

  /** Attach the run panel to a batch that already exists — one this operator
   *  started before closing the tab, or one somebody else started. */
  function attach(entity: string, batchId: string, mode: 'preview' | 'commit') {
    const i = steps.findIndex((s) => s.key === entity);
    if (i >= 0) setIdx(i);
    patch(entity, { batchId, batchMode: mode, phase: 'run' });
  }

  useEffect(() => {
    if (!running.length) return;
    const t = setTimeout(() => refreshBatches(), 3000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running.length, batches]);

  async function loadStatus() {
    setBusy(true);
    try { const r = await api.migStatus(); setStatus(r); setCounts(r?.counts ?? {}); }
    catch (e: any) { setError(errText(e)); }
    finally { setBusy(false); }
  }
  useEffect(() => { if (onFinal) { loadStatus(); refreshBatches(); } /* eslint-disable-next-line */ }, [onFinal]);

  /** Every dataset, plus Records, plus the go-live checklist. */
  const total = steps.length + 2;

  return (
    /* WHERE THIS SCREEN'S <h1> COMES FROM.
       PageShell renders this title inside a ScreenTitleBar, and ScreenTitleBar's
       title element is an <h1>, so this screen has one, and it is the one
       a11y.ts mirrors into <title>. Verified by server-rendering this component:
       exactly one <h1>, reading "Set up your council, data migration". There is
       deliberately no second heading of that level below: two <h1>s in the same
       <main> would make "which one names this screen" a question of source
       order, and the step heading in StepBody is an <h2> because a wizard step is
       a section of this page rather than a page of its own. */
    <PageShell title="Set up your council, data migration">
      <div className="lg-flex lg-gap-0 lg-migration-wizard__box">
        <StepRail
          steps={steps} idx={idx} onPick={setIdx} loaded={loaded} byEntity={byEntity}
          running={new Set(running.map((b) => b.id))}
          missingDeps={missingDeps} labelOf={labelOf} onFinal={onFinal} onRecords={onRecords}
          awaiting={awaiting} onOverview={onOverview}
        />

        <div className="lg-flex-1 lg-migration-wizard__box-2 lg-migration-wizard__div-i1">
          {error && <div className="lg-err" role="alert">{error}</div>}

          {elsewhere.length > 0 && (
            <div role="status" className="lg-mb-4 lg-fs-md lg-migration-wizard__card-3">
              <b>{elsewhere.length === 1 ? 'A load is still running.' : `${elsewhere.length} loads are still running.`}</b>{' '}
              They run on the server, so closing this tab does not stop them.
              <div className="lg-flex lg-wrap lg-gap-2 lg-mt-2">
                {elsewhere.map((b) => (
                  <button key={b.id} type="button" className="lg-btn--sm" onClick={() => attach(b.entity, b.id, b.mode)}>
                    Reattach: {labelOf(b.entity)} ({Number(b.rowsApplied ?? 0).toLocaleString()} of {Number(b.rowsSeen ?? 0).toLocaleString()} rows)
                  </button>
                ))}
              </div>
            </div>
          )}

          {onOverview ? (
            /* BEFORE YOU START (build 50, Changes v13): what used to sit above
               every step, said once. How every module is set up, moving from
               Civica Authority, and a workbook for every group of steps. */
            <section aria-labelledby="mig-overview-h">
              <h2 id="mig-overview-h" className="lg-fs-xl lg-text-brand lg-mb-2">Before you start</h2>
              {/* Build 51 (Changes v14): the implementation guide for the consultant. */}
              {guideOpen ? <ImplementationGuide onClose={() => setGuideOpen(false)} /> : (
                <div className="lg-guide__launch">
                  <div><b>Implementation guide</b><div className="lg-fs-md">Every phase of an implementation, from the first meeting to the handover: who does what, the steps, checklists to tick and tips. Print the whole guide or any part of it, or save it as PDF.</div></div>
                  <button type="button" className="lg-btn" onClick={() => setGuideOpen(true)}>Open the implementation guide</button>
                </div>
              )}
              {/* Build 61 (Changes v21): the whole migration package, every step's export in one zip. */}
              <MigrationPackageCard canRun={canRun} steps={steps.length} />
              <div className="lg-fs-md lg-mb-4">
                The steps on the left load a council&rsquo;s data in the order it hangs together: the ledger&rsquo;s
                codes first, then the land, the people and who owns what, the rate roll, the money, the assets, the
                works, the organisation and its budgets, and the registers and services last. A step never comes
                before the data it needs. Each step can export what is already loaded, and every import shows its
                results for you to accept, or to rewind so nothing is kept.
              </div>
          {offModules.length > 0 && (
            <div role="status" className="lg-mb-4 lg-fs-md lg-text-ink lg-migration-wizard__card">
              <strong>{offModules.reduce((n, m) => n + m.steps, 0)} step(s) are not on this list</strong>
              {' '}because the module they belong to is switched off for this council:{' '}
              {offModules.map((m) => `${m.label} (${m.steps})`).join(', ')}.
              <span className="lg-block lg-mt-1 lg-text-muted lg-fs-md">
                Nothing is lost. An administrator can switch a module back on under
                Administration, Modules, and its steps return here. A council that does not
                run one of these has nothing to load for it.
              </span>
            </div>
          )}

          {/* THE REST OF THE SETUP. Collapsed by default, because the rail is the
              work and this is the answer to "what else do I have to do". A module
              with no file to load is named here with the screen it is set up on
              and the reason there is no file, so an operator never has to wonder
              whether a module is missing from this screen or missing a loader. */}
          {setupMap.length > 0 && (
            <div className="lg-mb-4 lg-fs-md lg-migration-wizard__card-2 lg-mig50__overview-card">
              <button
                type="button"
                aria-expanded={setupOpen}
                onClick={() => setSetupOpen((v) => !v)}
                className="lg-btn--ghost lg-migration-wizard__button"
              >
                {setupOpen ? 'Hide' : 'Show'} how every module is set up
                {' '}({setupMap.filter((m) => m.side === 'staff' && m.via === 'screen').length} of{' '}
                {setupMap.filter((m) => m.side === 'staff').length} need no file)
              </button>
              {setupOpen && (
                <div className="lg-mt-3">
                  <div className="lg-fs-md lg-text-muted lg-mb-2">
                    The steps on the left are the datasets that arrive as a file. Everything else a
                    council sets up is below, with where it is done and why there is no file for it.
                    A resident module is a front door onto a staff module, so it is set up with that one.
                  </div>
                  {(['staff', 'resident'] as const).map((side) => (
                    <div key={side} className="lg-mb-3">
                      <div className="lg-fs-sm lg-text-muted lg-uppercase lg-mb-1 lg-migration-wizard__text">
                        {side === 'staff' ? 'Staff modules' : 'Resident app'}
                      </div>
                      {setupMap.filter((m) => m.side === side).map((m) => (
                        <div key={`${m.side}:${m.module}`} className="lg-migration-wizard__box-3">
                          <b>{m.label}</b>
                          {m.via === 'loaders'
                            ? <span className="lg-text-muted">{' '}&middot; {m.steps.length} step(s) on the left</span>
                            : <span className="lg-text-muted">{' '}&middot; no file to load</span>}
                          {m.where && <div className="lg-fs-md">Set up on: {m.where}</div>}
                          {m.why && <div className="lg-fs-md lg-text-muted">{m.why}</div>}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Moving from Civica Authority (CRM-14): the extract, the matching
              and the reconciliation, loading through the steps on the left. */}
          <CivicaAuthorityKit canRun={canRun} />

              {workbooks.length > 0 && (
                <div className="lg-mig50__overview-card">
                  <h3 className="lg-fs-lg lg-mb-1">Workbooks with every dataset</h3>
                  <div className="lg-fs-md lg-text-muted lg-mb-2 lg-mig53__lead">One Excel workbook per group of steps, and one with every dataset. Each tab is a dataset in load order with its column headings, an example row, and a field guide to every column. Fill one in and give it to the step, or save each tab as its own file.</div>
                  <div className="lg-mig50__wb">
                    {workbooks.map((w) => <a key={w.area} href={api.migWorkbookUrl(w.area)} className="lg-text-brand lg-fw-600 lg-fs-md"><ImportIcon />{w.title} ({w.steps})</a>)}
                  </div>
                </div>
              )}
              <button type="button" className="lg-btn lg-mt-2" onClick={() => setIdx(0)}>Start with step 1, {steps[0]?.label || 'the first step'} &rsaquo;</button>
            </section>
          ) : onFinal ? (
            <>
              <div className="lg-fs-sm lg-text-muted lg-uppercase lg-migration-wizard__text">Step {total} of {total}</div>
              <ReadinessPanel resolveFix={resolveFix} />
              <LedgerPanel status={status} busy={busy} onRefresh={loadStatus} />
            </>
          ) : onRecords ? (
            /* Records. `canRun` is not the gate here — this step uploads nothing.
               Writing a mapping is `admin.config`, which is what the mapping API
               asks for; a records officer without it still gets the whole step as
               a read, because the unmapped count IS their work list and hiding it
               would be hiding the records work from the records officer. */
            <RecordsStep
              key="records"
              stepNumber={steps.length + 1} total={total}
              canEdit={!can || can('admin.config')}
              resolveFix={resolveFix}
              onBack={() => setIdx((i) => Math.max(i - 1, 0))}
              onNext={() => setIdx(steps.length + 1)} />
          ) : step && st ? (
            <StepBody
              key={step.key}
              step={step} st={st} idx={idx} total={total} busy={busy}
              canRun={canRun && (!step.permission || !can || can(step.permission))}
              missingPermission={step.permission && can && !can(step.permission) ? step.permission : null}
              missing={missingDeps(step)} labelOf={labelOf} history={byEntity.get(step.key) ?? []}
              running={new Set(running.map((b) => b.id))}
              patch={(p) => patch(step.key, p)}
              onFile={onFile}
              onRun={runBatch}
              onAttach={(id, mode) => attach(step.key, id, mode)}
              // DELIBERATE, as above: a count that will not refresh is left as
              // it was rather than reported; the batch itself reports its own.
              onBatchChanged={() => { refreshBatches(); api.migStatus().then((r) => setCounts(r?.counts ?? {})).catch(() => undefined); }}
              onVocabulary={(v) => setVocabulary((cur) => (cur ? cur : v))}
              onBack={() => setIdx((i) => Math.max(i - 1, 0))}
              onNext={() => setIdx((i) => Math.min(i + 1, steps.length))}
              onGoTo={(entity) => { const i = steps.findIndex((s) => s.key === entity); if (i >= 0) setIdx(i); }}
            />
          ) : <div className="lg-text-muted">Loading the plan…</div>}
        </div>
      </div>
    </PageShell>
  );
}

/* ---------------------------------------------------------------------------
 * The step rail — the dependency order, made visible.
 *
 * A council cannot load rate assessments before properties, and the failure when
 * they try is a wall of "property 1234 is not in the register" that reads like a
 * broken file rather than a step done out of order. So the order is the rail:
 * numbered, grouped by the four places the plan changes character, ticked when a
 * dataset is in, and marked with what is still missing when it is not.
 * ------------------------------------------------------------------------- */
/* Build 50: the step numbers' fills are in migration50.css (lg-mig50__num--*), measured
   for contrast as the earlier fills were: white text on each at 4.5:1 or better. */
function StepRail({ steps, idx, onPick, loaded, byEntity, running, missingDeps, labelOf, onFinal, onRecords, awaiting, onOverview }: {
  steps: Step[]; idx: number; onPick: (i: number) => void; loaded: Set<string>;
  byEntity: Map<string, any[]>; running: Set<string>; missingDeps: (s: Step) => string[];
  labelOf: (k: string) => string; onFinal: boolean; onRecords: boolean;
  /** Build 50: steps whose last load is in but not yet accepted or rewound. */
  awaiting: Set<string>; onOverview: boolean;
}) {
  /* ========================================================================
   * BUILD 50 (Changes v13): THE RAIL READS LIKE THE INTEGRATIONS SCREEN.
   * Teal section bars for each group, a numbered circle on every step and a
   * status pill on the right: Accepted, Check and accept, Loading, Needs a
   * step first, or Not loaded. The groups and the order come from the server
   * (migration-groups.ts): by what the data describes, and never before what a
   * step depends on.
   *
   * The rail still scrolls inside itself and keeps the current step in view,
   * for the reasons the earlier notes gave: a long contents list beside a step
   * the operator is filling in.
   * ===================================================================== */
  const current = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    try { current.current?.scrollIntoView({ block: 'nearest' }); } catch { /* older browsers */ }
  }, [idx, onFinal, onRecords, onOverview]);
  const groups: Array<{ key: string; label: string; items: Array<{ s: Step; i: number }> }> = [];
  steps.forEach((s, i) => {
    const key = s.group || phaseLabel(s.order) || 'other';
    const label = s.groupLabel || phaseLabel(s.order) || 'Everything else';
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push({ s, i }); else groups.push({ key, label, items: [{ s, i }] });
  });
  const pill = (s: Step): [string, StatusTone, string] => {
    const live = (byEntity.get(s.key) ?? []).some((b) => running.has(b.id));
    const blocked = missingDeps(s);
    if (live) return ['Loading', 'progress', 'loading now'];
    if (awaiting.has(s.key)) return ['Check and accept', 'warning', 'loaded: accept it, or rewind it'];
    if (loaded.has(s.key)) return ['Loaded', 'good', s.tiesToAccount ? `ties to ${s.tiesToAccount}` : 'in the register'];
    if (blocked.length) return ['Needs a step first', 'waiting', `needs ${blocked.map(labelOf).join(', ')} first`];
    return ['Not loaded', 'neutral', s.tiesToAccount ? `ties to ${s.tiesToAccount}` : 'nothing loaded yet'];
  };
  const button = (key: string, active: boolean, onClick: () => void, num: string, numClass: string, name: string, sub: string, chip: [string, StatusTone] | null) => (
    <button key={key} type="button" onClick={onClick} ref={active ? current : undefined} aria-current={active ? 'step' : undefined}
      className={`lg-mig50__step ${active ? 'lg-mig50__step--on' : ''}`}>
      <span className="lg-mig50__lead"><span aria-hidden="true" className={`lg-mig50__num ${numClass}`}>{num}</span>
        <span className="lg-mig50__name">{name}<span className="lg-mig50__sub">{sub}</span></span></span>
      {chip && <StatusChip label={chip[0]} tone={chip[1]} />}
    </button>
  );
  return (
    <nav aria-label="Migration steps" className="lg-shrink-0 lg-migration-wizard__step-rail-nav lg-mig50__rail">
      <div className="lg-mig50__group">
        <h3 className="lg-mig50__group-head">Before you start</h3>
        {button('overview', onOverview, () => onPick(-1), 'i', '', 'How the migration works', 'every module, moving from Civica Authority, and the workbooks', null)}
      </div>
      {groups.map((g) => (
        <div key={g.key + g.items[0].i} className="lg-mig50__group">
          <h3 className="lg-mig50__group-head">{g.label}</h3>
          {g.items.map(({ s, i }) => {
            const active = i === idx && !onFinal && !onRecords && !onOverview;
            const [label, tone, sub] = pill(s);
            const numClass = tone === 'good' ? 'lg-mig50__num--done' : tone === 'progress' || tone === 'warning' ? 'lg-mig50__num--live' : active ? '' : 'lg-mig50__num--todo';
            return button(s.key, active, () => onPick(i), String(i + 1), numClass, s.label, sub, [label, tone]);
          })}
        </div>
      ))}
      {/* RECORDS, the last of the work, and the only step that uploads nothing:
          a mapping is only meaningful once the disposal authorities are loaded,
          and sentencing only matters once the documents exist. Then the go-live
          checklist. */}
      <div className="lg-mig50__group">
        <h3 className="lg-mig50__group-head">Recordkeeping, and going live</h3>
        {button('records', onRecords, () => onPick(steps.length), String(steps.length + 1), onRecords ? '' : 'lg-mig50__num--todo', 'Records: classification and retention', 'described, and not yet sentenced', null)}
        {button('final', onFinal, () => onPick(steps.length + 1), '\u2713', onFinal ? '' : 'lg-mig50__num--todo', 'Are we ready to go live?', 'the go-live checklist', null)}
      </div>
    </nav>
  );
}

/* ---------------------------------------------------------------------------
 * One dataset: pick a file → map the columns → map the values → preview →
 * commit → review.
 * ------------------------------------------------------------------------- */
function StepBody(props: {
  step: Step; st: StepState; idx: number; total: number; canRun: boolean; busy: boolean;
  /** Set when the ONLY thing stopping this step is the dataset's extra
   *  permission, so the notice can name it rather than blaming migration.run. */
  missingPermission?: string | null;
  missing: string[]; labelOf: (k: string) => string; history: any[]; running: Set<string>;
  patch: (p: Partial<StepState>) => void;
  onFile: (e: any) => void;
  onRun: (mode: 'preview' | 'commit') => void;
  onAttach: (batchId: string, mode: 'preview' | 'commit') => void;
  onBatchChanged: () => void; onVocabulary: (v: string[]) => void;
  onBack: () => void; onNext: () => void; onGoTo: (entity: string) => void;
}) {
  const { step, st, idx, total, canRun, busy, missing, labelOf, history, patch } = props;
  const a = st.analysis;

  const unmappedValues = useMemo(() => {
    if (!a) return 0;
    let n = 0;
    for (const vm of (a.valueMapping ?? []) as any[]) {
      for (const v of vm.values) if (!v.matched && !st.valueMap[vm.field]?.[v.value]) n++;
    }
    return n;
  }, [a, st.valueMap]);

  const mappedCount = Object.values(st.mapping).filter(Boolean).length;
  const keyMapped = a ? Object.values(st.mapping).includes(step.naturalKey.field) : false;

  return (
    <>
      <div className="lg-fs-sm lg-text-muted lg-uppercase lg-migration-wizard__text">Step {idx + 1} of {total}</div>
      <h2 className="lg-fs-2xl lg-fw-700 lg-text-ink lg-migration-wizard__step-body-heading">{step.label}</h2>
      {/* Build 51 (Changes v14): this step's section of the implementation guide. */}
      <GuideForStep group={step.group} />

      {/* --- dependency order, stated where it matters -------------------- */}
      {step.dependsOn?.length > 0 && (
        missing.length ? (
          <div role="status" className="lg-fs-md lg-mb-3 lg-migration-wizard__step-body-card">
            <b>Load {missing.map(labelOf).join(' and ')} first.</b> Every row in this file points at one of them by
            number, so loading it now would reject most of the file with "not in the register" — which reads like a bad
            file rather than a step taken out of order.
            <div className="lg-mt-2 lg-flex lg-gap-2 lg-wrap">
              {missing.map((m) => (
                <button key={m} type="button" className="lg-btn--sm" onClick={() => props.onGoTo(m)}>Go to {labelOf(m)} ›</button>
              ))}
            </div>
          </div>
        ) : (
          <div className="lg-fs-sm lg-mb-3 lg-migration-wizard__step-body-box">
            ✓ {step.dependsOn.map(labelOf).join(' and ')} {step.dependsOn.length === 1 ? 'is' : 'are'} loaded, so this file has something to point at.
          </div>
        )
      )}

      {/* --- what this dataset is, and what makes it re-runnable ---------- */}
      <div className="lg-fs-md lg-mb-3 lg-migration-wizard__step-body-text">
        {step.guidance}
        {step.tiesToAccount && <> Opening balances post to the ledger and reconcile to control account <b>{step.tiesToAccount}</b>.</>}
      </div>
      {/* Build 39 (Changes for Claude version 9): how this file's records link to others. */}
      {(step.links?.length || step.extraColumns) ? (
        <details className="lg-fs-md lg-mb-3 lg-migration-wizard__links">
          <summary className="lg-pointer lg-fw-700 lg-text-brand">How this file links to other records{step.links?.length ? ` (${step.links.length})` : ''}</summary>
          <p className="lg-mt-2 lg-mb-2">A link is a column holding the other record's own number or code, exactly as it is in that record's file, so the two match. Load the file it points to first{step.linksTo?.length ? <> ({step.linksTo.join(', ')})</> : null}.</p>
          {step.links?.length ? <ul className="lg-m-0">{step.links.map((l) => <li key={l.column}><b>{l.column}</b>{l.required ? ' (required)' : ''}{l.how ? `: ${l.how}` : ''}</li>)}</ul> : null}
          {step.extraColumns ? <p className="lg-mt-2 lg-mb-0 lg-text-muted">The template also has a column for each of the record's other {step.extraColumns} fields, after its own. Fill in the ones you have; a blank one changes nothing.</p> : null}
        </details>
      ) : null}
      <div className="lg-fs-md lg-text-muted lg-mb-4 lg-migration-wizard__step-body-card-2">
        <div>
          <b className="lg-text-ink">Safe to run twice.</b> A corrected file loaded again updates the rows that changed
          instead of creating duplicates — so fix the failures and re-upload, rather than starting over.
        </div>
        <div className="lg-mt-1">
          Matched on <b className="lg-text-ink">{step.naturalKey.label}</b> — {step.naturalKey.describe}
        </div>
      </div>

      {/* --- the file --------------------------------------------------- */}
      {!canRun && (
        <div role="status" className="lg-fs-md lg-mb-3 lg-migration-wizard__step-body-card-3">
          {props.missingPermission ? (
            <>
              This step also needs the <b>{props.missingPermission}</b> permission, which your role doesn’t have.
              Every other step here loads a register; this one creates sign-in accounts and the roles attached to them,
              so it asks for the same permission that creating one account by hand has always needed. You can still
              download the template below and see what the file needs.
            </>
          ) : (
            <>
              Loading data needs the <b>migration.run</b> permission, which your role doesn’t have — and that covers reading
              a file as well as writing one, because the analysis reads the council’s extract. You can still download the
              template below, see what this dataset needs and in what order, and open the go-live checklist.
            </>
          )}
        </div>
      )}
      {/* --- where the FILES are, for the one dataset that moves bytes ---- */}
      {step.filesFrom === 'source-folder' && canRun && (
        <SourceFolder value={st.sourceRoot} onChange={(v) => patch({ sourceRoot: v })} />
      )}

      {/* Build 50 (Changes v13): every step exports what is already loaded, in
          its own file layout, and imports with the same wording on every step. */}
      <div className="lg-mig50__io">
        <a href={api.migExportUrl(step.key)} className="lg-text-brand lg-fs-md lg-fw-600"><ExportIcon />Export current {step.label}</a>
        <a href={api.migTemplateUrl(step.key)} className="lg-text-brand lg-fs-md lg-fw-600">Download the {step.label} template</a>
      </div>
      <div className="lg-flex lg-gap-4 lg-items-center lg-wrap lg-mb-1 lg-mig53__import">
        {/* The wrapping <label> IS the accessible name, and it names this step
            rather than saying "your file" on all eighteen of them. An aria-label
            here would override the visible text with something different, which
            is the 2.5.3 Label-in-Name failure rather than a fix for it. */}
        {canRun && (
          <label className="lg-fs-md lg-fw-600 lg-text-ink">
            <span className="lg-block lg-mb-1">
              <ImportIcon />
              {step.filesFrom === 'source-folder'
                ? <>Import your document index, one row per file (Excel, Save As, <b>CSV UTF-8</b>, or the workbook)</>
                : <>Import your {lowerFirst(step.label)} file (Excel, Save As, <b>CSV UTF-8</b>, or the workbook)</>}
            </span>
            <input type="file" accept=".csv,.txt,.xlsx,text/csv" onChange={props.onFile} />
          </label>
        )}
      </div>
      {st.fileName && (
        <div className="lg-fs-md lg-migration-wizard__step-body-box-2">
          Loaded <b>{st.fileName}</b>{a ? ` — ${a.headers.length} columns, ${a.sampleRows.toLocaleString()} rows in the sample` : ''}.
        </div>
      )}
      {/* Said out loud whenever the character set was inferred rather than read
          off a byte-order mark. A migration is loaded once, so an accent that
          came across wrong has to be noticed here or not at all. */}
      {st.encodingNote && (
        <div role="status" className="lg-fs-md lg-migration-wizard__step-body-card-4">
          {st.encodingNote}
        </div>
      )}

      {busy && !a && st.fileName && <div className="lg-text-muted lg-fs-md">Reading the file…</div>}

      {/* --- map columns ------------------------------------------------- */}
      {a && st.phase === 'map' && (
        <ColumnMapping
          step={step} analysis={a} mapping={st.mapping} keyMapped={keyMapped} mappedCount={mappedCount}
          onChange={(m) => patch({ mapping: m })}
          onNext={() => patch({ phase: 'values' })}
        />
      )}

      {/* --- map values -------------------------------------------------- */}
      {a && st.phase === 'values' && (
        <ValueMapping
          step={step} analysis={a} valueMap={st.valueMap} dateFormat={st.dateFormat} unmapped={unmappedValues}
          canRun={canRun}
          blocked={step.filesFrom === 'source-folder' && !st.sourceRoot
            ? 'Choose which document folder this index\u2019s paths are relative to, at the top of this step, before previewing. Every row names a file inside one folder, so the whole file is refused without it \u2014 better to say so here than after the upload.'
            : null}
          onValueMap={(vm) => patch({ valueMap: vm })}
          onDateFormat={(d) => patch({ dateFormat: d })}
          onBack={() => patch({ phase: 'map' })}
          onPreview={() => props.onRun('preview')}
        />
      )}

      {/* --- run: uploading, then the batch ------------------------------ */}
      {st.phase === 'run' && st.uploading && (
        <div role="status" className="lg-mt-2 lg-migration-wizard__step-body-card-5">
          <div className="lg-fw-700 lg-fs-base lg-mb-2">Uploading {st.fileName}</div>
          <Meter value={st.uploading.sent} max={st.uploading.total} />
          <div className="lg-fs-md lg-text-muted lg-mt-2">
            Slice {st.uploading.sent} of {st.uploading.total}. The file is sent in pieces so there is no size limit and a
            dropped connection costs one piece, not the upload.
          </div>
        </div>
      )}
      {st.phase === 'run' && st.batchId && !st.uploading && (
        <BatchPanel
          key={st.batchId}
          batchId={st.batchId} step={step} canRun={canRun}
          onVocabulary={props.onVocabulary}
          onChanged={props.onBatchChanged}
          onCommit={() => props.onRun('commit')}
          onStartOver={() => patch({ phase: 'map', batchId: null })}
        />
      )}

      {/* --- history / reattach ------------------------------------------ */}
      <BatchHistory history={history} current={st.batchId} running={props.running} onOpen={props.onAttach} />

      <div className="lg-flex lg-justify-between lg-mt-5 lg-pt-3 lg-migration-wizard__step-body-box-3">
        <button type="button" className="lg-btn--ghost" disabled={idx === 0} onClick={props.onBack}>‹ Back</button>
        <button type="button" className="lg-btn" onClick={props.onNext}>Next step ›</button>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------------------
 * WHERE THE DOCUMENTS ARE.
 *
 * The only step whose file is not the data. A council's scanned material is tens
 * or hundreds of gigabytes — no browser is going to carry it — so the manifest
 * comes through this screen and the FILES are read from a folder on the server.
 *
 * There is no text box here, and that is the point rather than an omission. The
 * folders are declared by whoever installs LGERP, in the environment file beside
 * the database password; this screen can only offer what is on that list. If it
 * accepted a typed path, holding `migration.run` would mean being able to read
 * any file the API can reach, and `migration.run` is a cutover permission, not
 * root on the machine. When the list is empty the honest answer is the one
 * shown: here is what your administrator has to do.
 * ------------------------------------------------------------------------- */
function SourceFolder({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [data, setData] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.migDocumentSources().then((d) => {
      setData(d);
      // One usable folder is not a choice worth making somebody make.
      const usable = (d.sources || []).filter((s: any) => s.ok);
      if (!value && usable.length === 1) onChange(usable[0].id);
    }).catch((e) => setErr(errText(e)));
  }, []);

  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!data) return <div className="lg-fs-md lg-text-muted lg-mb-3">Looking for the document folders on this server…</div>;

  if (!data.configured) {
    return (
      <div role="status" className="lg-fs-md lg-mb-3 lg-migration-wizard__source-folder-card">
        <b>No document folder has been set up on this server yet.</b>
        <div className="lg-mt-2">
          Documents are not uploaded through this screen — a council's scanned records are far too large for a browser. Put the
          export somewhere this server can read it (the records share, mounted read-only, is the usual answer), then ask whoever
          installed iConciergeCRM to add that folder to <b>MIGRATION_DOCUMENT_ROOTS</b> in the environment file and restart the API.
        </div>
        <div className="lg-mt-2">
          It is deliberately not something this screen can set. Running an import must never mean being able to read any file on
          the server, so the folders are chosen once, by the administrator, and everything here picks from that list.
        </div>
      </div>
    );
  }

  const sources: any[] = data.sources || [];
  return (
    <fieldset className="lg-mb-4 lg-migration-wizard__source-folder-fieldset">
      <legend className="lg-group-head lg-migration-wizard__source-folder-legend">Where the files are</legend>
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-migration-wizard__source-folder-text">{data.note}</div>
      {sources.map((s) => (
        <label key={s.id} className={`lg-flex lg-gap-2 lg-items-start lg-fs-md lg-text-ink lg-migration-wizard__source-folder-label ${(s.ok) ? 'lg-migration-wizard__label-i14--v1a' : 'lg-migration-wizard__label-i14--v1b'}`}>
          <input type="radio" name="lg-doc-source" value={s.id} checked={value === s.id} disabled={!s.ok}
            onChange={() => onChange(s.id)} className="lg-mt-1" />
          <span>
            <span className="lg-fs-md lg-migration-wizard__source-folder-text-2">{s.path}</span>
            <span className={`lg-block lg-fs-sm ${(s.ok) ? 'lg-migration-wizard__span-i15--v1a' : 'lg-migration-wizard__span-i15--v1b'}`}>{s.detail}</span>
          </span>
        </label>
      ))}
      <div className="lg-fs-sm lg-text-muted lg-mt-2 lg-migration-wizard__source-folder-text">
        Each row of your index gives the path <b>inside</b> this folder — <code>certificates/2019/P100001-s107.pdf</code>. A path
        that points outside it, a link that leads outside it, or a file bigger than {Math.round(Number(data.maxBytes) / 1024 / 1024)} MB
        is reported on that row and the rest of the load carries on.
      </div>
    </fieldset>
  );
}

/* ---------------------------------------------------------------------------
 * Column mapping. Their heading, our field, and the first value out of their
 * own file so the choice is made by looking at data rather than at a name.
 * ------------------------------------------------------------------------- */
function ColumnMapping({ step, analysis, mapping, keyMapped, mappedCount, onChange, onNext }: {
  step: Step; analysis: any; mapping: Record<string, string>; keyMapped: boolean; mappedCount: number;
  onChange: (m: Record<string, string>) => void; onNext: () => void;
}) {
  const required = step.fields.filter((f) => f.required);
  const missingRequired = required.filter((f) => !Object.values(mapping).includes(f.code));
  return (
    <>
      <h3 className="lg-group-head lg-mt-4" >Match your columns</h3>

      {!keyMapped && (
        <div role="status" className="lg-fs-md lg-mb-3 lg-migration-wizard__step-body-card">
          <b>Nothing is mapped to {step.naturalKey.label}.</b> That is the column that makes this file re-runnable —
          without it, loading a corrected copy would create a second set of records rather than updating the first.
        </div>
      )}
      {missingRequired.length > 0 && (
        <div role="status" className="lg-fs-md lg-mb-2 lg-migration-wizard__column-mapping-box">
          Still unmapped and required: <b>{missingRequired.map((f) => f.label).join(', ')}</b>.
        </div>
      )}

      <RegisterScroll minWidth={640}>
        <RegisterHead filters={false} cols={[
          { key: 'their', label: 'Your column' },
          { key: 'ours', label: 'Loads into', width: 280 },
          { key: 'first', label: 'First value in your file' },
        ]} />
        <tbody>
          {(analysis.columns as any[]).map((c) => (
            <tr key={c.index}>
              <td className="lg-td"><b>{c.header || <span className="lg-empty">(blank heading)</span>}</b></td>
              <td className="lg-td">
                <select className="lg-input lg-mb-0" aria-label={`Load the column "${c.header || `column ${c.index + 1}`}" into`} value={mapping[c.header] ?? ''} onChange={(e) => { const next = { ...mapping }; if (e.target.value) next[c.header] = e.target.value; else delete next[c.header]; onChange(next);
                  }}>
                  <option value="">— Don’t load this column —</option>
                  {step.fields.map((f) => (
                    <option key={f.code} value={f.code}>{f.label}{f.required ? ' *' : ''}{f.code === step.naturalKey.field ? ' (the key)' : ''}</option>
                  ))}
                </select>
              </td>
              <td className="lg-td lg-text-muted" >{c.firstValue || <span className="lg-empty">empty</span>}</td>
            </tr>
          ))}
        </tbody>
      </RegisterScroll>

      <div className="lg-fs-md lg-text-muted lg-migration-wizard__column-mapping-box-2">
        {mappedCount} of {analysis.columns.length} columns mapped. Fields marked * are required. Anything left unmapped
        is ignored — it is not an error to bring more columns than we can use.
      </div>

      {analysis.raggedRows?.length > 0 && (
        <div role="status" className="lg-fs-md lg-mb-3 lg-migration-wizard__column-mapping-card">
          {analysis.raggedRows.length} row(s) in the sample have a different number of cells from the header
          (rows {analysis.raggedRows.slice(0, 8).map((r: any) => r.row).join(', ')}
          {analysis.raggedRows.length > 8 ? '…' : ''}). They will still load — short cells read as empty — but a row that
          is short by one is usually an unescaped comma inside a value.
        </div>
      )}
      {analysis.numberProblems?.length > 0 && (
        <div role="status" className="lg-fs-md lg-mb-3 lg-migration-wizard__column-mapping-card">
          {analysis.numberProblems.map((np: any) => (
            <div key={np.field}><b>{np.header}</b> has values that are not numbers: {np.examples.map((x: any) => `"${x.v}" (row ${x.row})`).join(', ')}.</div>
          ))}
        </div>
      )}

      <button type="button" className="lg-btn" onClick={onNext}>Next: match the values ›</button>
    </>
  );
}

/* ---------------------------------------------------------------------------
 * Value mapping — the step that stops a council reshaping CSVs in Excel.
 *
 * Their extract says RES; the register says RESIDENTIAL. Before this screen the
 * only way through was a find-and-replace on an 80,000-row file, done by hand,
 * once per lookup column, with no record of what was changed. `analyse` reports
 * the distinct values found in each lookup column and how often; this puts each
 * one beside a dropdown of ours and counts what is still unmapped.
 *
 * The date format sits here too, because it is the same kind of decision — one
 * choice for the whole file, made by looking at a real value from it. A NSW
 * extract is DD/MM/YYYY; reading 01/07/2020 as the 7th of January is a mistake
 * nobody notices until a rate notice goes out with the wrong date on it.
 * ------------------------------------------------------------------------- */
function ValueMapping({ step, analysis, valueMap, dateFormat, unmapped, canRun, blocked, onValueMap, onDateFormat, onBack, onPreview }: {
  step: Step; analysis: any; valueMap: Record<string, Record<string, string>>;
  dateFormat: 'DMY' | 'MDY' | 'ISO'; unmapped: number; canRun: boolean;
  /** A sentence saying why this file cannot be run yet — a choice the operator
   *  has not made, rather than anything wrong with the file. Shown INSTEAD of
   *  the preview button, because the alternative is uploading the whole thing
   *  and being told afterwards. */
  blocked?: string | null;
  onValueMap: (vm: Record<string, Record<string, string>>) => void;
  onDateFormat: (d: 'DMY' | 'MDY' | 'ISO') => void;
  onBack: () => void; onPreview: () => void;
}) {
  const groups: any[] = analysis.valueMapping ?? [];
  const dates: any[] = analysis.dateFields ?? [];

  const set = (field: string, theirs: string, ours: string) => {
    const next = { ...valueMap, [field]: { ...(valueMap[field] ?? {}) } };
    if (ours) next[field][theirs] = ours; else delete next[field][theirs];
    if (!Object.keys(next[field]).length) delete next[field];
    onValueMap(next);
  };

  return (
    <>
      <h3 className="lg-group-head lg-mt-4" >Match your values</h3>

      {!groups.length && !dates.length && (
        <div className="lg-fs-md lg-text-muted lg-mb-3">
          Nothing in this file needs value matching — none of the columns you mapped is a reference field or a date.
        </div>
      )}

      {unmapped > 0 && (
        <div role="status" className="lg-fs-md lg-mb-3 lg-migration-wizard__step-body-card">
          <b>{unmapped} value{unmapped === 1 ? '' : 's'} unmapped.</b> Rows carrying them will be reported row by row
          rather than loaded. Match them here instead of editing the file — the mapping is recorded with the load, an
          Excel find-and-replace is not.
        </div>
      )}

      {groups.map((g) => {
        const mapped = g.values.filter((v: any) => v.matched || valueMap[g.field]?.[v.value]).length;
        return (
          <section key={g.field} aria-label={`${g.label} values`} className="lg-mb-5">
            <div className="lg-fs-md lg-fw-700 lg-text-ink lg-mb-1">
              {g.label} <span className="lg-fw-400 lg-text-muted">· from your column “{g.header}”</span>
            </div>
            <div className={`lg-fs-sm lg-mb-2 ${(mapped === g.values.length) ? 'lg-migration-wizard__div-i16--v1a' : 'lg-migration-wizard__div-i16--v1b'}`}>
              {mapped} of {g.values.length} value{g.values.length === 1 ? '' : 's'} matched
            </div>
            <RegisterScroll minWidth={560}>
              <RegisterHead filters={false} cols={[
                { key: 'v', label: 'Value in your file' },
                { key: 'n', label: 'Rows', align: 'right', width: 80 },
                { key: 'ours', label: 'Loads as', width: 300 },
              ]} />
              <tbody>
                {g.values.map((v: any) => {
                  const chosen = valueMap[g.field]?.[v.value] ?? '';
                  const ok = v.matched || !!chosen;
                  return (
                    <tr key={v.value}>
                      <td className="lg-td">
                        <span aria-hidden="true" className={`lg-mr-2 lg-fw-700 ${(ok) ? 'lg-migration-wizard__span-i17--v1a' : 'lg-migration-wizard__span-i17--v1b'}`}>{ok ? '✓' : '✕'}</span>
                        <b>{v.value}</b>
                      </td>
                      <td className="lg-td lg-text-right lg-text-muted" >{Number(v.count).toLocaleString()}</td>
                      <td className="lg-td">
                        <select className="lg-input lg-mb-0" aria-label={`Load the ${g.label} value "${v.value}" as`} value={chosen} onChange={(e) => set(g.field, v.value, e.target.value)}>
                          <option value="">{v.matched ? '— it already matches —' : '— leave as it is —'}</option>
                          {(g.ours as any[]).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </RegisterScroll>
          </section>
        );
      })}

      {dates.length > 0 && (
        <section aria-label="Date format" className="lg-mb-5">
          <div className="lg-fs-md lg-fw-700 lg-text-ink lg-mb-1">How are the dates in this file written?</div>
          {analysis.datesAmbiguous && (
            <div className="lg-fs-md lg-mb-2 lg-migration-wizard__column-mapping-box">
              This file contains dates that are valid read either way, so the choice matters. A NSW council extract is
              almost always DD/MM/YYYY.
            </div>
          )}
          <div role="group" aria-label="Date format in this file" className="lg-seg lg-mb-2" >
            {([['DMY', 'DD/MM/YYYY'], ['ISO', 'YYYY-MM-DD'], ['MDY', 'MM/DD/YYYY']] as const).map(([k, label]) => (
              <button key={k} type="button" className={`lg-seg-btn${dateFormat === k ? ' lg-seg-btn--on' : ''}`} aria-pressed={dateFormat === k}
                onClick={() => onDateFormat(k)}>{label}</button>
            ))}
          </div>
          <div className="lg-fs-md lg-text-muted">
            {dates.map((d) => (
              <div key={d.field}>
                <b>{d.header}</b>: “{d.example}” loads as{' '}
                <b className="lg-text-ink">{(dateFormat === 'ISO' ? d.asISO : dateFormat === 'MDY' ? d.asMDY : d.asDMY) || 'nothing — it is not a date'}</b>
              </div>
            ))}
          </div>
        </section>
      )}

      {blocked && (
        <div role="status" className="lg-fs-md lg-migration-wizard__value-mapping-card">
          {blocked}
        </div>
      )}
      <div className="lg-flex lg-gap-3 lg-mt-4 lg-wrap">
        <button type="button" className="lg-btn--ghost" onClick={onBack}>‹ Back to the columns</button>
        {/* LEFT DEAD DELIBERATELY: `blocked` is a SENTENCE, and it is drawn a few
            lines above this saying exactly what is in the way. It is not a field,
            so naming it and moving the cursor would have nowhere to go. */}
        {canRun && (
          <button type="button" className="lg-btn" onClick={onPreview} title="The note above says what is still missing, choose the document folder first." disabled={!!blocked}>
            Preview this file (writes nothing) ›
          </button>
        )}
      </div>
    </>
  );
}

/* ---------------------------------------------------------------------------
 * The batch panel — progress while it runs, the verdict when it stops.
 *
 * It polls; it never holds a request open. Everything it shows about whether the
 * load is still going comes from `batchFinished()`, which reads the server's own
 * terminal vocabulary — see the note at the top of this file.
 * ------------------------------------------------------------------------- */
function BatchPanel({ batchId, step, canRun, onVocabulary, onChanged, onCommit, onStartOver }: {
  batchId: string; step: Step; canRun: boolean;
  onVocabulary: (v: string[]) => void;
  onChanged: () => void; onCommit: () => void; onStartOver: () => void;
}) {
  const [p, setP] = useState<any>(null);
  const [failed, setFailed] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creds, setCreds] = useState<any>(null);
  const { ask, node: confirmNode } = useConfirm();
  const notified = useRef(false);

  useEffect(() => {
    let live = true;
    let timer: any;
    const tick = async () => {
      try {
        const r = await api.migBatch(batchId);
        if (!live) return;
        setP(r); setErr(null);
        if (Array.isArray(r.terminalStatuses)) onVocabulary(r.terminalStatuses);
        if (!batchFinished(r)) { timer = setTimeout(tick, 1200); return; }
        if (!notified.current) { notified.current = true; onChanged(); }
        if (Number(r.failed ?? 0) > 0) {
          try { setFailed(await api.migBatchRows(batchId, 'error', 500)); } catch { /* the counts are still true */ }
        }
      } catch (e: any) {
        if (!live) return;
        setErr(errText(e));
        timer = setTimeout(tick, 4000);          // a flaky WAN is not a failed load
      }
    };
    tick();
    return () => { live = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId]);

  const finished = batchFinished(p);
  const preview = p?.mode === 'preview';
  // A whole-file refusal — an unbalanced trial balance, a reporting-line cycle, a
  // file with no header — carries a message and stops before rows are written.
  // It is a different thing from a load in which some rows failed, and it must
  // not be shown as one.
  const refused = finished && !!p?.error;
  const summary = p?.summary ?? {};
  const checks: any[] = summary.checks ?? [];

  async function act(fn: () => Promise<any>, after?: () => void) {
    setBusy(true); setErr(null);
    try { await fn(); after?.(); onChanged(); const r = await api.migBatch(batchId); setP(r); }
    catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  }

  function downloadFailures() {
    if (!failed?.length) return;
    const headers: string[] = summary.headers?.length
      ? summary.headers
      : [...new Set(failed.flatMap((r) => Object.keys(r.raw ?? {})))];
    const rows = [['_row', '_error', ...headers],
      ...failed.map((r) => [r.row, r.error ?? '', ...headers.map((h) => r.raw?.[h] ?? '')])];
    downloadText(`${step.key}-failed-rows.csv`, toCsv(rows));
  }

  return (
    <div className="lg-mt-2 lg-migration-wizard__batch-panel-card">
      {confirmNode}
      <div className="lg-flex lg-justify-between lg-items-center lg-gap-3 lg-wrap lg-migration-wizard__batch-panel-panel">
        <span className="lg-fw-700 lg-fs-md lg-text-ink">
          {preview ? 'Preview — nothing is written' : finished ? 'This load' : 'Loading for real'}
          {p?.fileName ? <span className="lg-fw-400 lg-text-muted"> · {p.fileName}</span> : null}
        </span>
        <span className="lg-fs-sm lg-text-muted">batch {String(batchId).slice(0, 8)}</span>
      </div>

      <div className="lg-migration-wizard__batch-panel-box">
        {err && <div className="lg-err" role="alert">{err}</div>}
        {!p && <div className="lg-text-muted lg-fs-md">Starting…</div>}

        {p && !finished && (
          <div role="status" aria-live="polite">
            <div className="lg-fs-base lg-fw-600 lg-mb-2">
              {STAGE_WORDS[p.stage] ?? p.stage ?? p.status}
              {Number(p.rowsSeen) > 0 && <> — {Number(p.rowsApplied ?? 0).toLocaleString()} of {Number(p.rowsSeen).toLocaleString()} rows</>}
            </div>
            <Meter value={Number(p.rowsApplied ?? 0) + Number(p.failed ?? 0)} max={Number(p.rowsSeen ?? 0)} />
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              This runs on the server. You can close this tab, or go and load something else — come back and the wizard
              will pick this load up where it is.
            </div>
          </div>
        )}

        {refused && (
          <div role="alert" className="lg-migration-wizard__batch-panel-card-2">
            <div className="lg-fw-700 lg-fs-base lg-mb-1 lg-migration-wizard__batch-panel-box-2">This file was refused as a whole</div>
            <div className="lg-fs-md lg-migration-wizard__batch-panel-text">{p.error}</div>
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              {Number(p.rowsApplied ?? 0) === 0
                ? 'Nothing was written. Some checks are about the file rather than about any one row in it — a trial balance whose debits do not equal its credits, a circle of positions approving each other — and half of one of those is worse than none of it. Correct the file and upload it again.'
                : `${Number(p.rowsApplied).toLocaleString()} row(s) were written before this stopped. The rows already applied are not re-applied when you try again.`}
            </div>
            {canRun && (
              <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap">
                <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.migResumeBatch(batchId))}>
                  {busy ? 'Working…' : Number(p.rowsApplied ?? 0) > 0 ? 'Carry on from where it stopped' : 'Run this file again'}
                </button>
                <button type="button" className="lg-btn--ghost" onClick={onStartOver}>Choose a different file</button>
              </div>
            )}
          </div>
        )}

        {finished && !refused && (
          <>
            <div role="status" className={`lg-flex lg-gap-3 lg-items-start lg-mb-3 lg-migration-wizard__batch-panel-box-3 lg-migration-wizard__div-i18 ${(p.failed) ? 'lg-migration-wizard__div-i18--v1a' : 'lg-migration-wizard__div-i18--v1b'}`} style={cssVars({ '--lg-migration-wizard-i18-border': cssPx(`1px solid ${p.failed ? 'var(--lg-amber-200)' : 'var(--lg-green-200-3)'}`) })}>
              <span aria-hidden="true" className={`lg-fs-xl ${(p.failed) ? 'lg-migration-wizard__span-i19--v1a' : 'lg-migration-wizard__span-i19--v1b'}`}>{p.failed ? '!' : '✓'}</span>
              <div>
                <div className={`lg-fw-700 lg-fs-base ${(p.failed) ? 'lg-migration-wizard__div-i20--v1a' : 'lg-migration-wizard__div-i20--v1b'}`}>
                  {preview
                    ? (p.failed ? `${Number(p.failed).toLocaleString()} row(s) would fail` : 'Every row would load')
                    : (p.failed ? 'Loaded, with some rows rejected' : 'Loaded')}
                </div>
                <div className="lg-fs-md lg-mt-1 lg-migration-wizard__batch-panel-box-4">
                  <b>{Number(p.rowsSeen ?? 0).toLocaleString()}</b> rows read ·{' '}
                  <b>{Number(p.inserted ?? 0).toLocaleString()}</b> {preview ? 'would be added' : 'added'} ·{' '}
                  <b>{Number(p.updated ?? 0).toLocaleString()}</b> {preview ? 'would be updated' : 'updated'}
                  {Number(p.skipped ?? 0) > 0 && <> · {Number(p.skipped).toLocaleString()} skipped</>}
                  {Number(p.failed ?? 0) > 0 && <> · <b className="lg-migration-wizard__batch-panel-box-2">{Number(p.failed).toLocaleString()} failed</b></>}
                </div>
                {!preview && Number(p.failed ?? 0) > 0 && (
                  <div className="lg-fs-md lg-text-muted lg-mt-1">
                    The rows that passed are in. Fix the ones below and upload the corrected file again — matched rows
                    are updated on their {step.naturalKey.label}, not duplicated.
                  </div>
                )}
              </div>
            </div>

            {summary.reconciliation && <Reconciliation r={summary.reconciliation} />}
            {summary.postedJournal && (
              <div className="lg-fs-md lg-text-muted lg-mb-3">
                Opening journal <b>{summary.postedJournal}</b> was posted to the general ledger. A posted journal is
                reversed, never deleted — so this load cannot be undone from here.
              </div>
            )}
            {summary.sequences?.length > 0 && (
              <div className="lg-fs-md lg-text-muted lg-mb-3">
                {summary.sequences.map((s: any) => (
                  <div key={s.sequence}>
                    <b>{s.sequence}</b> advanced past your highest value ({s.suppliedMax}); the next one this system
                    issues is {s.nextValue}.
                  </div>
                ))}
              </div>
            )}
            {checks.length > 0 && <Checks checks={checks} />}

            {failed?.length ? <FailedRows rows={failed} onDownload={downloadFailures} /> : null}

            {/* Build 50 (Changes v13): the results are above; now keep them or rewind. */}
            {!preview && !p.revertedAt && canRun && (p.acceptedAt ? (
              <div role="status" className="lg-fs-md lg-mb-2">Accepted{p.acceptedBy ? ` by ${p.acceptedBy}` : ''} on {fmtDateTime(p.acceptedAt)}. This import is part of the register.</div>
            ) : p.revertable ? (
              <div className="lg-mig50__decide" role="group" aria-label="Accept or rewind this import">
                <div className="lg-fw-700 lg-fs-base lg-mb-1">Check the results, then accept the import or rewind it</div>
                <div className="lg-fs-md lg-mb-2">Accepting keeps it: the records are part of the register and the step is done. Rewinding takes every record it added away again and puts back what it changed, so nothing from this file is kept.</div>
                <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.migAcceptBatch(batchId))}>{busy ? 'Working…' : 'Accept this import'}</button>
              </div>
            ) : null)}

            <div className="lg-flex lg-gap-3 lg-mt-3 lg-wrap">
              {preview && canRun && (
                <button type="button" className="lg-btn" onClick={onCommit}>
                  Load it for real — {Number(p.inserted ?? 0).toLocaleString()} to add,{' '}
                  {Number(p.updated ?? 0).toLocaleString()} to update ›
                </button>
              )}
              {!preview && p.revertable && canRun && (
                <button type="button" className="lg-btn--ghost" disabled={busy}
                  onClick={async () => {
                    if (await ask({
                      title: 'Rewind this import?',
                      consequence: `The ${Number(p.inserted ?? 0).toLocaleString()} record(s) this load created are deleted, and the ${Number(p.updated ?? 0).toLocaleString()} record(s) it changed are put back to the values they held before it ran. Any work done on those records since the load goes with them, and the undo itself cannot be reversed.`,
                      confirmLabel: 'Rewind it',
                      danger: true,
                    }) === null) return;
                    act(() => api.migRevertBatch(batchId));
                  }}>
                  {busy ? 'Rewinding…' : 'Rewind, do not keep it'}
                </button>
              )}
              <button type="button" className="lg-btn--ghost" onClick={onStartOver}>Load another file into this step</button>
            </div>

            {/* A load past the ledger retention cannot be undone, and that is
                worth saying rather than leaving the button quietly missing: the
                prior values an undo would put back were a second copy of the
                register, and they were destroyed on purpose. */}
            {!preview && p.ledgerRedactedAt && canRun && (
              <Lead tone="plain" className="lg-migration-wizard__lead-i21">
                This load can no longer be undone. The prior values an undo would put back were destroyed on{' '}
                {fmtDate(p.ledgerRedactedAt)} under the migration ledger retention — the ledger still
                records what each row did and which record it produced, but it is not kept as a permanent second copy
                of the register. Correct the records directly, or restore from a backup taken before the load.
              </Lead>
            )}

            {p.credentialsAvailable && canRun && !creds && (
              <div className="lg-mt-4 lg-migration-wizard__batch-panel-card-3">
                <div className="lg-fw-700 lg-fs-base lg-migration-wizard__column-mapping-box">One-time passwords are waiting to be collected</div>
                <Lead tone="plain" className="lg-migration-wizard__lead-i22">
                  This load created sign-ins. Their one-time passwords can be shown <b>once</b> — reading them deletes
                  them, and they expire on their own within the hour whether or not anybody collects them. They are
                  deliberately not on the migration record, in the batch summary or in the audit log, so this is the only
                  time they exist. Have somewhere to print or save them before you press this.
                </Lead>
                <button type="button" className="lg-btn lg-mt-3" disabled={busy} onClick={async () => { setBusy(true); try { setCreds(await api.migCredentials(batchId)); } catch (e: any) { setErr(errText(e)); } finally { setBusy(false); } }}>
                  Show them once
                </button>
              </div>
            )}
            {creds && <Credentials data={creds} />}
          </>
        )}
      </div>
    </div>
  );
}

/** The per-row ledger for the rows that did not load: the row number, what was
 *  wrong with it in a sentence, and the row exactly as it appeared in the file. */
function FailedRows({ rows, onDownload }: { rows: any[]; onDownload: () => void }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <section aria-label="Rows that did not load" className="lg-mt-3">
      <div className="lg-flex lg-justify-between lg-items-center lg-gap-3 lg-mb-2 lg-wrap">
        <h4 className="lg-group-head lg-m-0" >Rows that did not load ({rows.length.toLocaleString()})</h4>
        <button type="button" className="lg-btn--sm" onClick={onDownload}>Download these rows as CSV</button>
      </div>
      <Lead tone="plain" className="lg-migration-wizard__lead-i23">
        The download is these rows exactly as they were in your file, with the problem in a <code>_error</code> column.
        Fix them there, delete nothing else, and upload the file again — the rows that already loaded are matched and
        updated rather than duplicated, and the extra column is ignored.
      </Lead>
      <RegisterScroll minWidth={620} className="lg-migration-wizard__registerscroll-i24">
        <RegisterHead filters={false} cols={[
          { key: 'row', label: 'Row', align: 'right', width: 70 },
          { key: 'key', label: 'Key', width: 160 },
          { key: 'err', label: 'What was wrong' },
        ]} />
        <tbody>
          {rows.map((r) => (
            <tr key={r.row}>
              <td className="lg-td lg-text-right lg-text-muted" >{r.row}</td>
              <td className="lg-td">{r.key || <span className="lg-empty">—</span>}</td>
              <td className="lg-td">
                <div className="lg-migration-wizard__batch-panel-box-2">{r.error}</div>
                <button type="button" onClick={() => setOpen(open === r.row ? null : r.row)}
                  aria-expanded={open === r.row}
                  className="lg-text-brand lg-pointer lg-fs-sm lg-migration-wizard__failed-rows-button">
                  {open === r.row ? 'Hide the row as it was in your file' : 'Show the row as it was in your file'}
                </button>
                {open === r.row && (
                  <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-migration-wizard__failed-rows-text">
                    {Object.entries(r.raw ?? {}).map(([k, v]) => (
                      <div key={k}><b className="lg-text-ink">{k}</b>: {String(v) || <span className="lg-empty">empty</span>}</div>
                    ))}
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </RegisterScroll>
    </section>
  );
}

/** Cross-row findings a loader reported: ownership shares that do not sum to 1,
 *  arrears that do not reconcile, a position whose org unit was not in the file.
 *  Said, never fatal — a council genuinely carries odd historical splits. */
function Checks({ checks }: { checks: any[] }) {
  return (
    <section aria-label="Checks across the whole file" className="lg-mb-3">
      <h4 className="lg-group-head lg-migration-wizard__checks-heading">Checks across the whole file</h4>
      <div className="lg-flex lg-col lg-gap-1">
        {checks.map((c) => {
          const bad = c.state === 'fail', warn = c.state === 'warn';
          return (
            <div key={c.key} className="lg-flex lg-gap-2 lg-fs-md lg-migration-wizard__checks-box lg-migration-wizard__div-i25" style={cssVars({ '--lg-migration-wizard-i25-background': cssPx(bad ? 'var(--lg-grey-50-13)' : warn ? 'var(--lg-grey-50-2)' : 'var(--lg-brand-wash)'), '--lg-migration-wizard-i25-border': cssPx(`1px solid ${bad ? 'var(--lg-red-150)' : warn ? 'var(--lg-amber-200)' : 'var(--lg-brand-edge)'}`) })}>
              <span aria-hidden="true" className="lg-fw-700 lg-migration-wizard__span-i26" style={cssVars({ '--lg-migration-wizard-i26-color': cssPx(bad ? 'var(--lg-red-650-4)' : warn ? 'var(--lg-amber-750-2)' : 'var(--lg-green-750)') })}>{bad ? '✕' : warn ? '!' : '✓'}</span>
              <div>
                <b className="lg-text-ink">{c.label}</b>
                {typeof c.count === 'number' && c.count > 0 && <span className="lg-text-muted"> · {c.count.toLocaleString()}</span>}
                <div className="lg-mt-1 lg-migration-wizard__batch-panel-box-4">{c.detail}</div>
                {c.examples?.length > 0 && <div className="lg-text-muted lg-mt-1">For example: {c.examples.join(', ')}</div>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Reconciliation({ r }: { r: any }) {
  const matched = 'matched' in r ? r.matched : null;
  return (
    <div className={`lg-fs-md lg-mb-3 lg-migration-wizard__reconciliation-box lg-migration-wizard__div-i27 ${(matched === false) ? 'lg-migration-wizard__div-i27--v1a' : 'lg-migration-wizard__div-i27--v1b'}`} style={cssVars({ '--lg-migration-wizard-i27-border': cssPx(`1px solid ${matched === false ? 'var(--lg-red-150)' : 'var(--lg-brand-edge)'}`) })}>
      {matched !== null && <b>{matched ? '✓ Reconciled to the ledger' : 'Out of balance'}{r.tiesToAccount ? ` (control ${r.tiesToAccount})` : ''}</b>}
      {'willPost' in r && <div>Will post <b>{fmtMoney(r.willPost)}</b>{r.tiesToAccount ? <> to control account <b>{r.tiesToAccount}</b></> : null}.</div>}
      {'openingLoaded' in r && <div>Opening balances loaded: {fmtMoney(r.openingLoaded)}{'glMovement' in r ? <> · posted to the ledger: {fmtMoney(r.glMovement)}</> : null}</div>}
      {'glCarrying' in r && <div>Ledger carrying {fmtMoney(r.glCarrying)} · register carrying {fmtMoney(r.registerCarrying)}</div>}
      {'cost' in r && <div>Cost {fmtMoney(r.cost)} − accumulated depreciation {fmtMoney(r.accumulatedDepreciation)} = carrying {fmtMoney(r.carrying)}.</div>}
      {r.note && <div className="lg-text-muted lg-mt-1">{r.note}</div>}
    </div>
  );
}

/** Shown once, and then gone from the system entirely. */
function Credentials({ data }: { data: any }) {
  const items: any[] = data.items ?? [];
  return (
    <section aria-label="One-time passwords" className="lg-mt-4 lg-migration-wizard__credentials-section">
      <div className="lg-migration-wizard__credentials-panel">
        <div className="lg-fw-700 lg-fs-base lg-migration-wizard__column-mapping-box">
          {items.length ? `${items.length} sign-in${items.length === 1 ? '' : 's'} — this is the only time these are shown` : 'Nothing to collect'}
        </div>
        <div className="lg-fs-md lg-mt-1 lg-migration-wizard__batch-panel-text">{data.note}</div>
        {items.length > 0 && (
          <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap">
            <button type="button" className="lg-btn--ghost" onClick={() => window.print()}>Print this list</button>
            <button type="button" className="lg-btn--ghost"
              onClick={() => downloadText('staff-sign-ins.csv', toCsv([
                ['Username', 'Name', 'Email', 'Role', 'One-time password'],
                ...items.map((i) => [i.username, i.displayName ?? '', i.email ?? '', i.role ?? '', i.temporaryPassword ?? '']),
              ]))}>
              Save as CSV
            </button>
          </div>
        )}
      </div>
      {items.length > 0 && (
        <RegisterScroll minWidth={620} className="lg-migration-wizard__registerscroll-i28">
          <RegisterHead filters={false} cols={[
            { key: 'u', label: 'Username' },
            { key: 'n', label: 'Name' },
            { key: 'e', label: 'Email' },
            { key: 'r', label: 'Role' },
            { key: 'p', label: 'One-time password' },
          ]} />
          <tbody>
            {items.map((i) => (
              <tr key={i.username}>
                <td className="lg-td"><b>{i.username}</b></td>
                <td className="lg-td">{i.displayName}</td>
                <td className="lg-td">{i.email}</td>
                <td className="lg-td">{i.role}</td>
                <td className="lg-td lg-migration-wizard__credentials-cell">{i.temporaryPassword}</td>
              </tr>
            ))}
          </tbody>
        </RegisterScroll>
      )}
    </section>
  );
}

/**
 * This dataset's recent loads, so an operator who closed the tab yesterday can
 * reopen the one they left — its progress, its failed rows, its undo — instead of
 * starting again.
 *
 * THIS DOC COMMENT USED TO SAY "EVERY LOAD EVER RUN AGAINST THIS DATASET", AND SO
 * DID THE HEADING, AND NEITHER WAS TRUE. The rows come from GET /batches, which
 * was capped at the newest hundred ACROSS ALL NINETEEN DATASETS and then split up
 * by entity in the browser, so on a real cutover this table was that dataset's
 * share of the last hundred uploads (sometimes two rows, sometimes none), under a
 * heading that claimed to be the complete history. Anyone hunting the load they
 * ran on the Saturday concluded it had never happened.
 *
 * The cap is now per dataset rather than shared (see the census above
 * `listBatches` in apps/api/src/migration/migration-batch.service.ts, which also
 * explains why there is no count endpoint for this one), so a dataset can no
 * longer be starved by another dataset's retries. It is still a ceiling, so the
 * line below says so rather than letting the heading imply otherwise.
 *
 * WHERE THE SENTENCE POINTS. The third thing a capped list owes its reader is
 * what to do instead, and it has to be somewhere they can actually go. There is
 * no screen in this product that opens a load older than this table's ceiling:
 * the batch header survives in the migration ledger for as long as the council
 * keeps the database, but nothing renders it except this list, so naming the
 * ledger here would be pointing an operator at a schema. What the question behind
 * the table almost always is, "was this dataset loaded", does have an honest
 * answer that owes nothing to this list at all: the tick on the step rail and the
 * row counts on the go-live checklist, both of which come from
 * /migration/status counting the REGISTER, not from counting batches. So that is
 * what it says.
 *
 * No number is printed. The ceiling is a server constant and a copy of it here
 * would be a second number that drifts the moment either side changes.
 *
 * ---- AND NO COUNT LINE. THE QUESTION WAS ASKED PROPERLY, AND THIS IS THE ANSWER.
 *
 * The census that fixed the cap said a count endpoint would need a client method
 * in apps/web/src/api.ts, which was not that pass's file to touch, so it left the
 * question open rather than closed. It was taken up in the pass that could touch
 * api.ts, and the answer is still no, for a reason about the reader rather than
 * about the cost:
 *
 *   A count here would say how many times this dataset has been uploaded, and
 *   nobody asks that. The three questions an operator brings to this table are
 *   "was this dataset loaded", which is answered from the REGISTER by
 *   /migration/status and owes nothing to this list (the line above says so);
 *   "can I get back into the load I left running", which the rows themselves
 *   answer, because a running load is by definition among the newest; and "which
 *   file did I use", which is the same rows. A forty-third upload of the ownership
 *   extract is not evidence of anything, and "showing 25 of 43" would be a true
 *   number that changed no decision anybody makes on this screen.
 *
 *   Nothing here aggregates over these rows either. Every figure in the table was
 *   stored on its own batch when it ran, and the row counts on the step rail and
 *   the go-live checklist come from counting the register. A money or volume total
 *   silently summed over a capped page is the failure a count exists to prevent,
 *   and there is not one on this screen.
 *
 * Nor is the per-dataset read deepened to the two hundred that GET
 * /batches?entity= would give. What made the old shared cap dangerous was one
 * dataset being starved by another dataset's retries, and the lateral
 * proof-of-load fixed that structurally: the newest commit that proves a dataset
 * is loaded is in the list whatever else that dataset has been through. What falls
 * off the end of a per-dataset window is old PREVIEW attempts at the dataset in
 * front of you, and an Open button on yesterday's abandoned preview is not worth a
 * second request on every step change, repeated every three seconds while a load
 * is running.
 */
function BatchHistory({ history, current, running, onOpen }: {
  history: any[]; current: string | null; running: Set<string>;
  onOpen: (id: string, mode: 'preview' | 'commit') => void;
}) {
  if (!history.length) return null;
  return (
    <section aria-label="Recent loads of this dataset" className="lg-mt-6">
      <h4 className="lg-group-head lg-migration-wizard__checks-heading">Recent loads of this dataset</h4>
      <div role="status" className="lg-fs-md lg-text-muted lg-mb-2 lg-migration-wizard__batch-history-text">
        The most recent loads of this dataset, not necessarily every one ever run. Whether the dataset itself is
        loaded is counted from the register rather than from this list, so the tick on the step list and the row
        counts on the go-live checklist are right whatever is listed here.
      </div>
      <RegisterScroll minWidth={680}>
        <RegisterHead filters={false} cols={[
          { key: 'when', label: 'Started', width: 150 },
          { key: 'file', label: 'File' },
          { key: 'mode', label: 'Kind', width: 90 },
          { key: 'state', label: 'State', width: 170 },
          { key: 'rows', label: 'Rows', align: 'right', width: 120 },
          { key: 'open', srLabel: 'Open this load', width: 90 },
        ]} />
        <tbody>
          {history.map((b) => (
            <tr key={b.id} className={`${((b.id === current)) ? 'lg-migration-wizard__tr-i9--v1a' : ''}`}>
              <td className="lg-td lg-text-muted" >{fmtDateTime(b.receivedAt)}</td>
              <td className="lg-td">{b.fileName || <span className="lg-empty">—</span>}</td>
              <td className="lg-td">{b.mode === 'preview' ? 'Preview' : 'Load'}</td>
              <td className="lg-td">
                {String(b.status ?? '').replace(/_/g, ' ')}
                {running.has(b.id) && <span className="lg-migration-wizard__column-mapping-box"> — running</span>}
              </td>
              <td className="lg-td lg-text-right lg-text-muted" >
                {Number(b.rowsApplied ?? 0).toLocaleString()} / {Number(b.rowsSeen ?? 0).toLocaleString()}
                {Number(b.failed ?? 0) > 0 && <span className="lg-migration-wizard__batch-panel-box-2"> · {Number(b.failed).toLocaleString()} failed</span>}
              </td>
              <td className="lg-td">
                <button type="button" className="lg-btn--sm" aria-label={`Open the load of ${b.fileName || 'this file'} started ${b.receivedAt ? fmtDateTime(b.receivedAt) : ''}`}
                  onClick={() => onOpen(b.id, b.mode)}>Open</button>
              </td>
            </tr>
          ))}
        </tbody>
      </RegisterScroll>
    </section>
  );
}

/** A determinate progress bar. `max` of zero means "we do not know how many rows
 *  there are yet" — the file is still being parsed — so it shows as indeterminate
 *  rather than as nought per cent, which reads like a stall. */
function Meter({ value, max }: { value: number; max: number }) {
  const known = max > 0;
  const pct = known ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div role="progressbar" aria-valuemin={0} aria-valuemax={known ? max : undefined} aria-valuenow={known ? value : undefined}
      aria-label="Load progress"
      className="lg-migration-wizard__meter-scroll">
      <div className={`lg-migration-wizard__meter-panel lg-migration-wizard__div-i29 ${(known) ? 'lg-migration-wizard__div-i29--v1a' : 'lg-migration-wizard__div-i29--v1b'}`} style={cssVars({ '--lg-migration-wizard-i29-width': cssPx(known ? `${pct}%` : '35%') })} />
    </div>
  );
}

/** Build 61 (Changes for Claude v21): one zip with a CSV for every step, in load order,
 *  to hand to a council moving its whole system from a legacy one. Made from the steps
 *  themselves each time, so it always matches this build's steps and columns. */
function MigrationPackageCard({ canRun, steps }: { canRun: boolean; steps: number }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await downloadMigrationPackage();
      setMsg(`Downloaded: ${r.steps} steps, ${r.rows.toLocaleString('en-AU')} records already loaded.${r.problems ? ` ${r.problems} step${r.problems === 1 ? '' : 's'} could not export their records and hold the headings only; READ ME.txt names them.` : ''}`);
    } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  return (
    <div className="lg-guide__launch lg-mig61__package">
      <div><b>The whole migration package</b><div className="lg-fs-md">One zip with a CSV file for every step ({steps}), numbered in the order to load them, with the column headings each step recognises and any records already loaded, and a READ ME with the load order. Give it to a council moving its whole system from a legacy one: they fill in each file and load them in number order.</div>
        {msg && <div className="lg-fs-md lg-mt-1" role="status">{msg}</div>}
        {err && <div className="lg-err lg-mt-1" role="alert">{err}</div>}
        {!canRun && <div className="lg-hint lg-mt-1">Making the package needs the data migration permission.</div>}
      </div>
      {canRun && <button type="button" className="lg-btn" disabled={busy} onClick={go}>{busy ? 'Making the package…' : 'Download the whole migration package (zip)'}</button>}
    </div>
  );
}

