import { useEffect, useState } from 'react';
import { getToken } from './api';
import { BD, fmtDate, fmtDateTime, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useDialogForm, RequiredMark } from './Dialog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol } from './DataGrid';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { ScreenTabs, TabBadge, Lead } from './ScreenTabs';
import { Drawer } from './Drawer';
import { BreachesPanel } from './PrivacyBreaches';
import { RecordViewsReport } from './CrmScreens';
import { CollectionNotices } from './CrmScreens3';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';
import { GipaPanel } from './PropertyInfo';
import { PersonalInfoRequests } from './CouncilForms';

/* =============================================================================
 * Privacy & Erasure — the staff side of resident de-identification.
 *
 * WHY THIS SCREEN HAS ITS OWN TRANSPORT INSTEAD OF USING api.ts
 *
 * Every other screen goes through the shared client, which transparently CACHES
 * successful GETs and QUEUES mutations in an offline outbox to be replayed when
 * the connection comes back. Both behaviours are exactly right for a rates
 * receipt and exactly wrong here:
 *
 *   • A cached preview is a preview of the database as it was. Authorising an
 *     irreversible erasure against a stale picture of what will be destroyed is
 *     the specific failure this whole design exists to prevent.
 *   • An erasure replayed out of an outbox — at some unknown later time, after
 *     the officer has closed their laptop and gone home, against a database that
 *     has moved on — is not something anybody should be able to cause by
 *     pressing a button on a train.
 *
 * So the erasure endpoints talk to the API directly, live, or they fail and say
 * so. This is a small amount of duplicated plumbing bought deliberately.
 * ========================================================================== */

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

async function live(method: string, path: string, body?: any) {
  const r = await fetch(API_BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Council-Code': 'DEMO',
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const text = await r.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  if (!r.ok) throw new Error(json?.message || json?.error || `Request failed (${r.status})`);
  return json;
}

const TABS = [
  ['requests', 'Erasure Requests'],
  ['rules', 'Rules & Exemptions'],
  ['retention', 'Retention Review'],
  ['breaches', 'Information Breaches'],
  ['views', 'Who Viewed Records'],
  ['notices', 'Collection Notices'],
  ['gipa', 'Information Access (GIPA)'],
  ['personal', 'Personal Information Requests'],
] as const;

/* `STATUS_TONE` and `pill` were here: nine hand-paired background/foreground
 * colours for nine statuses, including a tenth amber (#816637), a blue of its
 * own for 'executing' and the brand tint for 'verified' — which is the one that
 * mattered, because a council that configures its brand to red would have had
 * "identity verified" drawn in it. They are StatusChip from ui.ts now, coloured
 * from the MEANING: 'assessed' and 'executing' were added to statusTone rather
 * than passed as colours here, so the words carry their meaning everywhere.
 *
 * Nothing about WHAT this screen shows changes. A status is not personal
 * information, and the resident's name is drawn by the column beside it exactly
 * as it was. */

const ACTION_WORDS: Record<string, string> = {
  clear: 'Removed', tombstone: 'Replaced with a marker', token: 'Replaced with a random value',
  redact: 'Destroyed', sweep: 'Name cut out of the text', delete: 'Row deleted', keep: 'Kept',
};

export function PrivacyWorkspace({ canAssess = false, canExecute = false, canHold = false, canBreach = false, canEditViews = false, canConfig = false }:
  { canAssess?: boolean; canExecute?: boolean; canHold?: boolean; canBreach?: boolean; canEditViews?: boolean; canConfig?: boolean }) {
  const [tab, setTab] = useState<string>('requests');
  const [rows, setRows] = useState<any[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  /* Was a private state on its own six-second setTimeout — the same six seconds
     the kit chose, hand-rolled. The kit's also clears itself on unmount, which
     matters on this screen: the confirmation of an erasure must not be able to
     outlive the screen it was about. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  /* A refused read clears the register as well as raising the message. The
     grid reload after an assessment or an execution is the dangerous one: left
     as it was, a failed reload showed the request list from BEFORE the action,
     so an erasure that had just been carried out still read as awaiting one. */
  const load = () => live('GET', '/api/privacy/erasure-requests')
    .then((r) => { setRows(r); setErr(null); })
    .catch((e) => { setRows([]); setErr(e.message); });
  /* The register returns 500 requests with live work sorted first, so what fell off
     the end was the executed history. That is the better half to lose, and it is
     still the half somebody comes to this screen for: a resident asking what
     happened to the request they made two years ago, or a privacy officer putting
     together the annual return. The count of OPEN requests comes back counted over
     the whole set, because it is the number that says whether anything is sitting
     past its statutory clock, and a figure taken from the visible 500 can only say
     things are calmer than they are. */
  const [count, setCount] = useState<CountState<{ open: number }>>(null);
  const loadCount = () => live('GET', '/api/privacy/erasure-requests/count').then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { if (tab === 'requests') { load(); loadCount(); } /* eslint-disable-next-line */ }, [tab]);
  const flash = (m: string) => { setFlash(m); setErr(null); };
  const read = countRead(count);
  /* The title bar gets a number only when that number can honestly be a TOTAL.
     It used to be `rows.length`, which on a register capped at 500 put the cap in
     the title bar as though it were the total; and when the count endpoint fails
     `rows.length` is the cap again, so in that case the bar carries no number at
     all rather than a plausible wrong one. */
  const titleCount = read
    ? (read.total > read.cap ? read.total : rows.length)
    : (isCapped(count, rows.length) ? undefined : rows.length);

  const cols: GridCol[] = [
    { key: 'requestNumber', label: 'Request', render: (r) => <b className="lg-text-brand">{r.requestNumber}</b> },
    { key: 'customerName', label: 'Resident', render: (r) => (
      <span>{r.customerName || '—'}{r.customerNumber ? <span className="lg-text-muted"> · {r.customerNumber}</span> : null}</span>) },
    { key: 'source', label: 'Raised by', render: (r) => (r.source === 'retention' ? 'Council (retention)' : 'The individual') },
    { key: 'status', label: 'Status', render: (r) => <StatusChip status={r.status} />, value: (r) => r.status },
    { key: 'assessedBy', label: 'Assessed by', render: (r) => r.assessedBy || '—' },
    { key: 'decidedBy', label: 'Decided by', render: (r) => r.decidedBy || '—' },
    { key: 'executedBy', label: 'Carried out by', render: (r) => r.executedBy || '—' },
    { key: 'createdAt', label: 'Received', render: (r) => fmtDate(r.createdAt), value: (r) => r.createdAt },
    { key: 'certificateNumber', label: 'Certificate', render: (r) => r.certificateNumber || '—' },
  ];

  const privacyPanel = (key: string) => {
    if (key === 'rules') return <RulesPanel />;
    if (key === 'breaches') return <BreachesPanel canRecord={canBreach} />;
    if (key === 'views') return <RecordViewsReport canEdit={canEditViews} />;
    if (key === 'notices') return <CollectionNotices canEdit={canEditViews} />;
    if (key === 'gipa') return <GipaPanel canEdit={canEditViews} canDecide={canAssess} canConfig={canConfig} />;
    if (key === 'personal') return <PersonalInfoRequests canEdit={canEditViews} canDecide={canAssess} canConfig={canConfig} />;
    if (key === 'retention') return <RetentionPanel onRaise={(id) => { setCreating(true); setOpen(null); sessionStorage.setItem('lg.erasure.customer', id); }} />;
    return (
      <>
        {isCapped(count, rows.length) && (
          <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-privacy-workspace__block">
            {/* Both ride on the count. "Still open" says whether anything is
                sitting past its statutory clock, so a nil read off a failed count
                is the one answer a privacy officer must not be handed. */}
            <span>Requests recorded: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
            <span>Still open: <b>{read ? read.open.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          </div>
        )}
        <CappedRegisterNotice shown={rows.length} count={count} noun="requests"
          advice={<>Live work is sorted first, so nothing awaiting a decision is hidden{read ? ' and the open figure above is counted across every request' : ''}. What is missing is completed history, and an erasure that was carried out is evidenced by its certificate rather than by this page. Do not tell a resident no request was ever recorded on the strength of a column filter here.</>} />
        <DataGrid
          gridId="erasure_requests" columns={cols} rows={rows} error={err}
          createLabel="Record a request" onCreate={() => setCreating(true)}
          actions={[{ label: 'Open', onClick: (r: any) => setOpen(r.id) }]}
          empty="No erasure requests have been recorded." />
      </>
    );
  };

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Privacy & Erasure', TABS.find(([k]) => k === tab)?.[1])}
        count={titleCount || undefined} />
      <div className="lg-p-5">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}

        <Lead>
          Under the <b>Privacy and Personal Information Protection Act 1998 (NSW)</b> the council must not keep personal
          information for longer than it needs it, and a resident may ask to be removed. An erasure here is a
          <b> de-identification, not a deletion</b>: the person is taken out of the records, and the transactions — receipts,
          the ledger, the rate record — stay. It cannot be undone.
        </Lead>

        {/* The shared tab strip rather than a pill row of plain buttons: three
            stops in the keyboard tab order instead of one, nothing announced as
            a tab set, and nothing remembered — on a screen where the retention
            review sends you off to raise a request and back. */}
        <ScreenTabs remember="privacy" value={tab} onChange={setTab}
          tabs={TABS.map(([k, l]) => ({ key: k, label: l, render: () => privacyPanel(k) }))} />
      </div>

      {creating && <CreateDrawer onClose={() => setCreating(false)} onDone={(id, num) => { setCreating(false); flash(`Request ${num} recorded.`); load(); loadCount(); setOpen(id); }} />}
      {open && <RequestDrawer id={open} canAssess={canAssess} canExecute={canExecute} canHold={canHold}
        onClose={() => setOpen(null)} onChanged={(m) => { flash(m); load(); loadCount(); }} />}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Rules — published so a refusal can be explained rather than just delivered.  */
/* -------------------------------------------------------------------------- */
function RulesPanel() {
  const [data, setData] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { live('GET', '/api/privacy/rules').then(setData).catch((e) => setErr(e.message)); }, []);
  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!data) return <div className="lg-text-muted">Loading…</div>;
  const group = (effect: string) => data.rules.filter((r: any) => r.effect === effect);
  const box = (r: any) => (
    <div key={r.code} className="lg-p-4 lg-mb-3 lg-privacy-workspace__rules-panel-card">
      <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap">
        <b className="lg-text-brand">{r.title}</b>
        <code className="lg-fs-xs lg-text-muted">{r.code}</code>
        {r.overridable
          ? <span className="lg-fs-xs lg-fw-700 lg-privacy-workspace__rules-panel-text">May be set aside with a written reason</span>
          : <span className="lg-fs-xs lg-fw-700 lg-text-danger lg-privacy-workspace__rules-panel-text-2">Cannot be set aside</span>}
      </div>
      <div className="lg-fs-md lg-mt-2 lg-privacy-workspace__rules-panel-text-3">{r.basis}</div>
      {r.remedy && <div className="lg-fs-md lg-mt-2 lg-text-muted"><b>What to do:</b> {r.remedy}</div>}
    </div>
  );
  /* FOUR GROUPS, FOUR TABS. Stacked, this panel measured 5,106px at a 900px
     viewport — five and three-quarter screens, the longest single panel in the
     staff app, and the exemptions at the bottom of it were the ones a privacy
     officer most often came for. They are four independent reference lists
     rather than a sequence, so nothing is lost by putting them side by side —
     and the count on each tab is what says where to look, which a stack of four
     headings could not. */
  const counts = {
    block: group('block').length,
    retain: group('retain').length,
    review: group('review').length,
    exempt: (data.exemptions || []).length,
  };
  return (
    <div className="lg-privacy-workspace__rules-panel-col">
      <ScreenTabs remember="privacy.rules" tabs={[
        {
          key: 'block', label: 'Stops an erasure', badge: <TabBadge n={counts.block} />,
          lead: 'A council cannot erase its way out of a legal obligation — and it must not refuse a valid request out of '
            + 'vagueness either. Every reason an erasure is stopped is named here, with the obligation behind it, so a '
            + 'refusal can be explained to the resident and to the Privacy Commissioner.',
          render: () => <>{group('block').map(box)}</>,
        },
        {
          key: 'retain', label: 'Survives an erasure', badge: <TabBadge n={counts.retain} />,
          lead: 'The record stays, and the erasure is still carried out around it. Each one names what is kept and why.',
          render: () => <>{group('retain').map(box)}</>,
        },
        {
          key: 'review', label: 'Needs a person to look', badge: <TabBadge n={counts.review} tone="warn"
            title="Decisions no system may make on its own" />,
          lead: 'Neither a block nor a clean erasure: a judgement somebody has to make and sign.',
          render: () => <>{group('review').map(box)}</>,
        },
        {
          key: 'exempt', label: 'Never swept', badge: <TabBadge n={counts.exempt} />,
          lead: 'The erasure cuts the person\'s name out of free text wherever it finds it. These are the places it '
            + 'deliberately does not look, because doing so would undo a decision the council has just explained to the '
            + 'resident.',
          render: () => (
            <>
              {(data.exemptions || []).map((x: any) => (
                <div key={x.entity} className="lg-mb-2 lg-privacy-workspace__rules-panel-box">
                  <code className="lg-fs-sm lg-text-brand lg-fw-700">{x.entity}</code>
                  <div className="lg-fs-md lg-mt-1 lg-privacy-workspace__rules-panel-text-3">{x.why}</div>
                </div>
              ))}
            </>
          ),
        },
      ]} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Retention — the other path: nobody asked, the council no longer needs it.    */
/* -------------------------------------------------------------------------- */
function RetentionPanel({ onRaise }: { onRaise: (customerId: string) => void }) {
  const [years, setYears] = useState(7);
  const [data, setData] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* The candidate list is dropped on a failure. Re-running with a different
     number of years and having the request refused used to leave the previous
     run's candidates under the error, still captioned with the OLD number of
     years — a list of people the council might de-identify is the last list
     that should be allowed to say something it no longer means. */
  const run = () => live('GET', `/api/privacy/retention/candidates?years=${years}`)
    .then((d) => { setData(d); setErr(null); })
    .catch((e) => { setData(null); setErr(e.message); });
  useEffect(() => { run(); /* eslint-disable-next-line */ }, []);
  return (
    <div className="lg-privacy-workspace__retention-panel-col">
      <Lead>
        A resident asking is one path. <b>"We no longer need this"</b> is the other, and it is the one the Act actually
        requires. These are records with no current property link, no balance owing, no open request and no activity for the
        period below. Nothing is erased from here: each candidate still becomes a request, is assessed against the same
        rules, is decided by one officer and carried out by another.
      </Lead>
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4">
        <div>
          <label className="lg-label">No activity for (years)</label>
          <input type="number" min={1} max={30} value={years} onChange={(e) => setYears(Number(e.target.value) || 7)} className="lg-input lg-privacy-workspace__retention-panel-input" />
        </div>
        <button className="lg-btn" onClick={run}>Find candidates</button>
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {data && (
        <>
          <div className="lg-p-4 lg-mb-4 lg-privacy-workspace__retention-panel-card">
            <b className="lg-fs-md">What the council still has to decide — this screen cannot decide it</b>
            <ul className="lg-p-0 lg-fs-md lg-privacy-workspace__retention-panel-list">
              {data.councilMustDecide.map((x: string, i: number) => <li key={i}>{x}</li>)}
            </ul>
          </div>
          <DataGrid gridId="retention_candidates" rows={data.candidates} error={err}
            columns={[
              { key: 'name', label: 'Resident', render: (r) => <b>{r.name}</b> },
              { key: 'customerNumber', label: 'Reference' },
              { key: 'updatedAt', label: 'Last changed', render: (r) => fmtDate(r.updatedAt), value: (r) => r.updatedAt },
              { key: 'lastRequest', label: 'Last request', render: (r) => fmtDate(r.lastRequest), value: (r) => r.lastRequest },
              { key: 'currentLinks', label: 'Current properties', align: 'right' },
            ]}
            actions={[{ label: 'Raise an erasure request', onClick: (r: any) => onRaise(r.id) }]}
            empty={`No records have been untouched for ${data.years} years.`} />
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Record a request                                                            */
/* -------------------------------------------------------------------------- */
function CreateDrawer({ onClose, onDone }: { onClose: () => void; onDone: (id: string, num: string) => void }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [picked, setPicked] = useState<any | null>(null);
  const [form, setForm] = useState<any>({ source: 'request', requesterRelation: 'self' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /* Named `req` because `form` here is the request being built. */
  const req = useDialogForm();

  useEffect(() => {
    const pre = sessionStorage.getItem('lg.erasure.customer');
    if (pre) { sessionStorage.removeItem('lg.erasure.customer'); setPicked({ id: pre, name: 'Selected from retention review' }); }
  }, []);
  useEffect(() => {
    if (picked || q.trim().length < 2) { setResults([]); return; }
    let alive = true;
    const t = setTimeout(() => {
      live('GET', `/api/customers/search/find?q=${encodeURIComponent(q.trim())}`)
        // DELIBERATE: a debounced typeahead. A failed search offers nothing
        // and the next keystroke asks again.
        .then((r) => { if (alive) setResults(r || []); }).catch(() => {});
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [q, picked]);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await live('POST', '/api/privacy/erasure-requests', { ...form, customerId: picked?.id });
      onDone(r.id, r.requestNumber);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Drawer title="Record an erasure request" onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {req.whyDisabled}
        <button {...req.saveButton(save, { busy })} className="lg-btn">Record request</button>
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {req.banner}
      {req.requiredLegend}
      <div className="lg-field">
        {/* Both asterisks on this drawer were decoration: the resident was
            enforced only by the button going dead, and "Who asked" was not
            enforced at all. The marker, the aria-required and the refusal agree
            now. The resident is the one that must not be got wrong — erasing the
            wrong person is the failure this whole screen exists to prevent. */}
        <label className="lg-label" htmlFor={req.id('resident')}>Which resident<RequiredMark /></label>
        {picked
          ? <div className="lg-flex lg-justify-between lg-items-center lg-privacy-workspace__create-drawer-box">
              <span><b>{picked.name}</b>{picked.customerNumber ? ` · ${picked.customerNumber}` : ''}</span>
              <button className="lg-btn--sm" onClick={() => { setPicked(null); setQ(''); }}>Change</button>
            </div>
          : <>
              <input {...req.require('resident', 'Which resident', picked?.id)} className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, reference, email or mobile" />
              {results.map((r) => (
                <div key={r.id} onClick={() => setPicked(r)} className="lg-pointer lg-fs-md lg-privacy-workspace__create-drawer-box-2">
                  <b>{r.name}</b> <span className="lg-text-muted">{r.customerNumber} · {r.email || r.mobile || ''}</span>
                </div>
              ))}
            </>}
      </div>
      <div className="lg-field">
        <label className="lg-label">Who raised it</label>
        <select className="lg-input" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })}>
          <option value="request">The individual (or their representative) asked</option>
          <option value="retention">The council — the information is no longer needed</option>
        </select>
      </div>
      {form.source === 'request' && <>
        <div className="lg-field">
          <label className="lg-label" htmlFor={req.id('requesterName')}>Who asked<RequiredMark /></label>
          <input {...req.require('requesterName', 'Who asked', form.requesterName)} className="lg-input" value={form.requesterName || ''} onChange={(e) => setForm({ ...form, requesterName: e.target.value })} />
          <div className="lg-hint">Recorded so the request can be verified later. It is <b>erased from this record</b> when the erasure completes.</div>
        </div>
        <div className="lg-field">
          <label className="lg-label">How to contact them about it</label>
          <input className="lg-input" value={form.requesterContact || ''} onChange={(e) => setForm({ ...form, requesterContact: e.target.value })} />
        </div>
        <div className="lg-field">
          <label className="lg-label">Their relationship to the record</label>
          <select className="lg-input" value={form.requesterRelation} onChange={(e) => setForm({ ...form, requesterRelation: e.target.value })}>
            <option value="self">Themselves</option>
            <option value="representative">Authorised representative</option>
            <option value="executor">Executor / next of kin</option>
            <option value="guardian">Guardian</option>
          </select>
        </div>
      </>}
      <div className="lg-field">
        <label className="lg-label">Why they are asking, in their words</label>
        <textarea className="lg-input lg-privacy-workspace__create-drawer-textarea" value={form.grounds || ''} onChange={(e) => setForm({ ...form, grounds: e.target.value })} />
      </div>
    </Drawer>
  );
}

/* -------------------------------------------------------------------------- */
/* The request itself — verify, assess, decide, execute, certify               */
/* -------------------------------------------------------------------------- */
function RequestDrawer({ id, canAssess, canExecute, canHold, onClose, onChanged }:
  { id: string; canAssess: boolean; canExecute: boolean; canHold: boolean; onClose: () => void; onChanged: (m: string) => void }) {
  const [r, setR] = useState<any | null>(null);
  const [preview, setPreview] = useState<any | null>(null);
  const [cert, setCert] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState('');

  const reload = async () => {
    try {
      const req = await live('GET', `/api/privacy/erasure-requests/${id}`);
      setR(req);
      if (req.status === 'completed') setCert(await live('GET', `/api/privacy/erasure-requests/${id}/certificate`));
      else if (req.customerId) setPreview(await live('GET', `/api/privacy/preview/${req.customerId}`));
    } catch (e: any) { setErr(e.message); }
  };
  useEffect(() => { reload(); /* eslint-disable-next-line */ }, [id]);

  const act = async (fn: () => Promise<any>, done: string) => {
    setBusy(true); setErr(null);
    try { await fn(); onChanged(done); await reload(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  if (!r) return <Drawer title="Erasure request" onClose={onClose}>{err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading…</div>}</Drawer>;

  const findings = (preview?.findings || r.findings || []) as any[];
  const blockers = findings.filter((f) => f.effect === 'block' && f.fired);
  const unresolved = blockers.filter((b) => !overrides[b.code] && !(r.overrides || []).some((o: any) => o.code === b.code));

  return (
    <Drawer title={`${r.requestNumber} · ${r.customerName || 'Resident'}`}
      subtitle={r.status === 'completed' ? `Certificate ${r.certificateNumber}` : `Status: ${r.status}`}
      width={860} onClose={onClose}>
      {err && <div className="lg-err" role="alert">{err}</div>}

      {/* ---- Where it is up to ------------------------------------------- */}
      <div className="lg-flex lg-wrap lg-gap-2 lg-mb-4">
        {[['Received', r.events?.[0]?.at], ['Identity verified', r.verifiedAt], ['Assessed', r.assessedAt],
          ['Decided', r.decidedAt], ['Carried out', r.executedAt]].map(([label, at]: any) => (
          <div key={label} className="lg-privacy-workspace__create-drawer-box lg-privacy-workspace__div-i1">
            <div className="lg-fs-xs lg-uppercase lg-text-muted lg-fw-700 lg-privacy-workspace__request-drawer-text">{label}</div>
            <div className="lg-fs-md">{at ? fmtDateTime(at) : <span className="lg-text-muted">—</span>}</div>
          </div>
        ))}
      </div>

      {r.legalHoldUntil && (
        <div className="lg-err lg-privacy-workspace__request-drawer-panel" role="alert">
          <b>Legal hold in force until {fmtDate(r.legalHoldUntil)}.</b> {r.legalHoldReason}
        </div>
      )}

      {/* ---- 1. Identity -------------------------------------------------- */}
      {r.status === 'draft' && canAssess && r.source === 'request' && (
        <Section title="1. Verify who is asking">
          <div className="lg-fs-md lg-text-muted lg-mb-2">
            Erasing the wrong person on the word of somebody who rang up is the failure that cannot be repaired.
          </div>
          <input className="lg-input" placeholder="How was the identity checked? (in person with photo ID, signed in to the resident app, …)"
            value={method} onChange={(e) => setMethod(e.target.value)} />
          <button className="lg-btn lg-mt-2" disabled={busy || method.trim().length < 3} onClick={() => act(() => live('POST', `/api/privacy/erasure-requests/${id}/verify`, { method }), 'Identity verified.')}>
            Record verification
          </button>
        </Section>
      )}

      {/* ---- 2. The rules ------------------------------------------------- */}
      {preview && (
        <Section title="2. What the rules say">
          {findings.filter((f) => f.fired).length === 0 && <div className="lg-text-muted lg-fs-md">Nothing stops this erasure and nothing has to be retained.</div>}
          {findings.filter((f) => f.fired).map((f) => (
            <div key={f.code} className={`lg-p-3 lg-mb-2 lg-privacy-workspace__request-drawer-block lg-privacy-workspace__div-i2 ${(f.effect === 'block') ? 'lg-privacy-workspace__div-i2--v1a' : 'lg-privacy-workspace__div-i2--v1b'}`} style={cssVars({ '--lg-privacy-workspace-i2-border': cssPx(`1px solid ${f.effect === 'block' ? 'var(--lg-red-200)' : BD}`) })}>
              <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
                <b className={`${(f.effect === 'block') ? 'lg-privacy-workspace__b-i3--v1a' : 'lg-privacy-workspace__b-i3--v1b'}`}>{f.title}</b>
                <code className="lg-fs-xs lg-text-muted">{f.code}</code>
                <span className="lg-fs-xs lg-fw-700 lg-text-muted">{f.effect === 'block' ? 'STOPS THE ERASURE' : f.effect === 'retain' ? 'SURVIVES' : 'NEEDS REVIEW'}</span>
              </div>
              <div className="lg-fs-md lg-mt-1">{f.detail}</div>
              <div className="lg-fs-sm lg-mt-1 lg-text-muted lg-privacy-workspace__rules-panel-text-3">{f.basis}</div>
              {f.remedy && <div className="lg-fs-sm lg-mt-1 lg-text-muted"><b>What to do:</b> {f.remedy}</div>}
              {f.effect === 'block' && f.overridable && canAssess && r.status !== 'completed' && (
                <div className="lg-mt-2">
                  <input className="lg-input" placeholder="Reason for setting this rule aside (recorded and printed on the certificate)"
                    value={overrides[f.code] || ''} onChange={(e) => setOverrides({ ...overrides, [f.code]: e.target.value })} />
                </div>
              )}
            </div>
          ))}
          {!preview.planIntegrity?.ok && (
            <div className="lg-err" role="alert">
              The erasure plan does not cover this database. Unclassified: {(preview.planIntegrity.unclassified || []).map((u: any) => `${u.table}.${u.column}`).join(', ') || '—'}.
              Missing columns: {(preview.planIntegrity.missingColumns || []).join(', ') || '—'}.
              {/* The second axis: personal information with no key back to the
                  resident register — a shadow copy of a whole register, a
                  separate identity matched only by an email address, a
                  polymorphic edge, or a row about a named person in a different
                  register entirely. Named here for the same reason as the line
                  above: the officer about to authorise an irreversible act has
                  to be told the plan has fallen behind the database. */}
              {(preview.planIntegrity.unregistered || []).length > 0 && (
                <> Holds personal information but is classified nowhere: {(preview.planIntegrity.unregistered || []).map((u: any) => `${u.entity} (${u.why})`).join('; ')}.</>
              )}
            </div>
          )}
          {preview.planIntegrity?.ok && (
            <div className="lg-fs-sm lg-text-muted lg-mt-2">
              Plan integrity: {preview.planIntegrity.catalogueTables} tables reference a resident and every one is classified;
              {' '}{preview.planIntegrity.censusTables} tables in the business schemas may hold personal information and every one is
              accounted for — in the erasure plan, or in the personal data register with the reason it needs no erasure.
            </div>
          )}
        </Section>
      )}

      {/* ---- 3. The preview ----------------------------------------------- */}
      {preview && r.status !== 'completed' && (
        <Section title="3. Exactly what will happen">
          <div className="lg-fs-md lg-text-muted lg-mb-2">
            Produced by the same code that carries the erasure out, so what you are reading and what will happen cannot
            drift apart. <b>{preview.rowsToChange}</b> rows across <b>{preview.tablesToChange}</b> tables will change.
            The record will read <code>{preview.tombstone}</code>.
          </div>
          <PlanTable rows={preview.willErase} />
          <div className="lg-group-head lg-mt-4" >What survives, and why</div>
          <PlanTable rows={preview.willKeep} keep />
        </Section>
      )}

      {/* ---- 4. Assess & decide ------------------------------------------- */}
      {canAssess && ['verified', 'assessed', 'draft'].includes(r.status) && (
        <Section title="4. Assess and decide">
          <button className="lg-btn--ghost" disabled={busy}
            onClick={() => act(() => live('POST', `/api/privacy/erasure-requests/${id}/assess`, {
              overrides: Object.entries(overrides).filter(([, v]) => v.trim()).map(([code, reason]) => ({ code, reason })),
              notes: reason || null,
            }), 'Assessment recorded.')}>
            Record the assessment
          </button>
          {r.status === 'assessed' && (
            <div className="lg-mt-3">
              <label className="lg-label">Decision reason (required to refuse)</label>
              <textarea className="lg-input lg-privacy-workspace__request-drawer-textarea" value={reason} onChange={(e) => setReason(e.target.value)} />
              <div className="lg-flex lg-gap-3 lg-mt-2">
                <button className="lg-btn" disabled={busy || unresolved.length > 0}
                  onClick={() => act(() => live('POST', `/api/privacy/erasure-requests/${id}/decide`, { decision: 'approve', reason }), 'Erasure approved.')}>
                  Approve the erasure
                </button>
                <button className="lg-btn--ghost lg-text-danger" disabled={busy} onClick={() => act(() => live('POST', `/api/privacy/erasure-requests/${id}/decide`, { decision: 'refuse', reason }), 'Request refused.')}>
                  Refuse, with reasons
                </button>
              </div>
              {unresolved.length > 0 && <div className="lg-hint lg-text-danger lg-mt-2" >
                Blocked by: {unresolved.map((b) => b.title).join('; ')}
              </div>}
            </div>
          )}
        </Section>
      )}

      {/* ---- 5. Execute ---------------------------------------------------- */}
      {r.status === 'approved' && (
        <Section title="5. Carry it out">
          <Lead tone="plain" className="lg-privacy-workspace__lead-i4">
            <b>This cannot be undone.</b> The values are overwritten in place. Nothing is copied anywhere first, and nothing
            in what remains can be used to work out what was destroyed.
            <div className="lg-mt-2 lg-text-muted lg-fs-md">
              The officer who approved an erasure may not carry it out — a second authorised officer has to run it.
              Approved by <b>{r.decidedBy || '—'}</b>.
            </div>
          </Lead>
          {canExecute
            ? <button className="lg-btn lg-mt-3 lg-privacy-workspace__request-drawer-btn" disabled={busy}
                onClick={() => act(() => live('POST', `/api/privacy/erasure-requests/${id}/execute`, {}), 'Erasure started — it runs in the background.')}>
                Carry out the erasure
              </button>
            : <div className="lg-hint lg-mt-3" >You do not hold the permission to carry out an erasure. Ask the officer who does.</div>}
        </Section>
      )}
      {r.status === 'executing' && (
        <Section title="5. Carry it out">
          <div className="lg-fs-md">The erasure is running in the background. <button className="lg-btn--sm" onClick={reload}>Refresh</button></div>
        </Section>
      )}
      {r.status === 'failed' && <div className="lg-err" role="alert"><b>The erasure failed and nothing was changed.</b> {r.error}</div>}

      {/* ---- 6. Certificate ------------------------------------------------ */}
      {cert && <CertificateView cert={cert} />}

      {/* ---- Legal hold ---------------------------------------------------- */}
      {canHold && r.status !== 'completed' && (
        <Section title="Legal hold">
          <LegalHold customerId={r.customerId} current={r.legalHoldUntil} reason={r.legalHoldReason}
            onDone={(m) => act(async () => {}, m)} onSaved={reload} />
        </Section>
      )}

      {/* ---- The account of what happened ---------------------------------- */}
      <Section title="Record of the request">
        <table className="lg-table">
          <tbody>
            {(r.events || []).map((e: any, i: number) => (
              <tr key={i}>
                <td className="lg-td lg-privacy-workspace__request-drawer-cell">{fmtDateTime(e.at)}</td>
                <td className="lg-td lg-privacy-workspace__request-drawer-cell-2">{e.actorName || 'System'}</td>
                <td className="lg-td"><b>{String(e.event).replace(/_/g, ' ')}</b>
                  {e.detail && Object.keys(e.detail).length > 0 &&
                    <div className="lg-fs-sm lg-text-muted">{JSON.stringify(e.detail)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </Drawer>
  );
}

function Section({ title, children }: { title: string; children: any }) {
  return (
    <div className="lg-mb-6">
      <div className="lg-group-head">{title}</div>
      {children}
    </div>
  );
}

function PlanTable({ rows, keep = false }: { rows: any[]; keep?: boolean }) {
  if (!rows?.length) return <div className="lg-text-muted lg-fs-md lg-italic">Nothing.</div>;
  return (
    <table className="lg-table">
      <thead><tr>
        <th className="lg-th--last">Record</th><th className="lg-th--last">What happens</th>
        <th className="lg-th--last lg-text-right" >Rows</th><th className="lg-th--last">Why</th>
      </tr></thead>
      <tbody>
        {rows.map((t) => (
          <tr key={`${t.entity}-${t.seq}`}>
            <td className="lg-td"><b>{t.label}</b><div className="lg-fs-xs lg-text-muted"><code>{t.entity}</code></div></td>
            <td className="lg-td">
              <span className={`lg-fw-600 ${(keep) ? 'lg-privacy-workspace__span-i5--v1a' : 'lg-privacy-workspace__span-i5--v1b'}`}>{ACTION_WORDS[t.action] || t.action}</span>
              {t.columns?.length ? <div className="lg-fs-xs lg-text-muted">{t.columns.join(', ')}</div> : null}
            </td>
            <td className="lg-td lg-text-right" >{t.rows}</td>
            <td className="lg-td lg-fs-md lg-privacy-workspace__rules-panel-text-3">{t.reason}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CertificateView({ cert }: { cert: any }) {
  return (
    <div className="lg-p-5 lg-mb-6 lg-privacy-workspace__certificate-view-box">
      <div className="lg-flex lg-justify-between lg-items-baseline lg-wrap lg-gap-2">
        <b className="lg-fs-xl lg-text-brand">Certificate of Erasure</b>
        <span className="lg-fs-md lg-text-muted">{cert.certificateNumber} · {fmtDateTime(cert.issuedAt)}</span>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1">{cert.council} — {cert.statute}</div>

      <div className="lg-group-head lg-mt-4" >The record</div>
      <div className="lg-fs-md">Council reference <b>{cert.subject.councilReference}</b>, request <b>{cert.request.reference}</b>.
        The record now reads <code>{cert.subject.recordNowReads}</code>.</div>
      <div className="lg-hint lg-mt-2" >{cert.subject.note}</div>

      <div className="lg-group-head lg-mt-4" >Who did what</div>
      <table className="lg-table"><tbody>
        <tr><td className="lg-td">Identity verified by</td><td className="lg-td">{cert.people.identityVerifiedBy || '—'} · {cert.people.verificationMethod || '—'}</td></tr>
        <tr><td className="lg-td">Assessed by</td><td className="lg-td">{cert.people.assessedBy || '—'}</td></tr>
        <tr><td className="lg-td">Approved by</td><td className="lg-td">{cert.people.approvedBy || '—'}</td></tr>
        <tr><td className="lg-td">Carried out by</td><td className="lg-td">{cert.people.carriedOutBy || '—'}</td></tr>
      </tbody></table>
      <div className="lg-hint lg-mt-1" >{cert.people.segregationOfDuties}</div>

      <div className="lg-group-head lg-mt-4" >Erased</div>
      <PlanTable rows={cert.erased.map((e: any, i: number) => ({ ...e, seq: i, label: e.record, entity: '' }))} />
      <div className="lg-group-head lg-mt-4" >Retained, and why</div>
      <PlanTable keep rows={cert.retained.map((e: any, i: number) => ({ ...e, seq: i, label: e.record, entity: e.rule || '', action: 'keep' }))} />

      <div className="lg-group-head lg-mt-4" >Verification</div>
      <div className="lg-fs-md lg-privacy-workspace__certificate-view-text">
        {cert.verification.identifiersSearched} identifiers were searched for again across{' '}
        {cert.verification.columnsScanned} columns in {cert.verification.tablesScanned} tables.{' '}
        {cert.verification.occurrencesRemaining.length === 0
          ? <b className="lg-privacy-workspace__certificate-view-bold">No occurrence remains anywhere outside the records the council is required to keep.</b>
          : <b className="lg-text-danger">{cert.verification.occurrencesRemaining.length} table(s) still contain a match — this needs investigating.</b>}
      </div>
      <div className="lg-hint lg-mt-2" >{cert.verification.statement}</div>
      {cert.verification.occurrencesRemainingInRetainedRecords.length > 0 && (
        <div className="lg-fs-md lg-mt-2">
          Still named, as the council has explained above:{' '}
          {cert.verification.occurrencesRemainingInRetainedRecords.map((x: any) => x.entity).join(', ')}.
        </div>
      )}

      <div className="lg-group-head lg-mt-4" >The limits of this certificate</div>
      <ul className="lg-p-0 lg-fs-md lg-privacy-workspace__certificate-view-list">
        {cert.limits.map((l: string, i: number) => <li key={i}>{l}</li>)}
      </ul>
      <div className="lg-hint lg-mt-3" >System build {cert.systemBuild}.</div>
    </div>
  );
}

function LegalHold({ customerId, current, reason, onDone, onSaved }:
  { customerId: string; current?: string | null; reason?: string | null; onDone: (m: string) => void; onSaved: () => void }) {
  const [until, setUntil] = useState(current ? String(current).slice(0, 10) : '');
  const [why, setWhy] = useState(reason || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const save = async (clear = false) => {
    setBusy(true); setErr(null);
    try {
      await live('PATCH', `/api/privacy/legal-hold/${customerId}`, clear ? { until: null } : { until, reason: why });
      onDone(clear ? 'Legal hold lifted.' : 'Legal hold recorded.'); onSaved();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-fs-md lg-text-muted lg-mb-2">
        A court order, subpoena, GIPA access application, or an Ombudsman or ICAC matter. It stops the erasure outright and
        cannot be set aside — destroying records that are the subject of a legal process is a separate offence.
      </div>
      <div className="lg-flex lg-gap-3 lg-items-end lg-wrap">
        <div><label className="lg-label" htmlFor={form.id('until')}>In force until<RequiredMark /></label>
          <DateInput {...form.require('until', 'In force until', until)} type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-privacy-workspace__dateinput-wrap-i7" value={until} onChange={(e) => setUntil(e.target.value)} /></div>
        <div className="lg-flex-1 lg-privacy-workspace__div-i6"><label className="lg-label">What the hold is for</label>
          <input className="lg-input" value={why} onChange={(e) => setWhy(e.target.value)} /></div>
        <button {...form.saveButton(() => save(false), { busy })} className="lg-btn">Record hold</button>
        {current && <button className="lg-btn--ghost" disabled={busy} onClick={() => save(true)}>Lift hold</button>}
        {form.whyDisabled}
      </div>
    </div>
  );
}
