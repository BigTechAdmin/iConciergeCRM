import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, useFlash, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Drawer } from './Drawer';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { CappedRegisterNotice, countUnavailable, type CountState } from './CappedRegisterNotice';
import './styles/screens/batch5.css';

/* Cost Allocation (Full Cost Attribution) — a modern, visual way to distribute
 * overhead / support-service costs out to the operating accounts that consume
 * them, by fixed percentages or a measured cost driver. */

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'groups', label: 'Allocation Groups' },
  { key: 'drivers', label: 'Cost Drivers' },
  { key: 'run', label: 'Run Allocation' },
  { key: 'history', label: 'History' },
];
const SPLIT_COLORS = ['var(--lg-teal-800)', 'var(--lg-teal-700-5)', 'var(--lg-orange-650-6)', 'var(--lg-blue-500-6)', 'var(--lg-magenta-500)', 'var(--lg-green-650)', 'var(--lg-teal-800)', 'var(--lg-orange-600-2)'];

export function CostAllocationWorkspace({ canEdit = true }: { canEdit?: boolean }) {
  const [tab, setTab] = useState('overview');
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 6-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-flash--mb14');
  const flash = (m: string) => { setFlash(m); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Cost Allocation')} />
      <div className="lg-flex lg-gap-1 lg-cost-allocation-workspace__box">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)} className={`lg-pointer lg-fs-base lg-fw-600 lg-nowrap lg-cost-allocation-workspace__btn ${(tab === t.key) ? 'lg-cost-allocation-workspace__button-i1--v1a' : 'lg-cost-allocation-workspace__button-i1--v1b'}`}>{t.label}</button>
        ))}
      </div>
      <div className="lg-p-5">
        {flashRegion}
        {tab === 'overview' && <Overview canEdit={canEdit} onGoRun={() => setTab('run')} onGoGroups={() => setTab('groups')} />}
        {tab === 'groups' && <Groups canEdit={canEdit} onChanged={flash} />}
        {tab === 'drivers' && <Drivers canEdit={canEdit} onChanged={flash} />}
        {tab === 'run' && <RunAllocation canEdit={canEdit} onPosted={flash} />}
        {tab === 'history' && <History />}
      </div>
    </div>
  );
}

// ---- Overview ---------------------------------------------------------------
function Overview({ canEdit, onGoRun, onGoGroups }: { canEdit: boolean; onGoRun: () => void; onGoGroups: () => void }) {
  const [groups, setGroups] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  /* Both swallowed, so a failed read drew "No allocation groups yet" and
     invited the officer to create a second copy of groups that already exist. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.caGroups().then((g) => { setGroups(g); setErr(null); }).catch((e: any) => { setGroups([]); setErr(e?.message || String(e)); });
    api.caRuns().then(setRuns).catch((e: any) => { setRuns([]); setErr(e?.message || String(e)); });
  }, []);
  const totalPool = groups.reduce((s, g) => s + Math.max(0, Number(g.poolBalance) || 0), 0);
  return (
    <div>
      <p className="lg-fs-base lg-mt-0 lg-cost-allocation-workspace__overview-para">Overhead and support-service costs (corporate overhead, IT, HR, plant &amp; labour on-costs) build up in a few indirect accounts. Cost allocation shares those out to the operating services that use them — so every function shows its <b>full</b> cost. Set up an allocation group, then run it to post the journal.</p>
      {err && <div className="lg-err" role="alert">The allocation groups could not be loaded, so nothing below is the council's set-up. {err}</div>}
      <div className="lg-grid lg-gap-4 lg-mb-5 lg-cost-allocation-workspace__div-i2">
        {/* Each card opens the groups screen, and the click was the only way to
            do it: a <div onClick> cannot be reached or operated from a keyboard
            (WCAG 2.1.1). A real button, styled flush so nothing changes. */}
        {/* THE NAME SAYS EVERYTHING THE CARD SAYS, IN THE ORDER IT IS PAINTED.
            It was "Manage the allocation group Corporate overhead" while the
            card read "Corporate overhead · by 100,000.00 · pooled, awaiting
            allocation · 5910", so the name dropped the basis, the pool balance
            and the source accounts. Someone driving the screen by voice says
            what is in front of them, and what is in front of them was not in
            the name (WCAG 2.5.3 Label in Name, Level A). The card's own lines
            come first now, in painted order, and the action follows them, which
            is the extra context 2.5.3 allows AFTER the visible text. */}
        {groups.map((g) => (
          <button key={g.id} type="button" onClick={onGoGroups} title="Manage allocation groups"
            aria-label={[g.name, g.basis === 'driver' ? `by ${g.driverName || 'driver'}` : 'by %', fmtMoney(g.poolBalance),
              g.poolBalance > 0 ? 'pooled, awaiting allocation' : 'pool is clear',
              (g.sources || []).map((s: any) => s.code).join(', '), 'manage this allocation group'].filter(Boolean).join(', ')}
            className="lg-text-left lg-p-4 lg-pointer lg-cost-allocation-workspace__overview-btn lg-lift-on-hover">
            <div className="lg-flex lg-justify-between lg-items-baseline">
              <div className="lg-fw-700 lg-text-ink">{g.name}</div>
              <span className="lg-fs-xs lg-fw-700 lg-text-brand lg-cost-allocation-workspace__overview-text">{g.basis === 'driver' ? `by ${g.driverName || 'driver'}` : 'by %'}</span>
            </div>
            <div className={`lg-fw-800 lg-cost-allocation-workspace__overview-box ${(g.poolBalance > 0) ? 'lg-cost-allocation-workspace__div-i3--v1a' : 'lg-cost-allocation-workspace__div-i3--v1b'}`}>{fmtMoney(g.poolBalance)}</div>
            <div className="lg-fs-md lg-text-muted">{g.poolBalance > 0 ? 'pooled, awaiting allocation' : 'pool is clear'} · {(g.sources || []).map((s: any) => s.code).join(', ')}</div>
          </button>
        ))}
        {!groups.length && !err && <div className="lg-text-muted">No allocation groups yet. <button className="lg-btn--sm" onClick={onGoGroups}>Create one</button></div>}
      </div>
      <div className="lg-flex lg-gap-4 lg-items-center lg-p-4 lg-cost-allocation-workspace__overview-box-2">
        <div><div className="lg-fs-sm lg-text-muted lg-uppercase lg-cost-allocation-workspace__overview-box-3">Total to allocate</div><div className="lg-fw-800 lg-text-brand lg-cost-allocation-workspace__overview-box-4">{fmtMoney(totalPool)}</div></div>
        <div className="lg-flex-1"/>
        {canEdit && <button className="lg-btn" disabled={totalPool <= 0} onClick={onGoRun}>Run allocation →</button>}
      </div>
      {runs.length > 0 && <div className="lg-mt-5">
        <div className="lg-group-head">Recent runs</div>
        {runs.slice(0, 5).map((r) => <div key={r.id} className="lg-flex lg-gap-3 lg-fs-base lg-cost-allocation-workspace__overview-box-5">
          <span className="lg-text-brand lg-fw-600">{r.runNumber}</span><span>{r.yearCode}{r.periodLabel ? ` · ${r.periodLabel}` : ''}</span><span className="lg-text-muted">{fmtDate(r.runDate)}</span><span className="lg-ml-auto lg-fw-600">{fmtMoney(r.totalAllocated)}</span></div>)}
      </div>}
    </div>
  );
}

// ---- Allocation groups ------------------------------------------------------
function Groups({ canEdit, onChanged }: { canEdit: boolean; onChanged: (m: string) => void }) {
  const [groups, setGroups] = useState<any[]>([]);
  const [edit, setEdit] = useState<'new' | any | null>(null);
  /* Swallowed, a failed load drew an empty groups list, which reads as a
     council that has set none up. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.caGroups().then((g) => { setGroups(g); setErr(null); }).catch((e: any) => { setGroups([]); setErr(e?.message || String(e)); });
  useEffect(() => { load(); }, []);
  return (
    <div>
      {err && <div className="lg-err" role="alert">The allocation groups could not be loaded, so none are listed below. {err}</div>}
      <div className="lg-flex lg-justify-between lg-mb-3">
        <div className="lg-fs-base lg-text-muted">Each group takes a source pool of overhead and splits it across destination accounts.</div>
        {canEdit && <button className="lg-btn" onClick={() => setEdit('new')}>+ New allocation group</button>}
      </div>
      <div className="lg-grid lg-gap-3">
        {/* Editing a group was `onClick` on a div: mouse-only (WCAG 2.1.1). A
            real button where it is editable, a plain card where it is not, so
            nothing that does nothing sits in the tab order. */}
        {groups.map((g) => {
          const Card: any = canEdit ? 'button' : 'div';
          return (
          <Card key={g.id} {...(canEdit ? { type: 'button', onClick: () => setEdit(g), 'aria-label': `Edit the allocation group ${g.name}` } : {})}
            className={`lg-cost-allocation-workspace__group-card ${canEdit ? 'lg-pointer' : 'lg-cost-allocation-workspace__group-card--static'}`}>
            <div className="lg-flex lg-items-center lg-gap-3">
              <div className="lg-fw-700 lg-text-ink">{g.name}</div>
              <span className="lg-fs-xs lg-fw-700 lg-text-brand lg-cost-allocation-workspace__overview-text">{g.basis === 'driver' ? `by ${g.driverName}` : 'by percentage'}</span>
              {!g.isActive && <span className="lg-fs-xs lg-cost-allocation-workspace__groups-text">inactive</span>}
              <span className={`lg-ml-auto lg-fw-700 ${(g.poolBalance > 0) ? 'lg-cost-allocation-workspace__span-i4--v1a' : 'lg-cost-allocation-workspace__span-i4--v1b'}`}>{fmtMoney(g.poolBalance)} in pool</span>
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              From <b>{(g.sources || []).map((s: any) => `${s.code} ${s.name}`).join(', ') || '—'}</b> → {g.basis === 'driver' ? `split by ${g.driverName}` : (g.targets || []).map((t: any) => `${t.code} (${t.percent}%)`).join(', ')}
              {g.allocationPercent < 100 ? ` · allocate ${g.allocationPercent}%` : ''}
            </div>
          </Card>
          );
        })}
        {!groups.length && !err && <div className="lg-text-muted">No allocation groups yet.</div>}
      </div>
      {edit && <GroupBuilder group={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); load(); onChanged(m); }} />}
    </div>
  );
}

function GroupBuilder({ group, onClose, onSaved }: { group: any | null; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const isEdit = !!group;
  const [accounts, setAccounts] = useState<any[]>([]);
  const [drivers, setDrivers] = useState<any[]>([]);
  const [name, setName] = useState(group?.name || '');
  const [basis, setBasis] = useState(group?.basis || 'percentage');
  const [driverId, setDriverId] = useState(group?.costDriverId || '');
  const [sources, setSources] = useState<string[]>((group?.sources || []).map((s: any) => s.accountId));
  const [targets, setTargets] = useState<Array<{ accountId: string; percent: string }>>((group?.targets || []).map((t: any) => ({ accountId: t.accountId, percent: String(t.percent) })));
  const [allocationPercent, setAllocationPercent] = useState(String(group?.allocationPercent ?? 100));
  const [recoveryAccountId, setRecoveryAccountId] = useState(group?.recoveryAccountId || '');
  const [isActive, setIsActive] = useState(group?.isActive !== false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  /* Retired drivers are kept out of the picker, which is what the driver
   * editor's Active tick promises. The one this group already uses stays in the
   * list even when it has been retired, so opening an old group to change its
   * percentages never quietly drops the basis it was built on. */
  /* Both swallowed, and both are the pickers this form is made of: without
     accounts there is no pool and no destination, and without drivers there is
     no basis to split on. An empty picker with no reason reads as a
     misconfigured council. */
  useEffect(() => {
    api.finAccounts().then((a) => setAccounts(a.filter((x: any) => x.accountType === 'expense' && x.parentCode)))
      .catch((e: any) => setError(`The expense accounts could not be loaded, so no source or destination can be chosen. ${e?.message || ''}`.trim()));
    api.caDrivers().then((ds) => setDrivers(ds.filter((d: any) => d.isActive !== false || d.id === group?.costDriverId)))
      .catch((e: any) => setError(`The cost drivers could not be loaded, so no driver basis can be chosen. ${e?.message || ''}`.trim()));
  }, [group?.costDriverId]);
  const accName = (id: string) => { const a = accounts.find((x) => x.id === id); return a ? `${a.code} · ${a.name}` : ''; };
  const totalPct = targets.reduce((s, t) => s + (Number(t.percent) || 0), 0);

  async function save() {
    setBusy(true); setError(null);
    try {
      await api.caSaveGroup({ id: group?.id, name, basis, costDriverId: basis === 'driver' ? driverId : null, sources: sources.map((accountId) => ({ accountId })), targets: basis === 'percentage' ? targets.filter((t) => t.accountId).map((t) => ({ accountId: t.accountId, percent: Number(t.percent) || 0 })) : [], allocationPercent: Number(allocationPercent) || 100, recoveryAccountId: recoveryAccountId || null, isActive });
      onSaved(isEdit ? 'Allocation group saved.' : 'Allocation group created.');
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  /* Delete is offered ONLY for a group nothing has been run from. `deleteBlockedBy`
   * comes down with the group and carries the server's own reason, so a group that
   * has produced a run shows that reason here instead of a button that would be
   * refused after the click. */
  async function remove() {
    if (!group) return;
    const answer = await ask({
      title: `Delete the allocation group "${group.name}"?`,
      consequence: `This removes the group itself, the ${sources.length} source account${sources.length === 1 ? '' : 's'} it draws from and its ${targets.length} destination split${targets.length === 1 ? '' : 's'}. The accounts themselves and everything posted to them are untouched.\n\nNo allocation has ever been run from this group, so nothing in the ledger refers to it. This cannot be undone.`,
      confirmLabel: 'Delete the group', danger: true,
    });
    if (answer === null) return;
    setBusy(true); setError(null);
    try { await api.caDeleteGroup(group.id); onSaved(`Allocation group "${group.name}" deleted.`); }
    catch (e: any) { setError(e.message || String(e)); setBusy(false); }
  }

  return (<>
    {/* `!name` was half of what made Save dead and said so nowhere. The other
        half — no source account picked — stays a disable: it is not a field that
        is empty, it is a list with nothing in it, and the picker below says so
        where the officer is looking. */}
    <Drawer width={640} onClose={onClose} title={isEdit ? `Edit — ${group.name}` : 'New allocation group'}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy: busy || !sources.length })} className="lg-btn">{busy ? 'Saving…' : 'Save group'}</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-field"><label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', name)} className="lg-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Corporate Overhead" /></div>

        <div className="lg-group-head">1 · Source pool — what overhead to distribute</div>
        <MultiAccountPicker accounts={accounts} selected={sources} onChange={setSources} placeholder="Add an overhead account…" />

        <div className="lg-group-head">2 · How to split it</div>
        <div className="lg-flex lg-gap-3 lg-mb-3">
          <button className={`${((basis === 'percentage')) ? 'lg-cost-allocation-workspace__button-i9--v1a' : 'lg-cost-allocation-workspace__button-i9--v1b'}`} onClick={() => setBasis('percentage')}>By fixed percentages</button>
          <button className={`${((basis === 'driver')) ? 'lg-cost-allocation-workspace__button-i10--v1a' : 'lg-cost-allocation-workspace__button-i10--v1b'}`} onClick={() => setBasis('driver')}>By a cost driver</button>
        </div>
        {basis === 'driver' ? (
          <div className="lg-field"><label className="lg-label">Cost driver (the measured basis)</label>
            <select className="lg-input" value={driverId} onChange={(e) => setDriverId(e.target.value)}>
              <option value="">— choose a driver —</option>{drivers.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.unitLabel})</option>)}
            </select>
            <div className="lg-hint">The split follows each account's recorded quantity for this driver (set them on the Cost Drivers tab).</div>
          </div>
        ) : (
          <div>
            {targets.map((t, i) => (
              <div key={i} className="lg-grid lg-gap-2 lg-mb-2 lg-items-end lg-cost-allocation-workspace__div-i5">
                <div><label className="lg-label">Destination account</label>
                  <select className="lg-input lg-mb-0" value={t.accountId} onChange={(e) => setTargets((ts) => ts.map((x, j) => j === i ? { ...x, accountId: e.target.value } : x))}>
                    <option value="">— choose —</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                  </select></div>
                <div><label className="lg-label">Percent</label><input className="lg-input lg-mb-0" type="number" value={t.percent} onChange={(e) => setTargets((ts) => ts.map((x, j) => j === i ? { ...x, percent: e.target.value } : x))} /></div>
                <button className="lg-btn--sm" aria-label={`Remove destination ${i + 1}`} onClick={() => setTargets((ts) => ts.filter((_, j) => j !== i))}><span aria-hidden="true">✕</span></button>
              </div>
            ))}
            <div className="lg-flex lg-gap-3 lg-items-center">
              <button className="lg-btn--ghost" onClick={() => setTargets((ts) => [...ts, { accountId: '', percent: '' }])}>＋ Add destination</button>
              <span className={`lg-fs-md ${(Math.abs(totalPct - 100) < 0.01) ? 'lg-cost-allocation-workspace__span-i6--v1a' : 'lg-cost-allocation-workspace__span-i6--v1b'}`}>Total: {totalPct}%{Math.abs(totalPct - 100) > 0.01 ? ' (will be scaled to 100%)' : ' ✓'}</span>
            </div>
          </div>
        )}

        <div className="lg-group-head">3 · Options</div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1"><label className="lg-label">Allocate how much of the pool?</label>
            <div className="lg-flex lg-items-center lg-gap-2"><input className="lg-input lg-mb-0 lg-cost-allocation-workspace__group-builder-input" type="number" value={allocationPercent} onChange={(e) => setAllocationPercent(e.target.value)} /><span>%</span></div></div>
          <div className="lg-field lg-flex-2"><label className="lg-label">Recovery account (optional)</label>
            <select className="lg-input" value={recoveryAccountId} onChange={(e) => setRecoveryAccountId(e.target.value)}>
              <option value="">Credit the source pool directly (nets to nil)</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </select>
            <div className="lg-hint">Choose a recovery/contra account to show overhead recovered separately, or leave blank to drain the pool itself.</div></div>
        </div>
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Active (included when you run allocations)</label>

        {isEdit && (
          <div className="lg-mt-6 lg-pt-4 lg-cost-allocation-workspace__group-builder-box">
            <div className="lg-group-head">Remove this group</div>
            {group.deleteBlockedBy
              ? <p className="lg-fs-md lg-text-muted lg-m-0 lg-cost-allocation-workspace__group-builder-para">{group.deleteBlockedBy}</p>
              : <>
                  <p className="lg-fs-md lg-text-muted lg-cost-allocation-workspace__group-builder-para-2">No allocation has been run from this group, so it can be deleted outright. Its source and destination account links go with it; the accounts themselves are untouched.</p>
                  <button className="lg-cost-allocation-workspace__danger-btn" disabled={busy} onClick={remove}>Delete this group</button>
                </>}
          </div>
        )}
      </div>
    </Drawer>
    {confirmNode}
  </>);
}

function MultiAccountPicker({ accounts, selected, onChange, placeholder }: { accounts: any[]; selected: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  const [pick, setPick] = useState('');
  const chosen = selected.map((id) => accounts.find((a) => a.id === id)).filter(Boolean);
  return (
    <div className="lg-mb-3">
      <div className="lg-flex lg-wrap lg-gap-2 lg-mb-2">
        {chosen.map((a: any) => <span key={a.id} className="lg-inline-flex lg-items-center lg-gap-2 lg-fs-md lg-cost-allocation-workspace__multi-account-picker-text">{a.code} · {a.name}<button aria-label={`Remove ${a.code} ${a.name}`} className="lg-pointer lg-cost-allocation-workspace__multi-account-picker-btn" onClick={() => onChange(selected.filter((x) => x !== a.id))}><span aria-hidden="true">✕</span></button></span>)}
      </div>
      <select aria-label={placeholder} className="lg-input" value={pick} onChange={(e) => { if (e.target.value && !selected.includes(e.target.value)) onChange([...selected, e.target.value]); setPick(''); }}>
        <option value="">{placeholder}</option>{accounts.filter((a) => !selected.includes(a.id)).map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
      </select>
    </div>
  );
}

// ---- Cost drivers -----------------------------------------------------------
function Drivers({ canEdit, onChanged }: { canEdit: boolean; onChanged: (m: string) => void }) {
  const [drivers, setDrivers] = useState<any[]>([]);
  const [values, setValues] = useState<any | null>(null);
  const [editing, setEditing] = useState<any | null>(null);
  /* Swallowed, a failed load drew an empty driver list. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.caDrivers().then((d) => { setDrivers(d); setErr(null); }).catch((e: any) => { setDrivers([]); setErr(e?.message || String(e)); });
  useEffect(() => { load(); }, []);
  return (
    <div>
      {err && <div className="lg-err" role="alert">The cost drivers could not be loaded, so none are listed below. {err}</div>}
      <div className="lg-flex lg-justify-between lg-mb-3">
        <div className="lg-fs-base lg-text-muted">A cost driver is a measured quantity that decides each account's share — headcount, number of PCs, floor area.</div>
        {canEdit && <button className="lg-btn" onClick={() => setEditing({ unitLabel: 'each', isActive: true })}>+ New driver</button>}
      </div>
      <div className="lg-grid lg-gap-3">
        {drivers.map((d) => (
          <div key={d.id} className="lg-flex lg-items-center lg-gap-3 lg-cost-allocation-workspace__drivers-box">
            <div><div className="lg-fw-700">{d.name}{d.isActive === false && <span className="lg-fs-xs lg-fw-600 lg-ml-2 lg-cost-allocation-workspace__groups-text">retired</span>}</div><div className="lg-fs-md lg-text-muted">measured in {d.unitLabel}{d.description ? ` · ${d.description}` : ''}</div></div>
            <div className="lg-ml-auto lg-flex lg-gap-2">
              <button className="lg-btn--sm" onClick={() => setValues(d)}>Quantities</button>
              {canEdit && <button className="lg-btn--sm" onClick={() => setEditing(d)}>Edit</button>}
            </div>
          </div>
        ))}
        {!drivers.length && <div className="lg-text-muted">No cost drivers yet.</div>}
      </div>
      {values && <DriverValues driver={values} canEdit={canEdit} onClose={() => setValues(null)} onSaved={(m) => { setValues(null); onChanged(m); }} />}
      {editing && <DriverEditor driver={editing.id ? editing : null} onClose={() => setEditing(null)} onSaved={(m) => { setEditing(null); load(); onChanged(m); }} />}
    </div>
  );
}

function DriverEditor({ driver, onClose, onSaved }: { driver: any | null; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [name, setName] = useState(driver?.name || '');
  const [unitLabel, setUnitLabel] = useState(driver?.unitLabel || 'each');
  const [description, setDescription] = useState(driver?.description || '');
  const [isActive, setIsActive] = useState(driver?.isActive !== false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  /* `isActive` was never sent, so `saveDriver`'s `dto.isActive !== false` read an
   * undefined as true and a driver could never be turned off from anywhere. It is
   * sent now, and it is the answer for a driver that has been used. */
  async function save() { setBusy(true); setError(null); try { await api.caSaveDriver({ id: driver?.id, name, unitLabel, description, isActive }); onSaved(isActive ? 'Driver saved.' : `Driver "${name}" saved and retired.`); } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); } }

  /* Delete is offered only for a driver no group uses and no quantity has been
   * recorded against, which is a driver keyed in error. A modelling register is
   * not a financial record, so that one is genuinely disposable. Everything else
   * shows the server's own reason here rather than a button that will be refused. */
  async function remove() {
    if (!driver) return;
    const answer = await ask({
      title: `Delete the cost driver "${driver.name}"?`,
      consequence: 'No allocation group splits by this driver and no account has a quantity recorded against it, so nothing refers to it. This cannot be undone.',
      confirmLabel: 'Delete the driver', danger: true,
    });
    if (answer === null) return;
    setBusy(true); setError(null);
    try { await api.caDeleteDriver(driver.id); onSaved(`Cost driver "${driver.name}" deleted.`); }
    catch (e: any) { setError(e.message || String(e)); setBusy(false); }
  }

  return (<>
    <Drawer width={480} onClose={onClose} title={driver ? 'Edit driver' : 'New cost driver'}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">Save</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-field"><label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', name)} className="lg-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Headcount" /></div>
        <div className="lg-field"><label className="lg-label">Unit</label><input className="lg-input" value={unitLabel} onChange={(e) => setUnitLabel(e.target.value)} placeholder="e.g. staff / PCs / m²" /></div>
        <div className="lg-field"><label className="lg-label">Description</label><input className="lg-input" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Active (offered when you build an allocation group)</label>
        <div className="lg-hint">A retired driver keeps every quantity recorded against it and stays readable on the groups and runs that used it. It is simply no longer offered when a new group is built.</div>

        {driver && (
          <div className="lg-mt-6 lg-pt-4 lg-cost-allocation-workspace__group-builder-box">
            <div className="lg-group-head">Remove this driver</div>
            {driver.deleteBlockedBy
              ? <p className="lg-fs-md lg-text-muted lg-m-0 lg-cost-allocation-workspace__group-builder-para">{driver.deleteBlockedBy}</p>
              : <>
                  <p className="lg-fs-md lg-text-muted lg-cost-allocation-workspace__group-builder-para-2">Nothing uses this driver and no quantities have been recorded against it, so it can be deleted outright.</p>
                  <button className="lg-cost-allocation-workspace__danger-btn" disabled={busy} onClick={remove}>Delete this driver</button>
                </>}
          </div>
        )}
      </div>
    </Drawer>
    {confirmNode}
  </>);
}

function DriverValues({ driver, canEdit, onClose, onSaved }: { driver: any; canEdit: boolean; onClose: () => void; onSaved: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  /* The load was swallowed and the SAVE was swallowed with `catch { }`, which
     is the worse of the two: a refused save still called onSaved and the drawer
     closed saying "Saved …", so the officer was told a figure was written that
     the server had rejected. The quantities decide how every overhead pool is
     split, so a wrong one is a wrong number on every function's full cost. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.caDriverValues(driver.id).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [driver.id]);
  const total = rows.reduce((s, r) => s + (edited[r.accountId] !== undefined ? Number(edited[r.accountId]) || 0 : Number(r.quantity) || 0), 0);
  async function save() {
    setBusy(true); setErr(null);
    try {
      const items = Object.entries(edited).map(([accountId, quantity]) => ({ accountId, quantity: Number(quantity) || 0 }));
      if (items.length) await api.caSaveDriverValues(driver.id, { items });
      onSaved(`Saved ${driver.name} quantities.`);
    } catch (e: any) { setErr(`Those quantities were NOT saved, so the allocation still splits on the old figures. ${e?.message || ''}`.trim()); }
    finally { setBusy(false); }
  }
  /* "Save quantities" below is LEFT DEAD DELIBERATELY while nothing has been
     changed: `edited` is "which quantities have been changed", so an empty one
     means nothing has been typed anywhere on the grid. It is not a required field
     — there is no single control to name or focus — and saving an unchanged grid
     would be a write with no content. */
  return (
    <Drawer width={560} onClose={onClose} title={`${driver.name} — quantities (${driver.unitLabel})`}
      footer={canEdit ? <><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" title="No quantity has been changed yet." disabled={busy || !Object.keys(edited).length} onClick={save}>Save quantities</button></> : <button className="lg-btn" onClick={onClose}>Close</button>}>
      <div className="lg-drawer-body">
        {err && <div className="lg-err" role="alert">{err}</div>}
        <p className="lg-hint lg-mt-0">Enter each account's {driver.name.toLowerCase()} — the allocation splits in proportion to these. Total: <b>{total} {driver.unitLabel}</b>.</p>
        <table className="lg-w-full lg-collapse lg-fs-base">
          <thead><tr><th className="lg-text-left lg-text-muted lg-cost-allocation-workspace__driver-values-head-cell">Account</th><th className="lg-text-right lg-text-muted lg-cost-allocation-workspace__driver-values-head-cell-2">Quantity</th><th className="lg-text-right lg-text-muted lg-cost-allocation-workspace__driver-values-head-cell-3">Share</th></tr></thead>
          <tbody>{rows.map((r) => { const q = edited[r.accountId] !== undefined ? Number(edited[r.accountId]) || 0 : Number(r.quantity) || 0; return (
            <tr key={r.accountId}><td className="lg-cost-allocation-workspace__driver-values-cell">{r.code} · {r.name}</td>
              <td className="lg-text-right lg-cost-allocation-workspace__driver-values-cell"><input className="lg-input lg-text-right lg-mb-0 lg-cost-allocation-workspace__driver-values-input" type="number" disabled={!canEdit} value={edited[r.accountId] ?? String(r.quantity)} onChange={(e) => setEdited((x) => ({ ...x, [r.accountId]: e.target.value }))} /></td>
              <td className="lg-text-right lg-text-muted lg-cost-allocation-workspace__driver-values-cell">{total ? `${Math.round((q / total) * 1000) / 10}%` : '—'}</td></tr>
          ); })}</tbody>
        </table>
      </div>
    </Drawer>
  );
}

// ---- Run allocation ---------------------------------------------------------
function RunAllocation({ canEdit, onPosted }: { canEdit: boolean; onPosted: (m: string) => void }) {
  const [preview, setPreview] = useState<any | null>(null);
  const [periodLabel, setPeriodLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* `.catch(() => setPreview(null))` left "Loading…" on the screen for ever,
     immediately before the one button in this module that posts a journal. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.caPreview().then((r) => { setPreview(r); setLoadErr(null); }).catch((e: any) => { setPreview(null); setLoadErr(e?.message || String(e)); });
  useEffect(() => { load(); }, []);
  async function run() { setBusy(true); setError(null); try { const r = await api.caRun({ periodLabel: periodLabel || undefined }); onPosted(`Posted allocation ${r.runNumber} — ${fmtMoney(r.totalAllocated)} across ${r.groups} group(s), journal ${r.journalNumber}.`); load(); } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); } }
  if (!preview) return loadErr
    ? <div className="lg-err" role="alert">The allocation preview could not be produced, so nothing here shows what would be posted. {loadErr}</div>
    : <div className="lg-text-muted">Loading…</div>;
  const anything = preview.totalToAllocate > 0;
  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      <p className="lg-fs-base lg-mt-0 lg-cost-allocation-workspace__run-allocation-para">This is a preview of how the current overhead pools will be split. Nothing is posted until you press <b>Post allocation</b>, which creates one balanced GL journal.</p>
      {preview.groups.map((g: any) => (
        <div key={g.groupId} className="lg-p-5 lg-mb-4 lg-cost-allocation-workspace__run-allocation-box">
          <div className="lg-flex lg-items-baseline lg-gap-3 lg-mb-3">
            <div className="lg-fw-700 lg-fs-lg">{g.name}</div>
            <span className="lg-fs-sm lg-text-muted">{g.basis === 'driver' ? `split by ${g.driverName}` : 'split by percentage'}{g.allocationPercent < 100 ? ` · ${g.allocationPercent}% of pool` : ''}</span>
            <span className="lg-ml-auto lg-fw-800 lg-text-brand lg-fs-xl">{fmtMoney(g.pool)}</span>
          </div>
          {/* split bar */}
          <div className="lg-flex lg-mb-3 lg-cost-allocation-workspace__run-allocation-box-2">
            {g.lines.map((l: any, i: number) => <div key={l.accountId} title={`${l.name}: ${fmtMoney(l.amount)}`} className="lg-cost-allocation-workspace__div-i7" style={cssVars({ '--lg-cost-allocation-workspace-i7-width': cssPx(`${(l.share * 100).toFixed(2)}%`), '--lg-cost-allocation-workspace-i7-background': cssPx(SPLIT_COLORS[i % SPLIT_COLORS.length]) })} />)}
          </div>
          <table className="lg-w-full lg-collapse lg-fs-base">
            <tbody>{g.lines.map((l: any, i: number) => (
              <tr key={l.accountId}><td className="lg-cost-allocation-workspace__driver-values-cell"><span className="lg-inline-block lg-mr-2 lg-cost-allocation-workspace__run-allocation-text lg-cost-allocation-workspace__span-i8" style={cssVars({ '--lg-cost-allocation-workspace-i8-background': cssPx(SPLIT_COLORS[i % SPLIT_COLORS.length]) })} />{l.code} · {l.name}</td>
                <td className="lg-text-right lg-text-muted lg-cost-allocation-workspace__driver-values-cell">{g.basis === 'driver' ? `${l.weight} ${''}` : `${l.weight}%`}</td>
                <td className="lg-text-right lg-cost-allocation-workspace__driver-values-cell">{(l.share * 100).toFixed(1)}%</td>
                <td className="lg-text-right lg-fw-600 lg-cost-allocation-workspace__driver-values-cell">{fmtMoney(l.amount)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ))}
      {!anything && <div className="lg-text-muted lg-p-5 lg-text-center">The pools are empty — nothing to allocate right now.</div>}
      {anything && (
        <div className="lg-flex lg-gap-3 lg-items-end lg-p-4 lg-cost-allocation-workspace__overview-box-2">
          <div><label className="lg-label">Period label (optional)</label><input className="lg-input lg-mb-0 lg-cost-allocation-workspace__run-allocation-input" value={periodLabel} onChange={(e) => setPeriodLabel(e.target.value)} placeholder="e.g. June / Q4" /></div>
          <div className="lg-flex-1"><div className="lg-fs-sm lg-text-muted">Total to post</div><div className="lg-fs-2xl lg-fw-800 lg-text-brand">{fmtMoney(preview.totalToAllocate)}</div></div>
          {canEdit && <button className="lg-btn" disabled={busy} onClick={run}>{busy ? 'Posting…' : 'Post allocation'}</button>}
        </div>
      )}
    </div>
  );
}

// ---- History ----------------------------------------------------------------
function History() {
  const [runs, setRuns] = useState<any[]>([]);
  const [detail, setDetail] = useState<any | null>(null);
  /* Swallowed, so "No allocation runs yet." appeared over a history that could
     not be read, on the record of journals already posted to the ledger. */
  const [err, setErr] = useState<string | null>(null);
  const openDetail = (id: string) => api.caRunDetail(id).then((d) => { setDetail(d); setErr(null); }).catch((e: any) => setErr(`That run could not be opened. ${e?.message || ''}`.trim()));
  /* HOW MANY RUNS THERE REALLY ARE.
     The read returns the newest 200 and nothing below it filters or pages, so this
     table simply stops. Two hundred is sixteen years of monthly allocations, which
     sounds like plenty right up until it is a council in year seventeen looking for
     the run that explains an allocation somebody is querying in an old set of
     accounts — and newest-first means the run they want is precisely the one off
     the end. Every one of these has a general ledger journal behind it, so this is
     the audited record of how overhead was spread, not a convenience list.
     `countUnavailable()` in the catch, never null: null reads as "not asked yet"
     and takes the notice off the screen. See CappedRegisterNotice.tsx. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => {
    api.caRuns().then((r) => { setRuns(r); setErr(null); }).catch((e: any) => { setRuns([]); setErr(e?.message || String(e)); });
    api.caRunsCount().then(setCount).catch(() => setCount(countUnavailable()));
  }, []);
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {/* `filters="none"`: a plain table with no column-filter row, so the grid
          wording would be advice about a control that is not on the screen. */}
      <CappedRegisterNotice shown={runs.length} count={count} noun="runs" filters="none"
        advice={<>An older run is still reachable from the general ledger: find its journal in Finance and open the allocation from there. Nothing has been lost from the ledger, only from this list.</>} />
      <table className="lg-w-full lg-collapse lg-fs-base">
        <thead><tr><th className="lg-cost-allocation-workspace__hcell">Run</th><th className="lg-cost-allocation-workspace__hcell">Year</th><th className="lg-cost-allocation-workspace__hcell">Period</th><th className="lg-cost-allocation-workspace__hcell">Date</th><th className="lg-cost-allocation-workspace__hcell">Journal</th><th className="lg-cost-allocation-workspace__hcell">By</th><th className="lg-text-right lg-cost-allocation-workspace__history-head-cell">Allocated</th></tr></thead>
        <tbody>{runs.map((r) => (
          /* Opening a run was `onClick` on the row alone, which no keyboard can
             reach (WCAG 2.1.1), and the call had no catch at all so a refused
             read became an unhandled rejection. The run number is now a real
             button with the same action, rather than role="button" on the row,
             which would stop the row being a row. */
          <tr key={r.id} className="lg-pointer" onClick={() => openDetail(r.id)}>
            <td className="lg-text-brand lg-fw-600 lg-cost-allocation-workspace__dcell">
              <button type="button" onClick={(e) => { e.stopPropagation(); openDetail(r.id); }} aria-label={`Open allocation run ${r.runNumber}`}
                className="lg-p-0 lg-pointer lg-text-left lg-cost-allocation-workspace__history-btn">{r.runNumber}</button>
            </td><td className="lg-cost-allocation-workspace__dcell">{r.yearCode}</td><td className="lg-cost-allocation-workspace__dcell">{r.periodLabel || '—'}</td><td className="lg-cost-allocation-workspace__dcell">{fmtDate(r.runDate)}</td><td className="lg-cost-allocation-workspace__dcell">{r.journalNumber}</td><td className="lg-cost-allocation-workspace__dcell">{r.createdBy}</td><td className="lg-text-right lg-fw-600 lg-cost-allocation-workspace__dcell">{fmtMoney(r.totalAllocated)}</td></tr>
        ))}
          {!runs.length && !err && <tr><td colSpan={7} className="lg-text-muted lg-cost-allocation-workspace__dcell">No allocation runs yet.</td></tr>}
        </tbody>
      </table>
      {detail && <Drawer width={560} onClose={() => setDetail(null)} title={`Run ${detail.runNumber} — ${fmtMoney(detail.totalAllocated)}`}>
        <div className="lg-drawer-body">
          <div className="lg-fs-md lg-text-muted lg-mb-3">{detail.yearCode}{detail.periodLabel ? ` · ${detail.periodLabel}` : ''} · journal {detail.journalNumber} · {fmtDate(detail.runDate)}</div>
          <table className="lg-w-full lg-collapse lg-fs-md">
            <thead><tr><th className="lg-cost-allocation-workspace__hcell">Group</th><th className="lg-cost-allocation-workspace__hcell">Destination</th><th className="lg-text-right lg-cost-allocation-workspace__history-head-cell">Amount</th></tr></thead>
            <tbody>{(detail.lines || []).map((l: any, i: number) => <tr key={i}><td className="lg-cost-allocation-workspace__dcell">{l.groupCode}</td><td className="lg-cost-allocation-workspace__dcell">{l.code} · {l.name}</td><td className="lg-text-right lg-cost-allocation-workspace__dcell">{fmtMoney(l.amount)}</td></tr>)}</tbody>
          </table>
        </div>
      </Drawer>}
    </div>
  );
}
