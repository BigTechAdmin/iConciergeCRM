import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readCsvFile } from './csv-encoding.mjs';
import { api, proc, ensureDownloadTicket, type ProcessFinding } from './api';
import { StatusChip, type StatusTone, fmtDate, fmtMoneyRounded } from './ui';
import { useDialogForm, RequiredMark } from './Dialog';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { ScreenTabs } from './ScreenTabs';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { ProcessDiagram, humanMinutes } from './ProcessDiagram';
import { ProcessExportBar } from './ProcessExport';
import { COUNCIL_NAME } from './branding';
import { KpiTiles } from './DashKit';
import { AiDraftPanel, AiRecordsPanel, AiFutureStatePanel } from './ProcessAiPanels';
import { CappedRegisterNotice, countRead, countFailed, countUnavailable, type CountState } from './CappedRegisterNotice';
import './styles/screens/batch4.css';

/* =============================================================================
 * PROCESS MAPPING - the staff screens.
 *
 * Six tabs, and each one is a question a council is asked and cannot currently
 * answer from one place:
 *
 *   Register      what processes do we have, who owns them, are they current
 *   Improvement   what would this change be worth, computed from two maps
 *   Records       which processes create records under which class
 *   Continuity    what can we not stop doing, and what would stop us
 *   Delegations   is anybody approving something they cannot approve
 *   Runs          what is in flight, and what is late
 *
 * The builder is keyboard-first throughout. Steps are reordered with buttons
 * and not by dragging, for the reasons set out at the top of ProcessDiagram:
 * the picture is computed from the order, so there is nothing to drag.
 * ===========================================================================*/

export const PROCESS_TABS = [
  { key: 'register', label: 'Process Register' },
  { key: 'improvement', label: 'Service Reviews' },
  { key: 'records', label: 'Records Created' },
  { key: 'continuity', label: 'Business Continuity' },
  { key: 'delegations', label: 'Delegation Check' },
  { key: 'runs', label: 'Live Runs' },
];

/* CRITICALITY STATES ITS OWN TONES, AND THAT IS THE POINT OF THE EXCEPTION.
 *
 * This module's `Pill` has gone: it was the last private chip builder outside
 * the kit that was actually a chip, and every one of its seventeen call sites is
 * now `StatusChip`. Its shape was already the shared one bar the radius (999
 * against 20, which at this height is the same fully-rounded end), and its
 * bg/ink pairs were the pale-over-white and darkened-ink that chipColors()
 * derives from a single hex, so nothing moves on the screen.
 *
 * Criticality is the one thing here that CANNOT come from statusTone(), and it
 * is worth saying why rather than leaving somebody to "finish the job":
 *
 *   • It is a four-step LADDER, not a status. The register's reader is comparing
 *     rows — which of these processes matters most if it stops — so the four
 *     steps have to stay four visibly different colours. statusTone() would
 *     answer for two of the four and flatten the other two into neutral, because
 *     'high', 'medium' and 'low' are not status words in any module.
 *   • The one word statusTone() DOES know, 'critical', it reads as `warning` —
 *     correct where it came from (a system-health signal: degraded, critical,
 *     blocked) and wrong here, where critical is the top of the ladder and drew
 *     the register's red. Widening the shared map to make 'critical' red would
 *     change the colour of every health indicator in the product to serve this
 *     one register, which is the collapse the map exists to prevent.
 *
 * So this module states the four tones itself, which is the precedent set for
 * 'executing' in Privacy and 'assessed' in the same map. The tones are the same
 * four meanings the pale fills already carried: red, amber, blue, grey.
 */
const CRITICALITY: Record<string, { label: string; tone: StatusTone }> = {
  critical: { label: 'Critical', tone: 'bad' },
  high: { label: 'High', tone: 'warning' },
  medium: { label: 'Medium', tone: 'progress' },
  low: { label: 'Low', tone: 'neutral' },
};

const Crit = ({ value }: { value: string }) => {
  const c = CRITICALITY[value] || CRITICALITY.low;
  return <StatusChip label={c.label} tone={c.tone} />;
};

/* THE TILES ARE THE PRODUCT'S TILES.
 *
 * This module shipped with a `Stat` of its own: a smaller number, a sentence-
 * case label under it rather than the uppercase one above, a flat wash of
 * colour instead of the severity stripe, and no hover or click-through. Set
 * beside Permits, Knowledge Base, Assets or Accounts Receivable it read as a
 * different product, which is exactly how it was described.
 *
 * `KpiTiles` from DashKit is what every other module uses, so this one uses it
 * too. `tone` maps onto the severity the shared component already understands.
 * Nothing here is a new look; the point is that there is no new look. */
const sev = (tone?: 'bad' | 'warn' | 'good') =>
  tone === 'bad' ? 'crit' as const : tone === 'warn' ? 'warn' as const : tone === 'good' ? 'good' as const : undefined;

/** Errors from the API arrive either as a plain message or as the publish
 *  gate's object. One reader, so a screen never prints "[object Object]". */
function errText(e: any): string {
  const m = e?.message ?? e;
  if (typeof m === 'string') return m;
  if (m?.message) return String(m.message);
  return String(e);
}

/* ========================================================================== */

export function ProcessWorkspace({ tab, canEdit, canPublish, canReview, canRun, canAdmin }: {
  tab: string; canEdit: boolean; canPublish: boolean; canReview: boolean; canRun: boolean; canAdmin: boolean;
}) {
  /* An id AND a tab, so a screen that knows which part of a process it is
     sending somebody to can say so. Service Reviews sends them to Reviews;
     everything else opens on Overview as before. Without this, the whole-
     register review screen could only ever drop somebody at the front of a
     process and leave them to find the tab. */
  const [openId, setOpenId] = useState<{ id: string; tab?: string } | null>(null);
  const open = (id: string, tab?: string) => setOpenId({ id, tab });
  const label = (PROCESS_TABS.find((t) => t.key === tab) || PROCESS_TABS[0]).label;
  /* The shared chrome, which this workspace shipped without. Every other module
     in the product opens with the breadcrumb and title bar, and all six screens
     here opened with nothing: Live Runs was the two words "Nothing running"
     against the top-left corner of an empty page, with no way for an officer to
     tell which screen they had landed on. */
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Process Mapping', label)} />
      <div className="lg-process-workspace__panel">
        {tab === 'register' && <Register onOpen={open} canEdit={canEdit} />}
        {tab === 'improvement' && <Improvement onOpen={open} canReview={canReview} />}
        {tab === 'records' && <RecordsView />}
        {tab === 'continuity' && <Continuity onOpen={open} />}
        {tab === 'delegations' && <Delegations onOpen={open} />}
        {tab === 'runs' && <Runs canRun={canRun} />}
      </div>
      {openId && (
        <ProcessDetail
          id={openId.id} initialTab={openId.tab} onClose={() => setOpenId(null)}
          canEdit={canEdit} canPublish={canPublish} canReview={canReview} canRun={canRun} canAdmin={canAdmin}
        />
      )}
    </div>
  );
}

/* ============================== 1. REGISTER =============================== */

/** The register filters as a query string, so the download and the grid are
 *  asking the server the same question. */
function registerQuery(q: { search: string; criticality: string; dueForReview: boolean }): string {
  const p = new URLSearchParams();
  if (q.search) p.set('search', q.search);
  if (q.criticality) p.set('criticality', q.criticality);
  if (q.dueForReview) p.set('dueForReview', 'true');
  const s = p.toString();
  return s ? `?${s}` : '';
}

function Register({ onOpen, canEdit }: { onOpen: (id: string, tab?: string) => void; canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [health, setHealth] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState<{ search: string; criticality: string; dueForReview: boolean }>({ search: '', criticality: '', dueForReview: false });

  const load = useCallback(() => {
    proc.list({ search: q.search, criticality: q.criticality, dueForReview: q.dueForReview })
      .then((r) => { setRows(r); setErr(null); })
      /* The rows are emptied as well as the error set: a failed reload used to
         leave the PREVIOUS load's processes on the screen underneath the
         message, which reads as a register that is merely out of date rather
         than one that could not be read at all. */
      .catch((e) => { setRows([]); setErr(errText(e)); });
    proc.health().then(setHealth).catch(() => { /* the banner is a nicety; the register is the screen */ });
  }, [q.search, q.criticality, q.dueForReview]);
  useEffect(load, [load]);

  /* The column filters ARE the search on this register, wired to the server.
     There is deliberately no box above the grid: two search fields stacked on
     each other disagree about what they search, and the header row is the one
     search affordance every register in this product uses. */
  const cols: GridCol[] = [
    { key: 'code', label: 'Reference', width: 110, filter: false },
    { key: 'name', label: 'Process',
      filterCell: (
        <input
          className="lg-filter-input" placeholder="Search name or purpose" aria-label="Search processes"
          value={q.search} onChange={(e) => setQ({ ...q, search: e.target.value })} />
      ),
      render: (r) => (
      <div>
        <div className="lg-fw-600">{r.name}</div>
        {r.purpose ? <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.purpose}</div> : null}
      </div>
    ) },
    { key: 'criticality', label: 'Criticality', width: 110,
      filterCell: (
        <select className="lg-filter-input" aria-label="Filter by criticality"
                value={q.criticality} onChange={(e) => setQ({ ...q, criticality: e.target.value })}>
          <option value="">All</option>
          {Object.entries(CRITICALITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      ),
      render: (r) => <Crit value={r.criticality} /> },
    { key: 'owner_position_title', label: 'Owner', width: 150, render: (r) => r.owner_position_title
      || <span className="lg-fw-600 lg-process-workspace__register-text">Nobody</span> },
    { key: 'org_unit_name', label: 'Unit', width: 130 },
    { key: 'classification_number', label: 'Function', width: 120, render: (r) => r.classification_number
      ? <span title={r.classification_name || ''} className="lg-fs-md lg-process-workspace__register-text-2">{r.classification_number}</span>
      : <span className="lg-text-muted">Not classified</span> },
    { key: 'status', label: 'Status', width: 110, render: (r) => {
      if (r.retired_on) return <StatusChip status="retired" />;
      if (r.status === 'published') return <StatusChip status="published" />;
      if (r.status === 'under_review') return <StatusChip status="under_review" label="Under review" />;
      return <StatusChip status="draft" />;
    } },
    { key: 'next_review_on', label: 'Next review', width: 130,
      filterCell: (
        <label className="lg-fs-sm lg-inline-flex lg-gap-1 lg-items-center lg-nowrap">
          <input type="checkbox" checked={q.dueForReview}
                 onChange={(e) => setQ({ ...q, dueForReview: e.target.checked })} />
          Overdue only
        </label>
      ),
      render: (r) => {
      if (!r.next_review_on) return <span className="lg-text-muted">Not set</span>;
      const overdue = new Date(r.next_review_on) < new Date();
      return <span className={`${(overdue) ? 'lg-process-workspace__span-i1--v1a' : 'lg-process-workspace__span-i1--v1b'}`}>
        {fmtDate(r.next_review_on)}{overdue ? ' (overdue)' : ''}
      </span>;
    } },
    /* Hidden by default, and reachable from the Columns manager. Nine columns
       pushed this register wider than the window, so the pager and the Next
       button were cut off at the right edge while every other register in the
       product stops short of it. A live-run count belongs on the process, not
       in a list somebody scans for a name. */
    { key: 'running_count', label: 'Running', align: 'right', width: 90, defaultHidden: true },
  ];

  /* The export control, in the grid's OWN toolbar beside "Map a process".
     It was a loose row of its own directly under the tiles, outside the padding
     every other part of this screen has, so it sat hard against the left edge
     of the content area — flush with the menu, and reading as though it had
     come adrift. `toolbarExtra` is the slot DataGrid already has for exactly
     this, which also puts it next to the button it belongs beside rather than
     floating above one. */
  const exportBar = (
    <div className="lg-flex lg-gap-2 lg-items-center">
      <span className="lg-fs-md lg-text-muted">
        Export {rows.length} {rows.length === 1 ? 'process' : 'processes'}
      </span>
      <button className="lg-btn--sm" onClick={() => void ensureDownloadTicket().then(() => {
        window.location.href = proc.registerXlsxUrl(registerQuery(q));
      })}>Excel</button>
      <button className="lg-btn--sm" onClick={() => void ensureDownloadTicket().then(() => {
        window.location.href = proc.registerCsvUrl(registerQuery(q));
      })}>CSV</button>
    </div>
  );

  /* 16px, the same as every other tab in this workspace and every other
     register in the product. This screen had none: the tiles carried their own
     padding and nothing else did, so the grid and the toolbar ran into the
     window edge while the tiles above them did not. */
  return (
    <div className="lg-p-4">
      {health ? (
        <div className="lg-mb-4">
          {/* Three of these now FILTER the register rather than merely counting.
              A tile that states a number somebody has to go and find by hand is
              half a feature, and every other module's tiles are clickable. */}
          <KpiTiles items={[
            { label: 'Processes', value: health.counts.total,
              onClick: () => setQ({ search: '', criticality: '', dueForReview: false }) },
            { label: 'Critical', value: health.counts.critical,
              onClick: () => setQ({ ...q, criticality: 'critical' }) },
            { label: 'Review overdue', value: health.counts.overdue_review,
              severity: health.counts.overdue_review > 0 ? 'crit' : undefined,
              onClick: () => setQ({ ...q, dueForReview: true }) },
            { label: 'Due within 60 days', value: health.counts.review_due_soon,
              severity: health.counts.review_due_soon > 0 ? 'warn' : undefined },
            { label: 'With no owner', value: health.counts.unowned,
              severity: health.counts.unowned > 0 ? 'crit' : undefined },
            { label: 'Not classified', value: health.counts.unclassified,
              severity: health.counts.unclassified > 0 ? 'warn' : undefined },
            { label: 'Delegation issues', value: health.delegationIssues?.length ?? 0,
              severity: (health.delegationIssues?.length ?? 0) > 0 ? 'crit' : undefined },
          ]} />
        </div>
      ) : null}

      {/* WHAT DOWNLOADS IS WHAT IS ON THE SCREEN.
          The same filters go to the export that went to the grid, so a manager
          who has narrowed the register to overdue reviews gets the overdue
          reviews. An export button that quietly ignored the filters and sent
          everything would be worse than no button: the file looks right and is
          answering a different question. */}
      <DataGrid
        toolbarExtra={exportBar}
        gridId="process-register"
        columns={cols}
        rows={rows}
        error={err}
        serverFiltered
        empty="No processes have been mapped yet."
        createLabel={canEdit ? 'Map a process' : undefined}
        onCreate={canEdit ? () => setCreating(true) : undefined}
        onRowClick={(r) => onOpen(r.id)}
      />

      {creating && <NewProcess onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); load(); onOpen(id); }} />}
    </div>
  );
}

function NewProcess({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [f, setF] = useState<any>({ name: '', purpose: '', criticality: 'medium', reviewMonths: 24 });
  const [describe, setDescribe] = useState('');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<string>('');
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const fileRef = useRef<HTMLInputElement>(null);

  /* Reading the council's existing Word procedure uses the SAME converter the
     document templates use. A second one here would be a second thing to keep
     working. */
  async function readFile(file: File) {
    setErr(null);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.docx') || lower.endsWith('.doc')) {
        const b64 = await new Promise<string>((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(String(r.result).split(',')[1] || '');
          r.onerror = rej; r.readAsDataURL(file);
        });
        const html = (await api.extractTemplate(b64, file.name)).body || '';
        const el = document.createElement('div');
        el.innerHTML = html;
        setDescribe((el.textContent || '').replace(/\n{3,}/g, '\n\n').trim());
      } else {
        // Decoded rather than assumed UTF-8 — see csv-encoding.mjs.
        setDescribe((await readCsvFile(file)).text);
      }
    } catch (e: any) { setErr(errText(e)); }
  }

  /**
   * Create the process, and - when they described it - draft the map in the
   * same breath.
   *
   * THIS IS WHERE IT BELONGS. The AI drafting was originally only on the Map
   * tab of a draft, which meant somebody had to create the process, find the
   * tab, and know the button existed before they could use the feature at the
   * one moment it is most useful: the moment they are sitting there with the
   * procedure open in front of them. It is still on the Map tab, for redrawing
   * later; this is the front door.
   *
   * A failure to draft NEVER fails the create. The process and its empty draft
   * are real by then, and throwing them away because the model was unreachable
   * would be the tail wagging the dog. The reason is carried into the process
   * so it is read where it can be acted on.
   */
  const save = async () => {
    setBusy(true); setErr(null);
    let created: any;
    try {
      setStep('Creating the process…');
      created = await proc.create(f);
    } catch (e: any) { setErr(errText(e)); setBusy(false); setStep(''); return; }

    const text = describe.trim();
    if (text.length >= 40) {
      try {
        setStep('Drafting the map…');
        const full = await proc.get(created.id);
        const draft = (full.versions || []).find((v: any) => v.state === 'draft');
        if (draft) await proc.aiDraft(draft.id, { text, replace: true, source: 'procedure' });
      } catch (e: any) {
        /* Said here rather than swallowed, and the drawer stays open so it is
           read. The process exists either way and the Create button becomes
           "Open it" - nothing has to be done twice. */
        setErr(`The process was created, but the map could not be drafted: ${errText(e)}`);
        setBusy(false); setStep('');
        setF((x: any) => ({ ...x, __createdId: created.id }));
        return;
      }
    }
    setStep(''); onCreated(created.id);
  };

  const tooShort = describe.trim().length > 0 && describe.trim().length < 40;

  return (
    <Drawer title="Map a process" onClose={onClose}>
      <div className="lg-p-4 lg-process-workspace__new-process-box">
        {err ? <div role="alert" className="lg-p-3 lg-mb-3 lg-fs-md lg-process-workspace__new-process-panel">{err}</div> : null}
        {form.banner}
        <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
        <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })}
               placeholder="Assess a development application" />
        <label className="lg-label">Purpose</label>
        <input className="lg-input" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })}
               placeholder="One sentence: what is this process for" />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1">
            <label className="lg-label">Criticality</label>
            <select className="lg-input" value={f.criticality} onChange={(e) => setF({ ...f, criticality: e.target.value })}>
              {Object.entries(CRITICALITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
          <div className="lg-flex-1">
            <label className="lg-label">Review every (months)</label>
            <input className="lg-input" type="number" min={1} value={f.reviewMonths}
                   onChange={(e) => setF({ ...f, reviewMonths: Number(e.target.value) })} />
          </div>
        </div>

        {/* ---- draft it with AI, at the front door ---- */}
        <div className="lg-p-3 lg-process-workspace__new-process-card">
          <div className="lg-flex lg-justify-between lg-items-center lg-gap-2 lg-mb-2">
            <div className="lg-fw-700 lg-fs-base">Draft the map with AI (optional)</div>
            <>
              <input ref={fileRef} type="file" accept=".docx,.doc,.txt,.md,.html,.htm" className="lg-process-workspace__input-i2"
                     onChange={(e) => { const file = e.target.files?.[0]; if (file) readFile(file); }} />
              <button type="button" className="lg-btn--sm" onClick={() => fileRef.current?.click()}>
                Upload the procedure (Word or text)
              </button>
            </>
          </div>
          <p className="lg-fs-md lg-text-muted lg-process-workspace__new-process-para">
            Describe how the work is done, or paste in the procedure you already have, and the map is drafted
            for you to correct. Leave it empty and you get an empty draft to build by hand. Either way nothing
            is published: what you get is a draft nobody else can see until you publish it.
          </p>
          <textarea
            className="lg-input lg-process-workspace__new-process-textarea"
            value={describe} onChange={(e) => setDescribe(e.target.value)}
            placeholder={'A resident lodges a development application at the counter. Customer Service checks the '
              + 'fee has been paid and creates the file. A planner assesses it against the LEP; anything over '
              + '$500,000 also goes to the Manager Development Services. If information is missing we write to '
              + 'the applicant and wait.'} />
          <div className="lg-hint">
            {tooShort
              ? 'A few more words, so there is something to work from — who does what, in what order, and what has to be approved.'
              : 'The more it says about who does each step and what has to be approved, the less you will correct afterwards.'}
          </div>
        </div>

        <p className="lg-fs-md lg-text-muted lg-mt-0 lg-process-workspace__new-process-para-2">
          A draft version is created with a start and an end step, ready to build on. Nothing is visible
          to the rest of the council until the map is published.
        </p>
        <div className="lg-flex lg-gap-2 lg-mt-2 lg-items-center">
          {f.__createdId
            ? <button className="lg-btn" onClick={() => onCreated(f.__createdId)}>Open it</button>
            /* `tooShort` stays on the button, and it is not a hidden required
               field: the description is OPTIONAL, and the hint directly above the
               box says in words what is wanted — "A few more words, so there is
               something to work from". An empty box is a legitimate answer and
               the button is live for it; only a half-written one holds it, and the
               sentence explaining that is the one the officer is already reading.
               Name's requiredness is the form's job now. */
            : <button {...form.saveButton(save, { busy: busy || tooShort })} className="lg-btn">
                {busy ? (step || 'Working…') : describe.trim().length >= 40 ? 'Create and draft the map' : 'Create'}
              </button>}
          {form.whyDisabled}
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Drawer>
  );
}

/* ============================ 2. PROCESS DETAIL =========================== */

const DETAIL_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'map', label: 'The map' },
  { key: 'records', label: 'Records' },
  { key: 'continuity', label: 'Continuity' },
  { key: 'reviews', label: 'Reviews' },
  { key: 'runs', label: 'Runs' },
];

function ProcessDetail({ id, initialTab, onClose, canEdit, canPublish, canReview, canRun, canAdmin }: {
  id: string; initialTab?: string; onClose: () => void;
  canEdit: boolean; canPublish: boolean; canReview: boolean; canRun: boolean; canAdmin: boolean;
}) {
  const [p, setP] = useState<any>(null);
  const [tab, setTab] = useState(initialTab && DETAIL_TABS.some((t) => t.key === initialTab) ? initialTab : 'overview');
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    proc.get(id).then((d) => { setP(d); setErr(null); }).catch((e) => setErr(errText(e)));
  }, [id]);
  useEffect(load, [load]);

  if (err) return <Drawer title="Process" onClose={onClose}><div role="alert" className="lg-p-4 lg-process-workspace__register-text">{err}</div></Drawer>;
  if (!p) return <Drawer title="Process" onClose={onClose}><div className="lg-p-4">Loading…</div></Drawer>;

  const published = p.versions.find((v: any) => v.state === 'published');
  const draft = p.versions.find((v: any) => v.state === 'draft');

  return (
    <Drawer title={`${p.code}  ${p.name}`} onClose={onClose} width={1120}>
      <div className="lg-p-4">
        {/* The shared tab strip. Six buttons wearing role="tab" with no tablist
            and no tabpanel, each its own stop in the keyboard tab order, and
            nothing remembered — so an officer who opened the map, published it
            and came back was put on Overview. See the header of ScreenTabs. */}
        <ScreenTabs remember="process.detail" value={tab} onChange={(k) => setTab(k as typeof tab)}
          tabs={DETAIL_TABS.map((t) => ({
            key: t.key, label: t.label,
            render: () => (
              t.key === 'map' ? <MapTab p={p} published={published} draft={draft} canEdit={canEdit} canPublish={canPublish} onChanged={load} />
                : t.key === 'records' ? <ProcessRecords p={p} version={draft || published} canEdit={canEdit} />
                  : t.key === 'continuity' ? <ProcessContinuity p={p} canEdit={canEdit} onSaved={load} />
                    : t.key === 'reviews' ? <ProcessReviews p={p} canReview={canReview} onSaved={load} />
                      : t.key === 'runs' ? <ProcessRuns p={p} published={published} canRun={canRun} />
                        : <Overview p={p} canEdit={canEdit} canAdmin={canAdmin} onSaved={load} />
            ),
          }))} />
      </div>
    </Drawer>
  );
}

function Field({ label, children }: { label: string; children: any }) {
  return (
    <div className="lg-mb-3">
      <div className="lg-fs-sm lg-text-muted lg-fw-600 lg-uppercase lg-process-workspace__field-text">{label}</div>
      <div className="lg-fs-base lg-text-ink lg-mt-1">{children ?? <span className="lg-text-muted">Not recorded</span>}</div>
    </div>
  );
}

function Overview({ p, canEdit, canAdmin, onSaved }: { p: any; canEdit: boolean; canAdmin: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState<any>({});
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [retiring, setRetiring] = useState(false); const [reason, setReason] = useState('');
  const retireForm = useDialogForm();

  const begin = () => {
    setF({
      name: p.name, purpose: p.purpose || '', description: p.description || '',
      triggerText: p.trigger_text || '', outcomeText: p.outcome_text || '',
      classificationNumber: p.classification_number || '', classificationName: p.classification_name || '',
      criticality: p.criticality, reviewMonths: p.review_months,
      statutoryBasis: p.statutory_basis || '', volumePerYear: p.volume_per_year ?? '',
      volumeBasis: p.volume_basis || '',
    });
    setEditing(true);
  };
  const save = () => {
    setBusy(true); setErr(null);
    proc.update(p.id, { ...f, volumePerYear: f.volumePerYear === '' ? null : Number(f.volumePerYear) })
      .then(() => { setEditing(false); setBusy(false); onSaved(); })
      .catch((e) => { setErr(errText(e)); setBusy(false); });
  };

  if (editing) {
    return (
      <div className="lg-process-workspace__overview-box">
        {err ? <div role="alert" className="lg-p-3 lg-mb-3 lg-fs-md lg-process-workspace__new-process-panel">{err}</div> : null}
        <label className="lg-label">Name</label>
        <input className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <label className="lg-label">Purpose</label>
        <input className="lg-input" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} />
        <label className="lg-label">What starts it</label>
        <input className="lg-input" value={f.triggerText} onChange={(e) => setF({ ...f, triggerText: e.target.value })} />
        <label className="lg-label">What it produces</label>
        <input className="lg-input" value={f.outcomeText} onChange={(e) => setF({ ...f, outcomeText: e.target.value })} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1">
            <label className="lg-label">Function or activity (classification number)</label>
            <input className="lg-input" value={f.classificationNumber} placeholder="450.09.03"
                   onChange={(e) => setF({ ...f, classificationNumber: e.target.value })} />
          </div>
          <div className="lg-flex-1">
            <label className="lg-label">Classification name</label>
            <input className="lg-input" value={f.classificationName}
                   onChange={(e) => setF({ ...f, classificationName: e.target.value })} />
          </div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1">
            <label className="lg-label">Criticality</label>
            <select className="lg-input" value={f.criticality} onChange={(e) => setF({ ...f, criticality: e.target.value })}>
              {Object.entries(CRITICALITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
          <div className="lg-flex-1">
            <label className="lg-label">Review every (months)</label>
            <input className="lg-input" type="number" min={1} value={f.reviewMonths}
                   onChange={(e) => setF({ ...f, reviewMonths: Number(e.target.value) })} />
          </div>
        </div>
        <label className="lg-label">Statutory or contractual basis</label>
        <input className="lg-input" value={f.statutoryBasis} placeholder="40 days, EP&A Act s4.16"
               onChange={(e) => setF({ ...f, statutoryBasis: e.target.value })} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1">
            <label className="lg-label">How often a year</label>
            <input className="lg-input" type="number" value={f.volumePerYear}
                   onChange={(e) => setF({ ...f, volumePerYear: e.target.value })} />
          </div>
          <div className="lg-flex-2">
            <label className="lg-label">Where that figure comes from</label>
            <input className="lg-input" value={f.volumeBasis} placeholder="Determinations, 2025/26"
                   onChange={(e) => setF({ ...f, volumeBasis: e.target.value })} />
          </div>
        </div>
        <p className="lg-fs-md lg-text-muted">
          The yearly figure is what turns a saving per run into a saving a year on a service review, so it is
          worth recording even as an estimate, alongside where the estimate came from.
        </p>
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button className="lg-btn" onClick={save} disabled={busy}>Save</button>
          <button className="lg-btn--ghost" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-mb-4">
        {canEdit ? <button className="lg-btn--ghost" onClick={begin}>Edit details</button> : null}
        {canAdmin && !p.retired_on ? <button className="lg-btn--ghost" onClick={() => setRetiring(true)}>Retire</button> : null}
      </div>
      {retiring ? (
        <div className="lg-p-3 lg-mb-4 lg-process-workspace__overview-card">
          {retireForm.banner}
          <label className="lg-label" htmlFor={retireForm.id('reason')}>Why is this process being retired?<RequiredMark /></label>
          <input {...retireForm.require('reason', 'Why is this process being retired?', reason)} className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="lg-flex lg-gap-2 lg-items-center">
            <button {...retireForm.saveButton(() => proc.retire(p.id, reason).then(() => { setRetiring(false); onSaved(); }).catch((e) => setErr(errText(e))))}
                    className="lg-btn">
              Retire it
            </button>
            <button className="lg-btn--ghost" onClick={() => setRetiring(false)}>Cancel</button>
            {retireForm.whyDisabled}
          </div>
          {err ? <div role="alert" className="lg-fs-md lg-mt-2 lg-process-workspace__register-text">{err}</div> : null}
        </div>
      ) : null}

      <div className="lg-grid lg-process-workspace__overview-box-2 lg-process-workspace__div-i3">
        <div>
          <Field label="Purpose">{p.purpose}</Field>
          <Field label="What starts it">{p.trigger_text}</Field>
          <Field label="What it produces">{p.outcome_text}</Field>
          <Field label="Owner">{p.owner_position_title}</Field>
          <Field label="Business unit">{p.org_unit_name}</Field>
        </div>
        <div>
          <Field label="Criticality"><Crit value={p.criticality} /></Field>
          <Field label="Statutory basis">{p.statutory_basis}</Field>
          <Field label="Volume">{p.volume_per_year ? `${Number(p.volume_per_year).toLocaleString('en-AU')} a year${p.volume_basis ? ` (${p.volume_basis})` : ''}` : null}</Field>
          <Field label="Last reviewed">{p.last_reviewed_on ? fmtDate(p.last_reviewed_on) : null}</Field>
          <Field label="Next review">
            {p.next_review_on ? (
              <span className={`${(new Date(p.next_review_on) < new Date()) ? 'lg-process-workspace__span-i4--v1a' : 'lg-process-workspace__span-i4--v1b'}`}>
                {fmtDate(p.next_review_on)}
                {new Date(p.next_review_on) < new Date() ? ' (overdue)' : ''}
              </span>
            ) : null}
          </Field>
        </div>
      </div>

      <div className="lg-mt-2 lg-p-3 lg-process-workspace__overview-card">
        <div className="lg-fs-sm lg-text-muted lg-fw-700 lg-uppercase lg-mb-2 lg-process-workspace__field-text">
          Function and activity
        </div>
        {p.classification_number ? (
          <div className="lg-fs-base">
            <span className="lg-process-workspace__register-text-2">{p.classification_number}</span>
            {' '}{p.classification_name || p.classification_resolved?.name}
            {p.classification_resolved ? (
              <div className="lg-fs-sm lg-text-muted lg-mt-1">{p.classification_resolved.authority_title}</div>
            ) : (
              <div role="status" className="lg-fs-sm lg-mt-1 lg-process-workspace__overview-box-3">
                This number is not in any disposal authority loaded on this system. Either the authority has not
                been loaded yet, or the number has changed.
              </div>
            )}
          </div>
        ) : <span className="lg-text-muted lg-fs-base">Not classified. A process with no function cannot be found by a records search.</span>}
      </div>

      {p.description ? <div className="lg-mt-4 lg-fs-base lg-pre-wrap lg-process-workspace__overview-text">{p.description}</div> : null}
    </div>
  );
}

/* =============================== THE MAP TAB ============================== */

function MapTab({ p, published, draft, canEdit, canPublish, onChanged }: {
  p: any; published: any; draft: any; canEdit: boolean; canPublish: boolean; onChanged: () => void;
}) {
  const [showing, setShowing] = useState<string | null>(null);
  const [version, setVersion] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  const wanted = showing || draft?.id || published?.id || null;
  const load = useCallback(() => {
    if (!wanted) { setVersion(null); return; }
    proc.version(wanted).then((v) => { setVersion(v); setErr(null); }).catch((e) => setErr(errText(e)));
  }, [wanted]);
  useEffect(load, [load]);

  const makeDraft = () => proc.newDraft(p.id).then((d) => { setShowing(d.id); onChanged(); }).catch((e) => setErr(errText(e)));

  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-3">
        <label className="lg-fs-md lg-fw-600" htmlFor="pm-version">Version</label>
        <select id="pm-version" className="lg-filter-input lg-process-workspace__w300" value={wanted || ''}
                onChange={(e) => setShowing(e.target.value)}>
          {p.versions.map((v: any) => (
            <option key={v.id} value={v.id}>
              v{v.version_no} {v.map_kind === 'future' ? 'future state' : 'current state'} ({v.state})
              {v.published_at ? ` published ${fmtDate(v.published_at)}` : ''}
            </option>
          ))}
        </select>
        {canEdit && !draft ? <button className="lg-btn--ghost" onClick={makeDraft}>Start a new draft</button> : null}
        {draft && wanted !== draft.id ? <button className="lg-btn--ghost" onClick={() => setShowing(draft.id)}>Go to the draft</button> : null}
      </div>

      {err ? <div role="alert" className="lg-p-3 lg-mb-3 lg-fs-md lg-process-workspace__new-process-panel">{err}</div> : null}
      {!version ? <div className="lg-text-muted">No version selected.</div> : (
        <VersionEditor
          version={version} canEdit={canEdit && version.state === 'draft'} canPublish={canPublish}
          onReload={() => { load(); onChanged(); }}
        />
      )}
    </div>
  );
}

function Metrics({ v }: { v: any }) {
  return (
    <KpiTiles items={[
      { label: 'Steps', value: v.step_count ?? 0 },
      { label: 'Lanes', value: v.lane_count ?? 0 },
      { label: 'Handoffs', value: v.handoff_count ?? 0,
        severity: Number(v.handoff_count) > 6 ? 'warn' : undefined,
        context: Number(v.handoff_count) > 6 ? 'Every one is a chance to drop it' : undefined },
      { label: 'Decisions', value: v.decision_count ?? 0 },
      { label: 'Rework steps', value: v.rework_count ?? 0,
        severity: Number(v.rework_count) > 0 ? 'warn' : undefined },
      { label: 'Work per run', value: humanMinutes(v.work_minutes) || '0' },
      { label: 'Elapsed per run', value: humanMinutes(v.elapsed_minutes) || '0' },
    ]} />
  );
}

function VersionEditor({ version, canEdit, canPublish, onReload }: {
  version: any; canEdit: boolean; canPublish: boolean; onReload: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  // Where the live diagram is, so the export bar can serialise it.
  const mapRef = useRef<HTMLDivElement>(null);
  const [check, setCheck] = useState<{ findings: ProcessFinding[]; canPublish: boolean } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [note, setNote] = useState('');
  const publishForm = useDialogForm();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const runCheck = useCallback(() => {
    proc.validate(version.id).then(setCheck).catch((e) => setErr(errText(e)));
  }, [version.id]);
  useEffect(runCheck, [runCheck]);

  const doPublish = () => {
    setBusy(true); setErr(null);
    proc.publish(version.id, note)
      .then(() => { setPublishing(false); setBusy(false); setNote(''); onReload(); })
      .catch((e) => { setErr(errText(e)); setBusy(false); });
  };

  const errors = (check?.findings || []).filter((f) => f.severity === 'error');
  const findings = (check?.findings || []).filter((f) => f.severity === 'finding');

  return (
    <div>
      <Metrics v={version} />

      {check ? (
        <div className="lg-mb-4">
          {errors.length ? (
            <div role="alert" className="lg-p-3 lg-mb-2 lg-process-workspace__version-editor-card">
              <div className="lg-fw-700 lg-fs-base lg-mb-2 lg-process-workspace__register-text">
                {errors.length} problem{errors.length > 1 ? 's' : ''} that would leave a reader stuck
              </div>
              <ul className="lg-m-0 lg-pl-5 lg-fs-md lg-process-workspace__version-editor-list">
                {errors.map((f, i) => <li key={i}>{f.message}</li>)}
              </ul>
            </div>
          ) : null}
          {findings.length ? (
            <div className="lg-p-3 lg-process-workspace__version-editor-card-2">
              <div className="lg-fw-700 lg-fs-base lg-mb-2 lg-process-workspace__overview-box-3">
                {findings.length} finding{findings.length > 1 ? 's' : ''} about the process itself
              </div>
              <ul className="lg-m-0 lg-pl-5 lg-fs-md lg-process-workspace__version-editor-list-2">
                {findings.map((f, i) => <li key={i}>{f.message}</li>)}
              </ul>
              <div className="lg-fs-sm lg-mt-2 lg-process-workspace__overview-box-3">
                These do not stop the map being published. A map that records something wrong with the work is
                doing its job.
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap">
        <button className="lg-btn--ghost" onClick={runCheck}>Re-check</button>
        {/* LEFT DEAD DELIBERATELY, and it is two of the recognised shapes at once.
            It is not a required field: there is nothing to type and nowhere to put
            a cursor. The red block directly above it names every problem that
            would leave a reader stuck, one per line, which is the answer to "why
            can I not publish this?"; and `check` is the read-back — the map has to
            be checked before publishing can be offered at all, so a button that
            was live before the check had run would be offering to publish
            something nothing had looked at. */}
        {canPublish && version.state === 'draft' ? (
          <button className="lg-btn" onClick={() => setPublishing(true)} disabled={!check?.canPublish}>
            Publish this version
          </button>
        ) : null}
        {version.state === 'published' ? <StatusChip label="This is the version the council reads" tone="good" /> : null}
      </div>

      {publishing ? (
        <div className="lg-p-3 lg-mb-4 lg-process-workspace__overview-card">
          {publishForm.banner}
          <label className="lg-label" htmlFor={publishForm.id('note')}>What changed in this version?<RequiredMark /></label>
          <input {...publishForm.require('note', 'What changed in this version?', note)} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)}
                 placeholder="Removed the callback loop; allocation now happens on receipt." />
          <div className="lg-flex lg-gap-2 lg-items-center">
            <button {...publishForm.saveButton(doPublish, { busy })} className="lg-btn">Publish</button>
            {publishForm.whyDisabled}
            <button className="lg-btn--ghost" onClick={() => setPublishing(false)}>Cancel</button>
          </div>
        </div>
      ) : null}

      {err ? <div role="alert" className="lg-p-3 lg-mb-3 lg-fs-md lg-process-workspace__new-process-panel">{err}</div> : null}

      {/* Only on a DRAFT somebody has already taken, and only for somebody who
          may edit it. There is deliberately no AI affordance anywhere near a
          published version: the separation between drawing the map and deciding
          it is the council's procedure is the thing this module is built on. */}
      {canEdit ? <AiDraftPanel version={version} onReload={onReload} /> : null}

      {/* The wrapper is here so the export bar can find the live <svg>. The
          picture that leaves this product is the picture on this screen,
          serialised — never a second drawing of the same map. See the header of
          ProcessExport.tsx for why that is worth a wrapper div. */}
      <div ref={mapRef}>
        <ProcessDiagram
          title={`${version.process_code} ${version.process_name} v${version.version_no}`}
          lanes={version.lanes} steps={version.steps} transitions={version.transitions}
          onSelectStep={setSelected} selectedStepId={selected}
        />
      </div>
      <ProcessExportBar
        versionId={version.id}
        getSvg={() => mapRef.current?.querySelector('svg') ?? null}
        identity={{
          processCode: version.process_code, processName: version.process_name,
          versionNo: version.version_no, mapKind: version.map_kind,
          status: version.status, publishedOn: version.published_on,
          councilName: COUNCIL_NAME,
        }}
      />

      {canEdit ? (
        <Builder version={version} selected={selected} onSelect={setSelected} onReload={() => { onReload(); runCheck(); }} />
      ) : (
        <StepTable version={version} />
      )}
    </div>
  );
}

function StepTable({ version }: { version: any }) {
  const laneName = (id: string) => version.lanes.find((l: any) => l.id === id)?.name || 'Not in a lane';
  return (
    <table className="lg-table lg-mt-5" >
      <thead>
        <tr>
          <th className="lg-th--last">Ref</th>
          <th className="lg-th--last">Step</th>
          <th className="lg-th--last">Who</th>
          <th className="lg-th--last">Kind</th>
          <th className="lg-th--last lg-text-right" >Work</th>
          <th className="lg-th--last lg-text-right" >Elapsed</th>
        </tr>
      </thead>
      <tbody>
        {version.steps.map((s: any) => (
          <tr key={s.id}>
            <td className="lg-td">{s.ref || s.seq}</td>
            <td className="lg-td">
              <div className="lg-fw-600">{s.name}</div>
              {s.description ? <div className="lg-fs-sm lg-text-muted lg-mt-1">{s.description}</div> : null}
            </td>
            <td className="lg-td">{laneName(s.lane_id)}</td>
            <td className="lg-td">{s.kind}</td>
            <td className="lg-td lg-text-right" >{humanMinutes(s.work_minutes)}</td>
            <td className="lg-td lg-text-right" >{humanMinutes(s.elapsed_minutes)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const STEP_KINDS = ['start', 'task', 'decision', 'approval', 'wait', 'system', 'subprocess', 'end'];
const LANE_KINDS = ['role', 'position', 'org_unit', 'system', 'external', 'customer'];

function Builder({ version, selected, onSelect, onReload }: {
  version: any; selected: string | null; onSelect: (id: string | null) => void; onReload: () => void;
}) {
  const [err, setErr] = useState<string | null>(null);
  const fail = (e: any) => setErr(errText(e));
  const step = version.steps.find((s: any) => s.id === selected) || null;

  return (
    <div className="lg-mt-5 lg-pt-4 lg-process-workspace__builder-box">
      {err ? <div role="alert" className="lg-p-3 lg-mb-3 lg-fs-md lg-process-workspace__new-process-panel">{err}</div> : null}

      <div className="lg-grid lg-gap-5 lg-process-workspace__div-i3">
        <div>
          <div className="lg-group-head">Lanes</div>
          <LaneEditor version={version} onReload={onReload} onError={fail} />
        </div>
        <div>
          <div className="lg-group-head">Steps</div>
          <ol className="lg-p-0 lg-m-0 lg-process-workspace__builder-list">
            {version.steps.map((s: any, i: number) => (
              <li key={s.id} className={`lg-flex lg-items-center lg-gap-2 lg-process-workspace__builder-item ${(selected === s.id) ? 'lg-process-workspace__li-i6--v1a' : 'lg-process-workspace__li-i6--v1b'}`}>
                <button className="lg-btn--ghost lg-fs-sm lg-process-workspace__builder-button"
                        aria-label={`Move ${s.name} up`} disabled={i === 0}
                        onClick={() => proc.moveStep(version.id, s.id, 'up').then(onReload).catch(fail)}>↑</button>
                <button className="lg-btn--ghost lg-fs-sm lg-process-workspace__builder-button"
                        aria-label={`Move ${s.name} down`} disabled={i === version.steps.length - 1}
                        onClick={() => proc.moveStep(version.id, s.id, 'down').then(onReload).catch(fail)}>↓</button>
                <button className="lg-pointer lg-text-left lg-flex-1 lg-fs-base lg-process-workspace__builder-button-2"
                        onClick={() => onSelect(s.id)}>
                  <span className="lg-text-muted lg-mr-2">{s.ref || s.seq}</span>
                  <span className="lg-fw-600">{s.name}</span>
                  <span className="lg-text-muted lg-ml-2 lg-fs-sm">{s.kind}</span>
                </button>
                <button className="lg-btn--ghost lg-fs-sm lg-process-workspace__builder-button-3"
                        aria-label={`Delete ${s.name}`}
                        onClick={() => proc.deleteStep(version.id, s.id).then(() => { onSelect(null); onReload(); }).catch(fail)}>✕</button>
              </li>
            ))}
          </ol>
          <button className="lg-btn--ghost lg-mt-2" onClick={() => proc.saveStep(version.id, { name: 'New step', kind: 'task' })
                    .then((s) => { onSelect(s.id); onReload(); }).catch(fail)}>
            Add a step
          </button>
        </div>
      </div>

      {step ? <StepEditor version={version} step={step} onReload={onReload} onError={fail} /> : (
        <p className="lg-fs-md lg-text-muted lg-mt-4">
          Choose a step, in the diagram or in the list, to edit what happens in it.
        </p>
      )}
    </div>
  );
}

function LaneEditor({ version, onReload, onError }: { version: any; onReload: () => void; onError: (e: any) => void }) {
  const [adding, setAdding] = useState('');
  const laneForm = useDialogForm();
  return (
    <div>
      <ul className="lg-p-0 lg-m-0 lg-process-workspace__builder-list">
        {version.lanes.map((l: any) => (
          <li key={l.id} className="lg-flex lg-gap-2 lg-items-center lg-mb-2">
            <input className="lg-filter-input lg-flex-1" defaultValue={l.name} aria-label={`Lane name for ${l.name}`} onBlur={(e) => e.target.value !== l.name
                     && proc.saveLane(version.id, { ...l, id: l.id, name: e.target.value, sortOrder: l.sort_order }).then(onReload).catch(onError)} />
            <select className="lg-filter-input lg-process-workspace__w116" defaultValue={l.kind} aria-label={`Lane kind for ${l.name}`}
                    onChange={(e) => proc.saveLane(version.id, { ...l, id: l.id, kind: e.target.value, sortOrder: l.sort_order }).then(onReload).catch(onError)}>
              {LANE_KINDS.map((k) => <option key={k} value={k}>{k === 'org_unit' ? 'unit' : k}</option>)}
            </select>
            <button className="lg-btn--ghost lg-fs-sm lg-process-workspace__builder-button-3"
                    aria-label={`Delete lane ${l.name}`}
                    onClick={() => proc.deleteLane(version.id, l.id).then(onReload).catch(onError)}>✕</button>
          </li>
        ))}
      </ul>
      {/* These add-rows label their boxes by placeholder rather than by a
          `<label>`, so the required marker goes in the placeholder, which is the
          precedent the contributions rate and expense rows set. The accessible
          requirement is still on the control itself, from require(). */}
      {laneForm.banner}
      <div className="lg-flex lg-gap-2 lg-mt-2 lg-items-center">
        <input {...laneForm.require('lane', 'Lane name', adding)} className="lg-filter-input lg-flex-1" placeholder="Add a lane *" aria-label="New lane name" value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button {...laneForm.saveButton(() => { proc.saveLane(version.id, { name: adding.trim(), kind: 'role' })
          .then(() => { setAdding(''); onReload(); }).catch(onError); })} className="lg-btn--ghost">Add</button>
        {laneForm.whyDisabled}
      </div>
    </div>
  );
}

function StepEditor({ version, step, onReload, onError }: {
  version: any; step: any; onReload: () => void; onError: (e: any) => void;
}) {
  const [f, setF] = useState<any>(() => fromStep(step));
  useEffect(() => setF(fromStep(step)), [step.id]);

  function fromStep(s: any) {
    return {
      id: s.id, name: s.name, ref: s.ref || '', description: s.description || '', kind: s.kind,
      laneId: s.lane_id || '', workMinutes: s.work_minutes ?? '', elapsedMinutes: s.elapsed_minutes ?? '',
      isValueAdd: s.is_value_add, isRework: s.is_rework, isMandatory: s.is_mandatory,
      mandatoryBasis: s.mandatory_basis || '', approvalLimit: s.approval_limit ?? '',
      approvalBasis: s.approval_basis || '', systemName: s.system_name || '',
      entityCode: s.entity_code || '', instructions: s.instructions || '',
      riskNote: s.risk_note || '', controlNote: s.control_note || '',
    };
  }
  const save = (patch: any = {}) => {
    const body = { ...f, ...patch };
    proc.saveStep(version.id, {
      ...body,
      laneId: body.laneId || null,
      workMinutes: body.workMinutes === '' ? null : Number(body.workMinutes),
      elapsedMinutes: body.elapsedMinutes === '' ? null : Number(body.elapsedMinutes),
      approvalLimit: body.approvalLimit === '' ? null : Number(body.approvalLimit),
    }).then(onReload).catch(onError);
  };

  const outs = version.transitions.filter((t: any) => t.from_step_id === step.id);

  return (
    <div className="lg-mt-4 lg-p-4 lg-process-workspace__overview-card">
      <div className="lg-fs-base lg-fw-700 lg-mb-3">Step {step.ref || step.seq}</div>
      <div className="lg-grid lg-gap-3 lg-process-workspace__div-i7">
        <div>
          <label className="lg-label">Name</label>
          <input className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} onBlur={() => save()} />
        </div>
        <div>
          <label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind} onChange={(e) => { setF({ ...f, kind: e.target.value }); save({ kind: e.target.value }); }}>
            {STEP_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </div>
        <div>
          <label className="lg-label">Lane</label>
          <select className="lg-input" value={f.laneId} onChange={(e) => { setF({ ...f, laneId: e.target.value }); save({ laneId: e.target.value }); }}>
            <option value="">Not in a lane</option>
            {version.lanes.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
      </div>

      <label className="lg-label">What happens</label>
      <input className="lg-input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} onBlur={() => save()} />

      <div className="lg-grid lg-gap-3 lg-process-workspace__div-i8">
        <div>
          <label className="lg-label">Work (minutes)</label>
          <input className="lg-input" type="number" value={f.workMinutes}
                 onChange={(e) => setF({ ...f, workMinutes: e.target.value })} onBlur={() => save()} />
        </div>
        <div>
          <label className="lg-label">Elapsed (minutes)</label>
          <input className="lg-input" type="number" value={f.elapsedMinutes}
                 onChange={(e) => setF({ ...f, elapsedMinutes: e.target.value })} onBlur={() => save()} />
        </div>
        {f.kind === 'approval' ? (
          <>
            <div>
              <label className="lg-label">Approval up to</label>
              <input className="lg-input" type="number" value={f.approvalLimit}
                     onChange={(e) => setF({ ...f, approvalLimit: e.target.value })} onBlur={() => save()} />
            </div>
            <div>
              <label className="lg-label">Delegation basis</label>
              <input className="lg-input" value={f.approvalBasis}
                     onChange={(e) => setF({ ...f, approvalBasis: e.target.value })} onBlur={() => save()} />
            </div>
          </>
        ) : (
          <div className="lg-process-workspace__step-editor-box">
            <label className="lg-label">Register or system</label>
            <input className="lg-input" value={f.entityCode} placeholder="service_request"
                   onChange={(e) => setF({ ...f, entityCode: e.target.value })} onBlur={() => save()} />
          </div>
        )}
      </div>

      <div className="lg-flex lg-gap-5 lg-wrap lg-process-workspace__step-editor-box-2">
        <label className="lg-fs-md lg-inline-flex lg-gap-2 lg-items-center">
          <input type="checkbox" checked={!!f.isValueAdd}
                 onChange={(e) => { setF({ ...f, isValueAdd: e.target.checked }); save({ isValueAdd: e.target.checked }); }} />
          Adds value for the customer
        </label>
        <label className="lg-fs-md lg-inline-flex lg-gap-2 lg-items-center">
          <input type="checkbox" checked={!!f.isRework}
                 onChange={(e) => { setF({ ...f, isRework: e.target.checked }); save({ isRework: e.target.checked }); }} />
          This is rework
        </label>
        <label className="lg-fs-md lg-inline-flex lg-gap-2 lg-items-center">
          <input type="checkbox" checked={!!f.isMandatory}
                 onChange={(e) => { setF({ ...f, isMandatory: e.target.checked }); save({ isMandatory: e.target.checked }); }} />
          Required by law or policy
        </label>
      </div>
      {f.isMandatory ? (
        <>
          <label className="lg-label">What requires it</label>
          <input className="lg-input" value={f.mandatoryBasis} placeholder="EP&A Act s4.15"
                 onChange={(e) => setF({ ...f, mandatoryBasis: e.target.value })} onBlur={() => save()} />
        </>
      ) : null}

      <div className="lg-group-head">What follows this step</div>
      <ul className="lg-p-0 lg-process-workspace__step-editor-list">
        {outs.map((t: any) => {
          const to = version.steps.find((s: any) => s.id === t.to_step_id);
          return (
            <li key={t.id} className="lg-flex lg-gap-2 lg-items-center lg-mb-2">
              <span className="lg-fs-md lg-process-workspace__span-i9">{to ? `${to.ref || to.seq}. ${to.name}` : 'Unknown step'}</span>
              <input className="lg-filter-input lg-flex-1" defaultValue={t.condition_label || ''} placeholder="Condition, for a decision" aria-label="Condition on this branch" onBlur={(e) => proc.saveTransition(version.id, { fromStepId: t.from_step_id, toStepId: t.to_step_id, conditionLabel: e.target.value, isDefault: t.is_default, sortOrder: t.sort_order,
                     }).then(onReload).catch(onError)} />
              <button className="lg-btn--ghost lg-fs-sm lg-process-workspace__builder-button-3"
                      aria-label="Remove this branch"
                      onClick={() => proc.deleteTransition(version.id, t.id).then(onReload).catch(onError)}>✕</button>
            </li>
          );
        })}
      </ul>
      <select className="lg-filter-input lg-process-workspace__w300" value="" aria-label="Add a step after this one"
              onChange={(e) => e.target.value && proc.saveTransition(version.id, { fromStepId: step.id, toStepId: e.target.value })
                .then(onReload).catch(onError)}>
        <option value="">Add a step after this one…</option>
        {version.steps.filter((s: any) => s.id !== step.id && !outs.some((t: any) => t.to_step_id === s.id))
          .map((s: any) => <option key={s.id} value={s.id}>{s.ref || s.seq}. {s.name}</option>)}
      </select>

      <StepRecords version={version} step={step} onReload={onReload} onError={onError} />
    </div>
  );
}

const RECORD_ACTIONS = ['created', 'used', 'amended', 'destroyed'];

function StepRecords({ version, step, onReload, onError }: {
  version: any; step: any; onReload: () => void; onError: (e: any) => void;
}) {
  const [f, setF] = useState<any>({ recordName: '', action: 'created', classificationNumber: '', isEvidence: false });
  const recForm = useDialogForm();
  const mine = (version.records || []).filter((r: any) => r.step_id === step.id);
  return (
    <div className="lg-mt-2">
      <div className="lg-group-head">Records this step touches</div>
      {mine.length ? (
        <ul className="lg-p-0 lg-process-workspace__step-editor-list">
          {mine.map((r: any) => (
            <li key={r.id} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-1">
              <span className="lg-fw-600">{r.record_name}</span>
              <StatusChip label={r.action} tone="progress" />
              {r.classification_number ? <span className="lg-fs-sm lg-process-workspace__register-text-2">{r.classification_number}</span> : null}
              {r.is_evidence ? <StatusChip label="evidence" tone="good" /> : null}
              <button className="lg-btn--ghost lg-fs-sm lg-process-workspace__builder-button-3"
                      aria-label={`Remove ${r.record_name}`}
                      onClick={() => proc.deleteStepRecord(version.id, r.id).then(onReload).catch(onError)}>✕</button>
            </li>
          ))}
        </ul>
      ) : <p className="lg-fs-md lg-text-muted lg-process-workspace__step-records-para">Nothing recorded yet.</p>}

      <div className="lg-flex lg-gap-2 lg-wrap">
        <input {...recForm.require('recordName', 'Record name', f.recordName)} className="lg-filter-input lg-flex-2 lg-process-workspace__input-i10" placeholder="Record name *" aria-label="Record name"
               value={f.recordName} onChange={(e) => setF({ ...f, recordName: e.target.value })} />
        <select className="lg-filter-input lg-process-workspace__w110" value={f.action} aria-label="What the step does with it"
                onChange={(e) => setF({ ...f, action: e.target.value })}>
          {RECORD_ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <input className="lg-filter-input lg-process-workspace__w120" placeholder="450.09.03" aria-label="Classification number"
               value={f.classificationNumber} onChange={(e) => setF({ ...f, classificationNumber: e.target.value })} />
        <label className="lg-fs-md lg-inline-flex lg-gap-1 lg-items-center">
          <input type="checkbox" checked={f.isEvidence} onChange={(e) => setF({ ...f, isEvidence: e.target.checked })} />
          Evidence
        </label>
        <button {...recForm.saveButton(() => { proc.saveStepRecord(version.id, { ...f, stepId: step.id })
          .then(() => { setF({ recordName: '', action: 'created', classificationNumber: '', isEvidence: false }); onReload(); })
          .catch(onError); })} className="lg-btn--ghost">Add</button>
        {recForm.whyDisabled}
      </div>
      {recForm.banner}
    </div>
  );
}

/* ========================= PROCESS-LEVEL SUB-TABS ========================= */

function ProcessRecords({ p, version, canEdit }: { p: any; version: any; canEdit?: boolean }) {
  const [v, setV] = useState<any>(null);
  const reload = useCallback(() => {
    if (version) proc.version(version.id).then(setV).catch(() => setV(null));
  }, [version?.id]);
  useEffect(reload, [reload]);
  if (!v) return <div className="lg-text-muted">No version to read records from.</div>;
  const records = v.records || [];
  return (
    <div>
      <p className="lg-fs-md lg-text-muted lg-mt-0 lg-process-workspace__overview-text">
        Every record this process touches, and the class it is sentenced under. This is the answer to
        "what do we keep, and for how long" for the whole of {p.name}.
      </p>
      {/* Suggesting is offered on a DRAFT only, because accepting a suggestion
          writes a step record and a published version is not editable. */}
      {canEdit && v.state === 'draft' ? <AiRecordsPanel version={v} onReload={reload} /> : null}
      {!records.length ? <div className="lg-text-muted">No records have been mapped on this version.</div> : (
        <table className="lg-table">
          <thead><tr>
            <th className="lg-th--last">Step</th>
            <th className="lg-th--last">Record</th>
            <th className="lg-th--last">What happens to it</th>
            <th className="lg-th--last">Class</th>
            <th className="lg-th--last">Evidence</th>
          </tr></thead>
          <tbody>
            {records.map((r: any) => (
              <tr key={r.id}>
                <td className="lg-td">{r.step_ref}. {r.step_name}</td>
                <td className="lg-td lg-fw-600" >{r.record_name}</td>
                <td className="lg-td">{r.action}</td>
                <td className="lg-td lg-fs-md lg-process-workspace__register-text-2">{r.classification_number || ''}</td>
                <td className="lg-td">{r.is_evidence ? 'Yes' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const DEP_KINDS = ['system', 'person', 'supplier', 'site', 'data', 'equipment', 'other'];

function ProcessContinuity({ p, canEdit, onSaved }: { p: any; canEdit: boolean; onSaved: () => void }) {
  const [f, setF] = useState<any>({ kind: 'system', name: '', provider: '', isSinglePoint: false, alternative: '', toleranceHours: '' });
  const [err, setErr] = useState<string | null>(null);
  const depForm = useDialogForm();
  const [edit, setEdit] = useState(false);
  const [c, setC] = useState<any>({});

  const beginEdit = () => {
    setC({
      mtpdHours: p.mtpd_hours ?? '', rtoHours: p.rto_hours ?? '', rpoHours: p.rpo_hours ?? '',
      minimumStaff: p.minimum_staff ?? '', peakPeriod: p.peak_period || '', manualWorkaround: p.manual_workaround || '',
    });
    setEdit(true);
  };
  const saveC = () => {
    proc.update(p.id, {
      mtpdHours: c.mtpdHours === '' ? null : Number(c.mtpdHours),
      rtoHours: c.rtoHours === '' ? null : Number(c.rtoHours),
      rpoHours: c.rpoHours === '' ? null : Number(c.rpoHours),
      minimumStaff: c.minimumStaff === '' ? null : Number(c.minimumStaff),
      peakPeriod: c.peakPeriod, manualWorkaround: c.manualWorkaround,
    }).then(() => { setEdit(false); onSaved(); }).catch((e) => setErr(errText(e)));
  };

  return (
    <div>
      {err ? <div role="alert" className="lg-p-3 lg-mb-3 lg-fs-md lg-process-workspace__new-process-panel">{err}</div> : null}

      {edit ? (
        <div className="lg-p-4 lg-mb-4 lg-process-workspace__process-continuity-card">
          <div className="lg-grid lg-gap-3 lg-process-workspace__div-i8">
            <div><label className="lg-label">Tolerable outage (hrs)</label>
              <input className="lg-input" type="number" value={c.mtpdHours} onChange={(e) => setC({ ...c, mtpdHours: e.target.value })} /></div>
            <div><label className="lg-label">Recovery target (hrs)</label>
              <input className="lg-input" type="number" value={c.rtoHours} onChange={(e) => setC({ ...c, rtoHours: e.target.value })} /></div>
            <div><label className="lg-label">Data loss tolerance (hrs)</label>
              <input className="lg-input" type="number" value={c.rpoHours} onChange={(e) => setC({ ...c, rpoHours: e.target.value })} /></div>
            <div><label className="lg-label">Minimum staff</label>
              <input className="lg-input" type="number" value={c.minimumStaff} onChange={(e) => setC({ ...c, minimumStaff: e.target.value })} /></div>
          </div>
          <label className="lg-label">Peak period</label>
          <input className="lg-input" value={c.peakPeriod} placeholder="End of the rating quarter"
                 onChange={(e) => setC({ ...c, peakPeriod: e.target.value })} />
          <label className="lg-label">Manual workaround</label>
          <input className="lg-input" value={c.manualWorkaround} placeholder="What the council does if the systems are gone"
                 onChange={(e) => setC({ ...c, manualWorkaround: e.target.value })} />
          <div className="lg-flex lg-gap-2">
            <button className="lg-btn" onClick={saveC}>Save</button>
            <button className="lg-btn--ghost" onClick={() => setEdit(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="lg-grid lg-gap-3 lg-mb-4 lg-process-workspace__div-i12">
          <Field label="Tolerable outage">{p.mtpd_hours != null ? `${p.mtpd_hours} hours` : null}</Field>
          <Field label="Recovery target">{p.rto_hours != null ? `${p.rto_hours} hours` : null}</Field>
          <Field label="Data loss tolerance">{p.rpo_hours != null ? `${p.rpo_hours} hours` : null}</Field>
          <Field label="Minimum staff">{p.minimum_staff}</Field>
          <div className="lg-process-workspace__step-editor-box"><Field label="Peak period">{p.peak_period}</Field></div>
          <div className="lg-process-workspace__step-editor-box"><Field label="Manual workaround">{p.manual_workaround}</Field></div>
        </div>
      )}
      {canEdit && !edit ? <button className="lg-btn--ghost lg-mb-4" onClick={beginEdit}>Edit continuity</button> : null}

      <div className="lg-group-head">What this process depends on</div>
      <table className="lg-table">
        <thead><tr>
          <th className="lg-th--last">Kind</th>
          <th className="lg-th--last">Dependency</th>
          <th className="lg-th--last">Provider</th>
          <th className="lg-th--last">Single point of failure</th>
          <th className="lg-th--last">Alternative</th>
          <th className="lg-th--last lg-text-right" >Tolerance</th>
          {canEdit ? <th className="lg-th--last" /> : null}
        </tr></thead>
        <tbody>
          {p.dependencies.map((d: any) => (
            <tr key={d.id}>
              <td className="lg-td">{d.kind}</td>
              <td className="lg-td lg-fw-600" >{d.name}</td>
              <td className="lg-td">{d.provider}</td>
              <td className="lg-td">{d.is_single_point ? <StatusChip label="Yes" tone="bad" /> : ''}</td>
              <td className="lg-td">{d.alternative || <span className="lg-process-workspace__register-text">None recorded</span>}</td>
              <td className="lg-td lg-text-right" >{d.tolerance_hours != null ? `${d.tolerance_hours} hrs` : <span className="lg-text-muted">Not assessed</span>}</td>
              {canEdit ? (
                <td className="lg-td">
                  <button className="lg-btn--ghost lg-fs-sm lg-process-workspace__builder-button-3"
                          aria-label={`Remove ${d.name}`}
                          onClick={() => proc.deleteDependency(p.id, d.id).then(onSaved).catch((e) => setErr(errText(e)))}>✕</button>
                </td>
              ) : null}
            </tr>
          ))}
          {!p.dependencies.length ? <tr><td className="lg-td" colSpan={7}>Nothing recorded. For a critical process that is unlikely to be true.</td></tr> : null}
        </tbody>
      </table>

      {canEdit ? (
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap">
          <select className="lg-filter-input lg-process-workspace__w110" value={f.kind} aria-label="Dependency kind"
                  onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {DEP_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          <input {...depForm.require('name', 'What it depends on', f.name)} className="lg-filter-input lg-flex-2 lg-process-workspace__input-i13" placeholder="What it depends on *" aria-label="Dependency name"
                 value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input className="lg-filter-input lg-flex-1 lg-process-workspace__input-i14" placeholder="Provider" aria-label="Provider"
                 value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} />
          <input className="lg-filter-input lg-flex-1 lg-process-workspace__input-i14" placeholder="Alternative" aria-label="Alternative"
                 value={f.alternative} onChange={(e) => setF({ ...f, alternative: e.target.value })} />
          <input className="lg-filter-input lg-process-workspace__w100" type="number" placeholder="Hours" aria-label="Tolerance in hours"
                 value={f.toleranceHours} onChange={(e) => setF({ ...f, toleranceHours: e.target.value })} />
          <label className="lg-fs-md lg-inline-flex lg-gap-1 lg-items-center">
            <input type="checkbox" checked={f.isSinglePoint} onChange={(e) => setF({ ...f, isSinglePoint: e.target.checked })} />
            Single point of failure
          </label>
          <button {...depForm.saveButton(() => { proc.saveDependency(p.id, { ...f, toleranceHours: f.toleranceHours === '' ? null : Number(f.toleranceHours) })
            .then(() => { setF({ kind: 'system', name: '', provider: '', isSinglePoint: false, alternative: '', toleranceHours: '' }); onSaved(); })
            .catch((e) => setErr(errText(e))); })} className="lg-btn--ghost">Add</button>
          {depForm.whyDisabled}
        </div>
      ) : null}
      {depForm.banner}
    </div>
  );
}

function ProcessReviews({ p, canReview, onSaved }: { p: any; canReview: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState<any>(null);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const revForm = useDialogForm();
  const [err, setErr] = useState<string | null>(null);

  return (
    <div>
      {err ? <div role="alert" className="lg-fs-md lg-mb-3 lg-process-workspace__register-text">{err}</div> : null}
      {revForm.banner}
      {/* The bit that earns the module its keep. A review's findings sit in a
          text box and, in most councils, that is where they stay, because
          turning them into a redrawn map is an afternoon nobody has. This does
          the first cut of it - as a draft proposal, never as a decision. */}
      {canReview ? <AiFutureStatePanel processId={p.id} reviews={p.reviews || []} onReload={onSaved} /> : null}
      {canReview ? (
        creating ? (
          <div className="lg-flex lg-gap-2 lg-mb-4">
            <input {...revForm.require('title', 'What is being reviewed', title)} className="lg-filter-input lg-flex-1" placeholder="What is being reviewed *" aria-label="Review title" value={title} onChange={(e) => setTitle(e.target.value)} />
            <button {...revForm.saveButton(() => { proc.saveReview(p.id, { title }).then(() => { setTitle(''); setCreating(false); onSaved(); }).catch((e) => setErr(errText(e))); })} className="lg-btn">
              Start it
            </button>
            <button className="lg-btn--ghost" onClick={() => setCreating(false)}>Cancel</button>
            {revForm.whyDisabled}
          </div>
        ) : <button className="lg-btn--ghost lg-mb-4" onClick={() => setCreating(true)}>Start a service review</button>
      ) : null}

      {!p.reviews.length ? <div className="lg-text-muted">No reviews yet.</div> : (
        <table className="lg-table">
          <thead><tr>
            <th className="lg-th--last">Reference</th>
            <th className="lg-th--last">Review</th>
            <th className="lg-th--last">Status</th>
            <th className="lg-th--last">Lead</th>
            <th className="lg-th--last">Due</th>
          </tr></thead>
          <tbody>
            {p.reviews.map((r: any) => (
              <tr key={r.id} onClick={() => setOpen(r)} className="lg-pointer">
                <td className="lg-td">{r.code}</td>
                <td className="lg-td lg-fw-600" >{r.title}</td>
                <td className="lg-td">{r.status.replace('_', ' ')}</td>
                <td className="lg-td">{r.lead_position_title}</td>
                <td className="lg-td">{r.due_on ? fmtDate(r.due_on) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {open ? <ReviewDetail p={p} review={open} canReview={canReview} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); onSaved(); }} /> : null}
    </div>
  );
}

function ReviewDetail({ p, review, canReview, onClose, onSaved }: {
  p: any; review: any; canReview: boolean; onClose: () => void; onSaved: () => void;
}) {
  const [f, setF] = useState<any>({
    status: review.status, findings: review.findings || '', decisions: review.decisions || '',
    scope: review.scope || '', benefitNote: review.benefit_note || '',
    baselineVersionId: review.baseline_version_id || '', targetVersionId: review.target_version_id || '',
  });
  const [cmp, setCmp] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (f.baselineVersionId && f.targetVersionId) {
      proc.compare(f.baselineVersionId, f.targetVersionId).then(setCmp).catch(() => setCmp(null));
    } else setCmp(null);
  }, [f.baselineVersionId, f.targetVersionId]);

  return (
    <Drawer title={`${review.code}  ${review.title}`} onClose={onClose} width={1120}>
      <div className="lg-p-4">
        {err ? <div role="alert" className="lg-fs-md lg-mb-3 lg-process-workspace__register-text">{err}</div> : null}
        <div className="lg-grid lg-gap-3 lg-process-workspace__div-i16">
          <div>
            <label className="lg-label">Status</label>
            <select className="lg-input" value={f.status} disabled={!canReview}
                    onChange={(e) => setF({ ...f, status: e.target.value })}>
              {['planned', 'in_progress', 'complete', 'abandoned'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </select>
          </div>
          <div>
            <label className="lg-label">Current state (baseline)</label>
            <select className="lg-input" value={f.baselineVersionId} disabled={!canReview}
                    onChange={(e) => setF({ ...f, baselineVersionId: e.target.value })}>
              <option value="">Not chosen</option>
              {p.versions.map((v: any) => <option key={v.id} value={v.id}>v{v.version_no} {v.map_kind}</option>)}
            </select>
          </div>
          <div>
            <label className="lg-label">Future state (target)</label>
            <select className="lg-input" value={f.targetVersionId} disabled={!canReview}
                    onChange={(e) => setF({ ...f, targetVersionId: e.target.value })}>
              <option value="">Not chosen</option>
              {p.versions.map((v: any) => <option key={v.id} value={v.id}>v{v.version_no} {v.map_kind}</option>)}
            </select>
          </div>
        </div>

        {cmp ? <Comparison cmp={cmp} /> : (
          <p className="lg-fs-md lg-text-muted">
            Choose a current state and a future state to see what the change is worth. The figures are computed
            from the two maps, so they can always be traced back to a step that moved.
          </p>
        )}

        <label className="lg-label">Scope</label>
        <textarea className="lg-input lg-process-workspace__review-detail-textarea" value={f.scope} disabled={!canReview}
                  onChange={(e) => setF({ ...f, scope: e.target.value })} />
        <label className="lg-label">Findings</label>
        <textarea className="lg-input lg-process-workspace__review-detail-textarea-2" value={f.findings} disabled={!canReview}
                  onChange={(e) => setF({ ...f, findings: e.target.value })} />
        <label className="lg-label">Decisions, including what was decided against</label>
        <textarea className="lg-input lg-process-workspace__review-detail-textarea-3" value={f.decisions} disabled={!canReview}
                  onChange={(e) => setF({ ...f, decisions: e.target.value })} />
        <label className="lg-label">Benefit, in the council's words</label>
        <textarea className="lg-input lg-process-workspace__review-detail-textarea" value={f.benefitNote} disabled={!canReview}
                  onChange={(e) => setF({ ...f, benefitNote: e.target.value })} />

        {canReview ? (
          <div className="lg-flex lg-gap-2">
            <button className="lg-btn"
                    onClick={() => proc.saveReview(p.id, { ...f, id: review.id }).then(onSaved).catch((e) => setErr(errText(e)))}>
              Save review
            </button>
            <button className="lg-btn--ghost" onClick={onClose}>Close</button>
          </div>
        ) : null}
      </div>
    </Drawer>
  );
}

function Comparison({ cmp }: { cmp: any }) {
  const c = cmp.changes; const e = cmp.effect;
  const sign = (n: number) => n > 0 ? `+${n}` : String(n);
  const tone = (n: number) => n < 0 ? 'good' as const : n > 0 ? 'warn' as const : undefined;
  /* A saving is only a saving when the number is positive. These three tiles
     used to strip the sign with Math.abs and hard-code the colour green, so a
     future state that was SLOWER read as "10 hr saved per run" and
     "-50,000 hours a year", in green, on the same row as the amber tiles saying
     the map had gained a step, two handoffs and a rework loop. A review panel
     that flatters the change it is measuring is worse than no panel. */
  const saved = (n: number) => n >= 0;
  const savedTone = (n: number) => n > 0 ? 'good' as const : n < 0 ? 'bad' as const : undefined;
  const work = e.workMinutesSavedPerRun;
  const days = e.elapsedDaysSavedPerRun;
  const year = e.workHoursSavedPerYear;
  return (
    <div className="lg-p-4 lg-process-workspace__comparison-card">
      <KpiTiles items={[
        { label: 'Steps', value: sign(c.stepCount), severity: sev(tone(c.stepCount)) },
        { label: 'Handoffs', value: sign(c.handoffCount), severity: sev(tone(c.handoffCount)) },
        { label: 'Rework steps', value: sign(c.reworkCount), severity: sev(tone(c.reworkCount)) },
        { label: saved(work) ? 'Work saved per run' : 'Extra work per run',
          value: humanMinutes(Math.abs(work)) || '0', severity: sev(savedTone(work)) },
        { label: saved(days) ? 'Faster by' : 'Slower by',
          value: days ? `${Math.abs(days)} days` : '0', severity: sev(savedTone(days)) },
        year != null
          ? { label: `${saved(year) ? 'Hours saved' : 'Extra hours'} a year`,
              value: Math.abs(Number(year)).toLocaleString('en-AU'),
              context: `at ${Number(e.volumePerYear).toLocaleString('en-AU')} runs`,
              severity: sev(savedTone(year)) }
          : { label: 'Hours a year', value: 'Volume not recorded' },
      ]} />
      <div className="lg-grid lg-gap-5 lg-fs-md lg-process-workspace__div-i3">
        <div>
          <div className="lg-group-head">Steps removed</div>
          {cmp.stepsRemoved.length
            ? <ul className="lg-m-0 lg-pl-5 lg-process-workspace__overview-text">{cmp.stepsRemoved.map((s: any, i: number) => <li key={i}>{s.name}{s.is_rework ? ' (rework)' : ''}</li>)}</ul>
            : <span className="lg-text-muted">None</span>}
        </div>
        <div>
          <div className="lg-group-head">Steps added</div>
          {cmp.stepsAdded.length
            ? <ul className="lg-m-0 lg-pl-5 lg-process-workspace__overview-text">{cmp.stepsAdded.map((s: any, i: number) => <li key={i}>{s.name}</li>)}</ul>
            : <span className="lg-text-muted">None</span>}
        </div>
      </div>
    </div>
  );
}

function ProcessRuns({ p, published, canRun }: { p: any; published: any; canRun: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /* Capped at 500 like the whole-register tab, and ordered newest first, so on a
     process the council runs every day this tab was showing the last few weeks and
     the finished runs had gone. Counted for THIS process only, matching the read. */
  const [count, setCount] = useState<CountState<{ running: number }>>(null);
  const load = useCallback(() => {
    proc.runs({ processId: p.id }).then(setRows).catch((e) => setErr(errText(e)));
    proc.runsCount({ processId: p.id }).then(setCount).catch(() => setCount(countUnavailable()));
  }, [p.id]);
  useEffect(load, [load]);
  const read = countRead(count);

  return (
    <div>
      {err ? <div role="alert" className="lg-fs-md lg-mb-3 lg-process-workspace__register-text">{err}</div> : null}
      {canRun && published ? (
        <button className="lg-btn--ghost lg-mb-3" onClick={() => proc.startRun(p.id, {}).then((r) => { load(); setOpen(r.id); }).catch((e) => setErr(errText(e)))}>
          Start a run
        </button>
      ) : null}
      {!published ? <p className="lg-fs-md lg-text-muted">Nothing can run until a version is published.</p> : null}
      {/* The two figures rode on the count and were printed as EMPTY STRINGS when
          it did not answer, so the sentence read "All  runs of this process are
          counted, of which  are still live". `countRead` makes the choice
          explicit: the numbers when they are known, a sentence that does not
          pretend to have them when they are not. */}
      <CappedRegisterNotice shown={rows.length} count={count} noun="runs"
        advice={read
          ? <>All {read.total.toLocaleString('en-AU')} runs of this process are counted, of which {read.running.toLocaleString('en-AU')} are still live. These are the most recent, so a finished run from an earlier year is what is missing; it is still reachable from the record it ran against.</>
          : <>How many runs this process has had could not be read. These are the most recent, so a finished run from an earlier year is what is missing; it is still reachable from the record it ran against.</>} />
      <RunTable rows={rows} onOpen={setOpen} />
      {open ? <RunDetail id={open} canRun={canRun} onClose={() => { setOpen(null); load(); }} /> : null}
    </div>
  );
}

/* ============================ 3. WHOLE-REGISTER =========================== */

/* =============================================================================
 * SERVICE REVIEWS, ACROSS THE WHOLE REGISTER.
 *
 * ===================== WHY THIS SCREEN HAD NO WAY IN =========================
 *
 * A review belongs to a process: it names a current state, a future state and
 * what the council decided in between, so everything it does lives on the
 * process's own Reviews tab. This screen was built as the view ACROSS all of
 * them, and it was built as a view only — two tables, no row you could open and
 * no button. Starting a review was possible, but only by knowing to open the
 * register, find the process, and go to a tab.
 *
 * That is the shape of defect worth naming rather than quietly patching: a
 * screen named after a thing, that does not let you do the thing, is worse than
 * no screen. Somebody stands on it and concludes the feature is missing.
 *
 * So the rows open, and there is a way to start one from here. Neither adds a
 * second implementation: both hand off to the process's own Reviews tab, which
 * is still the one place a review is created and edited.
 * ===========================================================================*/
function Improvement({ onOpen, canReview }: { onOpen: (id: string, tab?: string) => void; canReview: boolean }) {
  const [health, setHealth] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [choices, setChoices] = useState<any[] | null>(null);
  useEffect(() => { proc.health().then(setHealth).catch((e) => setErr(errText(e))); }, []);
  /* The register, fetched only when somebody asks to start a review. A review
     has to be ON something and this screen does not otherwise need the list. */
  useEffect(() => {
    if (picking && choices === null) proc.list({}).then(setChoices).catch((e) => setErr(errText(e)));
  }, [picking, choices]);
  if (err) return <div role="alert" className="lg-p-4 lg-process-workspace__register-text">{err}</div>;
  if (!health) return <div className="lg-p-4">Loading…</div>;
  return (
    <div className="lg-p-4">
      {canReview ? (
        <div className="lg-mb-4">
          {!picking ? (
            <button className="lg-btn" onClick={() => setPicking(true)}>+ Start a service review</button>
          ) : (
            <div className="lg-p-3 lg-process-workspace__improvement-card">
              <div className="lg-fs-base lg-fw-700 lg-mb-1">Which process are you reviewing?</div>
              <p className="lg-fs-md lg-text-muted lg-process-workspace__improvement-para">
                A review is always of one process: it compares how the work is done now with how it should be done,
                so it opens on that process with its map beside it.
              </p>
              {choices === null ? <div className="lg-fs-md lg-text-muted">Loading the register…</div> : (
                <>
                  <select className="lg-input" aria-label="Choose the process to review" defaultValue=""
                          onChange={(e) => { if (e.target.value) { setPicking(false); onOpen(e.target.value, 'reviews'); } }}>
                    <option value="">Choose a process…</option>
                    {choices.map((c: any) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
                  </select>
                  {choices.length === 0 && (
                    <div className="lg-fs-md lg-mt-2 lg-process-workspace__improvement-text">
                      No processes have been mapped yet. A review needs something to review, so map the process first
                      under Process Register.
                    </div>
                  )}
                </>
              )}
              <button className="lg-btn--ghost lg-mt-3" onClick={() => setPicking(false)}>Cancel</button>
            </div>
          )}
        </div>
      ) : null}

      <div className="lg-group-head">Reviews in progress</div>
      {!health.openReviews.length ? (
        <p className="lg-text-muted lg-fs-md">
          No service reviews are open.{canReview ? ' Start one above.' : ''}
        </p>
      ) : (
        <table className="lg-table">
          <thead><tr>
            <th className="lg-th--last">Reference</th><th className="lg-th--last">Review</th>
            <th className="lg-th--last">Process</th><th className="lg-th--last">Status</th>
            <th className="lg-th--last">Due</th>
          </tr></thead>
          <tbody>
            {health.openReviews.map((r: any) => (
              /* Opens the process ON its Reviews tab. The review itself is
                 edited there and only there: a second editor on this screen
                 would be a second wording of the same six fields. */
              <tr key={r.id} onClick={() => onOpen(r.process_id, 'reviews')} className="lg-pointer">
                <td className="lg-td">{r.code}</td>
                <td className="lg-td lg-fw-600" >{r.title}</td>
                <td className="lg-td">{r.process_code} {r.process_name}</td>
                <td className="lg-td">{r.status.replace('_', ' ')}</td>
                <td className={`lg-td ${(r.overdue) ? 'lg-process-workspace__td-i18--v1a' : 'lg-process-workspace__td-i18--v1b'}`}>
                  {r.due_on ? fmtDate(r.due_on) : ''}{r.overdue ? ' (overdue)' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="lg-group-head lg-mt-6" >Maps that have gone stale</div>
      {!health.overdue.length ? <p className="lg-text-muted lg-fs-md">Nothing is overdue for review.</p> : (
        <table className="lg-table">
          <thead><tr>
            <th className="lg-th--last">Reference</th><th className="lg-th--last">Process</th>
            <th className="lg-th--last">Criticality</th><th className="lg-th--last">Owner</th>
            <th className="lg-th--last lg-text-right" >Days overdue</th>
          </tr></thead>
          <tbody>
            {health.overdue.map((r: any) => (
              <tr key={r.id} onClick={() => onOpen(r.id)} className="lg-pointer">
                <td className="lg-td">{r.code}</td>
                <td className="lg-td lg-fw-600" >{r.name}</td>
                <td className="lg-td"><Crit value={r.criticality} /></td>
                <td className="lg-td">{r.owner_position_title || <span className="lg-process-workspace__register-text">Nobody</span>}</td>
                <td className="lg-td lg-text-right lg-fw-700 lg-process-workspace__register-text">{r.days_overdue}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** How many unmapped classes the gap panel lists. It has always been a sample: a
 *  records manager works through these from the authority rather than from a web
 *  page. What it did not do was say so. */
const GAP_SAMPLE = 60;

function RecordsView() {
  const [rows, setRows] = useState<any[]>([]);
  const [gaps, setGaps] = useState<any[]>([]);
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [showGaps, setShowGaps] = useState(false);

  useEffect(() => { proc.records({ classification: filter }).then(setRows).catch((e) => setErr(errText(e))); }, [filter]);
  /* HOW BIG THE GAP REALLY IS.
     The heading below was `gaps.length` over a read that ends LIMIT 500, and this
     list is the one place in the module where the NUMBER IS THE ANSWER: a records
     manager reads it as the measure of how much of the council's retention
     authority is still unmapped, and decides from it whether the work is nearly
     done. A NSW functional retention authority runs to several thousand classes, so
     a council at the start of the exercise was shown 500 out of three thousand and
     read the gap as five times smaller than it is — the direction that makes it look
     finishable.
     `gapsErr` exists because this read had a bare `catch(() => setGaps([]))`, which
     drew "0 classes with no mapped process" over a read that never happened: the
     most reassuring possible answer, produced by a failure. */
  const [gapCount, setGapCount] = useState<CountState>(null);
  const [gapsErr, setGapsErr] = useState<string | null>(null);
  useEffect(() => {
    if (!showGaps) return;
    proc.recordGaps().then((r) => { setGaps(r); setGapsErr(null); }).catch((e) => { setGaps([]); setGapsErr(errText(e)); });
    proc.recordGapsCount().then(setGapCount).catch(() => setGapCount(countUnavailable()));
  }, [showGaps]);

  const grouped = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const r of rows) {
      const k = r.classification_number;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    }
    return [...m.entries()];
  }, [rows]);

  return (
    <div className="lg-p-4">
      <p className="lg-fs-md lg-text-muted lg-mt-0 lg-process-workspace__records-view-para">
        Read from the classification end. For a function or a class, which published processes create records
        under it, at which step, and how long the council has to keep what they make. This is the question a
        records manager is asked and a drawing tool cannot answer.
      </p>
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-4">
        <input className="lg-filter-input lg-process-workspace__w220" placeholder="Class number starts with" aria-label="Filter by class number"
               value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="lg-btn--ghost" onClick={() => setShowGaps(!showGaps)}>
          {showGaps ? 'Hide classes with no process' : 'Show classes with no process'}
        </button>
      </div>
      {err ? <div role="alert" className="lg-fs-md lg-process-workspace__register-text">{err}</div> : null}

      {showGaps ? (
        <div className="lg-p-3 lg-mb-4 lg-process-workspace__records-view-card">
          {/* THE FIGURE IS THE WHOLE GAP, COUNTED IN THE DATABASE. It read
              `gaps.length` over a list capped at 500. `—` rather than a nought when
              the count did not answer, because a nought here says the mapping is
              finished. */}
          <div className="lg-fw-700 lg-fs-base lg-mb-2 lg-process-workspace__overview-box-3" role="status">
            {gapsErr
              ? 'The unmapped classes could not be read, so no figure below is the council\u2019s.'
              : <>{countRead(gapCount) ? countRead(gapCount)!.total.toLocaleString('en-AU') : '\u2014'} classes with no mapped process</>}
          </div>
          {gapsErr ? <div role="alert" className="lg-fs-md lg-mb-2 lg-process-workspace__register-text">{gapsErr}</div> : null}
          <div className="lg-fs-md lg-mb-2 lg-process-workspace__records-view-box">
            A gap in the map, not in the authority. Some of these are classes the council genuinely does not use.
            {countFailed(gapCount) ? ' The total could not be read, so the classes listed below may not be all of them.' : ''}
          </div>
          <ul className="lg-m-0 lg-pl-5 lg-fs-md lg-process-workspace__records-view-list">
            {gaps.slice(0, GAP_SAMPLE).map((g) => <li key={g.number}><span className="lg-process-workspace__register-text-2">{g.number}</span> {g.name}</li>)}
          </ul>
          {/* The list below the figure has always been a sample of sixty. It is the
              right shape — a records manager works through these from the authority,
              not from a web page — but it has to say so, or sixty reads as the whole
              gap the moment the figure above it is ignored. */}
          {gaps.length > GAP_SAMPLE ? (
            <div className="lg-fs-md lg-mt-2 lg-process-workspace__records-view-box">
              The first {GAP_SAMPLE} are listed, in class order. Work through them from the authority itself; filter this
              screen by class number above to check one branch at a time.
            </div>
          ) : null}
        </div>
      ) : null}

      {!grouped.length ? <div className="lg-text-muted">No records have been mapped on a published process yet.</div> : grouped.map(([cls, items]) => (
        <div key={cls} className="lg-mb-5">
          <div className="lg-flex lg-gap-3 lg-items-baseline lg-mb-2">
            <span className="lg-fw-700 lg-fs-base lg-process-workspace__register-text-2">{cls}</span>
            <span className="lg-fs-base lg-fw-600">{items[0].class_name}</span>
            {items[0].retention_years != null ? (
              <StatusChip tone="progress" label={items[0].disposal_action === 'required_as_state_archive'
                ? 'State archive'
                : `Keep ${items[0].retention_years} years, then ${String(items[0].disposal_action || '').replace('_', ' ')}`} />
            ) : null}
          </div>
          <table className="lg-table">
            <tbody>
              {items.map((r: any) => (
                <tr key={r.step_id + r.record_name}>
                  <td className="lg-td lg-process-workspace__w260">{r.process_code} {r.process_name}</td>
                  <td className="lg-td lg-process-workspace__w70">{r.step_ref}</td>
                  <td className="lg-td">{r.step_name}</td>
                  <td className="lg-td lg-fw-600" >{r.record_name}</td>
                  <td className="lg-td lg-process-workspace__w90">{r.action}</td>
                  <td className="lg-td lg-process-workspace__w90">{r.is_evidence ? 'Evidence' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

function Continuity({ onOpen }: { onOpen: (id: string, tab?: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { proc.continuity().then(setD).catch((e) => setErr(errText(e))); }, []);
  if (err) return <div role="alert" className="lg-p-4 lg-process-workspace__register-text">{err}</div>;
  if (!d) return <div className="lg-p-4">Loading…</div>;

  return (
    <div className="lg-p-4">
      {d.findings.length ? (
        <div className="lg-p-3 lg-mb-5 lg-process-workspace__version-editor-card">
          <div className="lg-fw-700 lg-fs-base lg-mb-2 lg-process-workspace__register-text">
            {d.findings.length} thing{d.findings.length > 1 ? 's' : ''} worth an answer
          </div>
          <ul className="lg-m-0 lg-pl-5 lg-fs-md lg-process-workspace__continuity-list">
            {d.findings.map((f: any, i: number) => (
              <li key={i}>
                <button className="lg-p-0 lg-pointer lg-fs-md lg-text-left lg-process-workspace__continuity-button"
                        onClick={() => onOpen(f.processId)}>{f.message}</button>
              </li>
            ))}
          </ul>
        </div>
      ) : <p className="lg-text-muted lg-fs-md">Nothing outstanding on the continuity assessments.</p>}

      {d.sharedDependencies.length ? (
        <>
          <div className="lg-group-head">Depended on by more than one process</div>
          <p className="lg-fs-md lg-text-muted lg-mt-0 lg-process-workspace__continuity-para">
            The thing a continuity plan misses, because each process looks survivable on its own page.
          </p>
          <table className="lg-table lg-mb-6" >
            <thead><tr>
              <th className="lg-th--last">Dependency</th><th className="lg-th--last">Kind</th>
              <th className="lg-th--last lg-text-right" >Processes</th>
              <th className="lg-th--last lg-text-right" >Critical or high</th>
              <th className="lg-th--last">Which</th>
            </tr></thead>
            <tbody>
              {d.sharedDependencies.map((s: any) => (
                <tr key={s.name_key + s.kind}>
                  <td className="lg-td lg-fw-600" >
                    {s.name}{s.any_single_point ? ' ' : ''}
                    {s.any_single_point ? <StatusChip label="SPOF" tone="bad" /> : null}
                  </td>
                  <td className="lg-td">{s.kind}</td>
                  <td className="lg-td lg-text-right" >{s.process_count}</td>
                  <td className={`lg-td lg-text-right ${(s.critical_count > 0) ? 'lg-process-workspace__td-i19--v1a' : 'lg-process-workspace__td-i19--v1b'}`}>{s.critical_count}</td>
                  <td className="lg-td lg-fs-md" >{(s.process_codes || []).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}

      <div className="lg-group-head">Every process, most critical first</div>
      <table className="lg-table">
        <thead><tr>
          <th className="lg-th--last">Reference</th><th className="lg-th--last">Process</th>
          <th className="lg-th--last">Criticality</th>
          <th className="lg-th--last lg-text-right" >Tolerable outage</th>
          <th className="lg-th--last lg-text-right" >Recovery target</th>
          <th className="lg-th--last lg-text-right" >Single points</th>
          <th className="lg-th--last">Workaround</th>
        </tr></thead>
        <tbody>
          {d.processes.map((p: any) => (
            <tr key={p.id} onClick={() => onOpen(p.id)} className="lg-pointer">
              <td className="lg-td">{p.code}</td>
              <td className="lg-td lg-fw-600" >{p.name}</td>
              <td className="lg-td"><Crit value={p.criticality} /></td>
              <td className="lg-td lg-text-right" >{p.mtpd_hours != null ? `${p.mtpd_hours} hrs` : <span className="lg-text-muted">Not assessed</span>}</td>
              <td className="lg-td lg-text-right" >{p.rto_hours != null ? `${p.rto_hours} hrs` : ''}</td>
              <td className={`lg-td lg-text-right ${(Number(p.spof_count) > 0) ? 'lg-process-workspace__td-i20--v1a' : 'lg-process-workspace__td-i20--v1b'}`}>{p.spof_count}</td>
              <td className="lg-td lg-fs-md" >{p.manual_workaround || <span className="lg-text-muted">None recorded</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Delegations({ onOpen }: { onOpen: (id: string, tab?: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { proc.delegations().then(setRows).catch((e) => setErr(errText(e))); }, []);
  const bad = rows.filter((r) => r.verdict === 'short' || r.verdict === 'unassigned');
  /* The two tiles filter the table under them rather than stating a number
     somebody then has to find by eye down a list of every approval step on
     every published map. "Need attention" is the one that matters and it was
     the one you could not get to. */
  const [badOnly, setBadOnly] = useState(false);
  const shown = badOnly ? bad : rows;

  return (
    <div className="lg-p-4">
      <p className="lg-fs-md lg-text-muted lg-mt-0 lg-process-workspace__delegations-para">
        Every approval step on every published map, checked against the position's own delegation on the
        organisation chart. A shortfall here is not a fault in the map. It means the map is telling the truth
        about a process that is wrong, which is the whole reason for drawing one.
      </p>
      {err ? <div role="alert" className="lg-fs-md lg-process-workspace__register-text">{err}</div> : null}
      {!rows.length ? <div className="lg-text-muted">No approval steps on any published map.</div> : (
        <>
          <KpiTiles items={[
            { label: 'Approval steps', value: rows.length, onClick: () => setBadOnly(false) },
            { label: 'Need attention', value: bad.length, severity: bad.length ? 'crit' : 'good',
              onClick: () => setBadOnly(true) },
          ]} />
          {badOnly && (
            <div className="lg-hint lg-mb-3" >
              Showing the {bad.length} step(s) outside their delegation.{' '}
              <button type="button" className="lg-btn--ghost lg-process-workspace__builder-button" onClick={() => setBadOnly(false)}>
                Show every approval step
              </button>
            </div>
          )}
          <table className="lg-table">
            <thead><tr>
              <th className="lg-th--last">Process</th><th className="lg-th--last">Step</th>
              <th className="lg-th--last">Approver</th>
              <th className="lg-th--last lg-text-right" >Step needs</th>
              <th className="lg-th--last lg-text-right" >Position holds</th>
              <th className="lg-th--last">Verdict</th>
            </tr></thead>
            <tbody>
              {shown.map((r, i) => (
                <tr key={i} onClick={() => onOpen(r.process_id)} className="lg-pointer">
                  <td className="lg-td">{r.process_code} {r.process_name}</td>
                  <td className="lg-td">{r.step_ref}. {r.step_name}</td>
                  <td className="lg-td">{r.position_title || <span className="lg-process-workspace__register-text">Nobody named</span>}</td>
                  <td className="lg-td lg-text-right" >{fmtMoneyRounded(r.approval_limit)}</td>
                  <td className="lg-td lg-text-right" >{fmtMoneyRounded(r.purchase_limit)}</td>
                  <td className="lg-td">
                    {r.verdict === 'ok' ? <StatusChip label="Within delegation" tone="good" /> : null}
                    {r.verdict === 'short' ? <StatusChip label="Beyond delegation" tone="bad" /> : null}
                    {r.verdict === 'unassigned' ? <StatusChip label="No approver named" tone="bad" /> : null}
                    {r.verdict === 'no_limit_stated' ? <StatusChip label="No amount stated" tone="neutral" /> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

/* ================================== RUNS ================================== */

function RunTable({ rows, onOpen }: { rows: any[]; onOpen: (id: string) => void }) {
  if (!rows.length) return <div className="lg-text-muted lg-fs-md">Nothing running.</div>;
  return (
    <table className="lg-table">
      <thead><tr>
        <th className="lg-th--last">Reference</th><th className="lg-th--last">Process</th>
        <th className="lg-th--last">About</th><th className="lg-th--last">With</th>
        <th className="lg-th--last">Status</th>
        <th className="lg-th--last lg-text-right" >Progress</th>
      </tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} onClick={() => onOpen(r.id)} className="lg-pointer">
            <td className="lg-td">{r.code}</td>
            <td className="lg-td">{r.process_code} {r.process_name}</td>
            <td className="lg-td">{r.subject_label || ''}</td>
            <td className="lg-td">{r.active_step_names || ''}</td>
            <td className="lg-td">{r.status}</td>
            <td className="lg-td lg-text-right" >{r.completed_count} of {r.step_count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Runs({ canRun }: { canRun: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [late, setLate] = useState<any[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* The runs read stops at 500 and RunTable filters those in the browser. A run is
     created by the product rather than typed in by an officer, so this register grows
     faster than any other: every mapped process that starts against a request, an
     application or a customer is a row. This tab asks for status='running', so the
     count has to ask for the same status or the heading would be counting finished
     runs the table never had. */
  const [count, setCount] = useState<CountState<{ running: number }>>(null);
  const load = useCallback(() => {
    proc.runs({ status: 'running' }).then(setRows).catch((e) => setErr(errText(e)));
    proc.runsCount({ status: 'running' }).then(setCount).catch(() => setCount(countUnavailable()));
    proc.overdueRuns().then(setLate).catch(() => setLate([]));
  }, []);
  useEffect(load, [load]);

  return (
    <div className="lg-p-4">
      {err ? <div role="alert" className="lg-fs-md lg-mb-3 lg-process-workspace__register-text">{err}</div> : null}
      {late.length ? (
        <div className="lg-p-3 lg-mb-5 lg-process-workspace__version-editor-card">
          <div className="lg-fw-700 lg-fs-base lg-mb-2 lg-process-workspace__register-text">{late.length} step(s) past their time</div>
          <ul className="lg-m-0 lg-pl-5 lg-fs-md lg-process-workspace__continuity-list">
            {late.map((l, i) => (
              <li key={i}>
                <button className="lg-p-0 lg-pointer lg-fs-md lg-text-left lg-process-workspace__continuity-button"
                        onClick={() => setOpen(l.id)}>
                  {l.code} {l.process_name}: {l.step_ref}. {l.step_name}, {l.hours_late} hours late
                  {l.assigned_position_title ? `, with ${l.assigned_position_title}` : ''}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="lg-group-head">Running</div>
      <CappedRegisterNotice shown={rows.length} count={count} noun="runs"
        advice={<>Every run that is still live is counted above. To reach one particular run, open its process from the register and use its own <b>Runs</b> tab, which asks the database for that process alone. The overdue list above is separate and is not capped.</>} />
      <RunTable rows={rows} onOpen={setOpen} />
      {open ? <RunDetail id={open} canRun={canRun} onClose={() => { setOpen(null); load(); }} /> : null}
    </div>
  );
}

function RunDetail({ id, canRun, onClose }: { id: string; canRun: boolean; onClose: () => void }) {
  const [r, setR] = useState<any>(null);
  const [v, setV] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notes, setNotes] = useState('');

  const load = useCallback(() => {
    proc.run(id).then((run) => {
      setR(run);
      proc.version(run.version_id).then(setV).catch(() => setV(null));
    }).catch((e) => setErr(errText(e)));
  }, [id]);
  useEffect(load, [load]);

  if (err) return <Drawer title="Run" onClose={onClose}><div role="alert" className="lg-p-4 lg-process-workspace__register-text">{err}</div></Drawer>;
  if (!r) return <Drawer title="Run" onClose={onClose}><div className="lg-p-4">Loading…</div></Drawer>;

  const activeSteps = r.steps.filter((s: any) => s.status === 'active');
  const advance = (instanceStepId: string, transitionId?: string) => {
    proc.advanceRun(id, { instanceStepId, transitionId, notes: notes || undefined })
      .then(() => { setNotes(''); load(); }).catch((e) => setErr(errText(e)));
  };

  return (
    <Drawer title={`${r.code}  ${r.process_name}`} onClose={onClose} width={1120}>
      <div className="lg-p-4">
        <div className="lg-flex lg-gap-4 lg-mb-4 lg-wrap">
          <Field label="About">{r.subject_label || r.subject_entity}</Field>
          <Field label="Map version">v{r.version_no}</Field>
          <Field label="Started">{String(r.started_at).slice(0, 16).replace('T', ' ')}</Field>
          <Field label="Status">{r.status}</Field>
        </div>

        {v ? (
          <div className="lg-mb-5">
            <ProcessDiagram
              title={`${r.process_code} ${r.process_name} v${r.version_no}`}
              lanes={v.lanes} steps={v.steps} transitions={v.transitions}
              activeStepIds={activeSteps.map((s: any) => s.step_id)}
            />
          </div>
        ) : null}

        {canRun && r.status === 'running' && activeSteps.length ? (
          <div className="lg-p-4 lg-mb-4 lg-process-workspace__overview-card">
            <div className="lg-fs-base lg-fw-700 lg-mb-2">What is with someone now</div>
            {activeSteps.map((s: any) => {
              const choices = r.choices.filter((c: any) => c.from_step_id === s.step_id);
              return (
                <div key={s.id} className="lg-mb-3">
                  <div className="lg-fs-base lg-fw-600">{s.ref}. {s.name}</div>
                  {s.instructions ? <div className="lg-fs-md lg-text-muted lg-process-workspace__run-detail-box">{s.instructions}</div> : null}
                  <div className="lg-fs-md lg-text-muted lg-mb-2">
                    {s.lane_name}{s.due_at ? `, due ${String(s.due_at).slice(0, 16).replace('T', ' ')}` : ''}
                  </div>
                  <input className="lg-filter-input lg-mb-2" placeholder="Note (optional)" aria-label="Note on this step" value={notes} onChange={(e) => setNotes(e.target.value)} />
                  <div className="lg-flex lg-gap-2 lg-wrap">
                    {choices.length <= 1
                      ? <button className="lg-btn" onClick={() => advance(s.id, choices[0]?.transition_id)}>Done</button>
                      : choices.map((c: any) => (
                        <button key={c.transition_id} className="lg-btn--ghost" onClick={() => advance(s.id, c.transition_id)}>
                          {c.condition_label || `Go to ${c.to_name}`}
                        </button>
                      ))}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        <div className="lg-group-head">Every step</div>
        <table className="lg-table">
          <thead><tr>
            <th className="lg-th--last">Ref</th><th className="lg-th--last">Step</th>
            <th className="lg-th--last">Who</th><th className="lg-th--last">Status</th>
            <th className="lg-th--last">Outcome</th><th className="lg-th--last">Finished</th>
          </tr></thead>
          <tbody>
            {r.steps.map((s: any) => (
              <tr key={s.id}>
                <td className="lg-td">{s.ref}</td>
                <td className={`lg-td ${(s.status === 'active') ? 'lg-process-workspace__td-i21--v1a' : 'lg-process-workspace__td-i21--v1b'}`}>{s.name}</td>
                <td className="lg-td">{s.lane_name}</td>
                <td className="lg-td">
                  {s.status === 'active' ? <StatusChip label="With someone now" tone="good" /> : s.status}
                </td>
                <td className="lg-td">{s.outcome || ''}</td>
                <td className="lg-td">{s.completed_at ? String(s.completed_at).slice(0, 16).replace('T', ' ') : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Drawer>
  );
}

export default ProcessWorkspace;
