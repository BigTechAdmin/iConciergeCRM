import { PayHistoryPanel } from './LegacyArchive';
import { useEffect, useRef, useState, useContext } from 'react';
import { RegisterLink } from './PropertyHubScreens';
import { api } from './api';
import { BRAND, fmtMoney, StatusChip, cssVars, cssPx } from './ui';
import { screenName, screenNav } from './Modules';
import { ScreenTitleBar, moduleHeader, ScreenNav } from './ScreenChrome';
import { DataGrid, GridCol, emptyState, EmptyStateLink } from './DataGrid';
import { SalaryWorkspace } from './SalaryWorkspace';
import { RecruitmentWorkspace } from './RecruitmentWorkspace';
import { HrFormsWorkspace } from './HrFormsWorkspace';
import { PerformanceWorkspace } from './PerformanceWorkspace';
import { WhsWorkspace } from './WhsWorkspace';
import { RiskRegister } from './RiskRegister';
import { CouncilClaims } from './ResidentDealings';
import { TimeWorkspace } from './TimeWorkspace';
import { RosterWorkspace } from './RosterWorkspace';
import { PayrollWorkspace } from './PayrollWorkspace';
import { EstablishmentWorkspace, StructureList, Placements, WorkflowStructures } from './EstablishmentWorkspace';
import { ScreenTabs, TabBadge } from './ScreenTabs';
import { StpWorkspace } from './StpWorkspace';
/* THE PERSONNEL REGISTERS' FILES. `GET /api/records/file/:register/:recordId`
 * has always answered for hr_position, hr_employee and hr_approval; nothing in
 * the staff app rendered any of them, so a position description and a purchase
 * approval's supporting papers were held, classified and sentenced with no way
 * to open them as a file. One component draws every register's file; see
 * FileDocuments.tsx. */
import { FileDocuments } from './FileDocuments';
import { Drawer as ActionDrawer } from './Drawer';
import { useConfirm } from './Dialog';
import { ApprovalsWorkspace } from './ApprovalsWorkspace';
import { OrgStructureEditor, OrgTree, RestructuresDrawer, levelName, type Level } from './OrgStructurePanels';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

export const PEOPLE_TABS = [
  { key: 'structure', label: 'Org Structure' },
  { key: 'positions', label: 'Positions' },
  /* THE EMPLOYEE RECORD HAD NO SCREEN. `POST /api/org/employees` has always
     existed and nothing in the staff app called it, so the only moment an
     employee's details could ever be written was the moment they were appointed
     to a position. A council that nominated a serving officer as its first-aider
     had nowhere to record it, and the award allowance was therefore never paid.
     The tab name matches the records register's own label for this file
     ("Organisation → Employees"), so the register and the screen agree. */
  { key: 'employees', label: 'Employees' },
  /* ---- THE THREE REPORTS A COUNCIL ASKS FOR BY NAME --------------------
     The API could answer all three and no screen asked. Establishment is the
     first question in any organisational review; the leave analysis is the
     employee-benefits provision in the financial statements; and a council
     runs several organisation structures at once over the same people, of
     which the operational tree can express exactly one. Each is its own tab
     rather than three more panels of this screen, because a director, a
     payroll officer and whoever is building a cost-centre structure arrive
     for one of them and never the other two. */
  { key: 'establishment', label: 'Establishment' },
  { key: 'leave', label: 'Leave' },
  /* Build 58 (Changes v18): Structures is now a tab of Org Structure, so the two
     screens are one and nothing is offered twice. */
  { key: 'approvals', label: 'Approvals' },
  { key: 'recruitment', label: 'Recruitment' },
  { key: 'onboarding', label: 'Onboarding' },
  { key: 'offboarding', label: 'Offboarding' },
  { key: 'hrforms', label: 'HR Forms' },
  { key: 'performance', label: 'Performance' },
  { key: 'salary', label: 'Salary Reviews' },
  { key: 'whs', label: 'WHS Report' },
  { key: 'whs_register', label: 'WHS Register' },
  { key: 'risks', label: 'Risk Register' },
  { key: 'claims', label: 'Claims Against Council' },
  { key: 'time', label: 'Time & Attendance' },
  { key: 'roster', label: 'Rostering' },
  { key: 'payroll', label: 'Payroll' },
  { key: 'stp', label: 'Single Touch Payroll' },
  { key: 'payhistory', label: 'Pay History (old system)' },
];

// Was `'$' + Number(n).toLocaleString()` with no fraction digits, on the three
// salary and pay screens: $95,000.50 printed as $95,000.5 and $1,234.567
// printed in full. See fmtMoney in ui.ts.
const money = fmtMoney;
/* These three take an arbitrary phrase rather than a status word — "3 positions
 * unfilled", "structure not yet built" — so the MEANING is named at the call
 * site and there is nothing for statusTone to read. They are the shared chip
 * with a tone, not a private builder with its own radius 5 and its own green,
 * amber and teal. */
const good = (t: string) => <StatusChip label={t} tone="good" />;
const warn = (t: string) => <StatusChip label={t} tone="warning" />;
const info = (t: string) => <StatusChip label={t} tone="progress" />;

function fileToPayload(file: File): Promise<any> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res({ filename: file.name, contentType: file.type || 'application/octet-stream', dataBase64: String(r.result).split(',')[1] });
    r.onerror = rej; r.readAsDataURL(file);
  });
}

/**
 * The three statutory People screens each have their OWN permission on the API —
 * payroll.approve, salary.submit and stp.lodge — separate from people.edit,
 * because approving pay, submitting a salary round and recording an ATO
 * lodgement are segregated duties. (LGERP does not lodge with the ATO itself;
 * see apps/api/src/stp/stp.service.ts.) They are threaded through from App
 * rather than folded into `canEdit` so each screen shows only the buttons its
 * holder can actually use.
 */
export function OrganisationWorkspace({ tab = 'structure', canEdit = true, canPayrollApprove = true, canSalarySubmit = true, canStpLodge = true, canConfigureApprovals = false }: { tab?: string; canEdit?: boolean; canPayrollApprove?: boolean; canSalarySubmit?: boolean; canStpLodge?: boolean; canConfigureApprovals?: boolean }) {
  const [t, setT] = useState(tab);
  useEffect(() => setT(tab), [tab]);
  const label = t === 'structures' ? 'Org Structure' : PEOPLE_TABS.find((x) => x.key === t)?.label || 'Organisation';
  if (t === 'recruitment') return <RecruitmentWorkspace tab="requisitions" canEdit={canEdit} />;
  if (t === 'onboarding') return <RecruitmentWorkspace tab="onboarding" canEdit={canEdit} />;
  if (t === 'offboarding') return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Organisation', 'Offboarding')} />
      <OffboardingView canEdit={canEdit} />
    </div>
  );
  if (t === 'hrforms') return <HrFormsWorkspace tab="forms" canEdit={canEdit} />;
  if (t === 'performance') return <PerformanceWorkspace tab="reviews" canEdit={canEdit} />;
  if (t === 'salary') return <SalaryWorkspace tab="rounds" canEdit={canEdit} canSubmit={canSalarySubmit} />;
  if (t === 'whs') return <WhsWorkspace tab="report" canEdit={canEdit} />;
  if (t === 'whs_register') return <WhsWorkspace tab="register" canEdit={canEdit} />;
  if (t === 'risks') return <RiskRegister canEdit={canEdit} />;
  if (t === 'claims') return <CouncilClaims canEdit={canEdit} />;
  if (t === 'time') return <TimeWorkspace tab="timesheet" canEdit={canEdit} />;
  if (t === 'roster') return <RosterWorkspace canEdit={canEdit} />;
  if (t === 'establishment' || t === 'leave') {
    return <EstablishmentWorkspace tab={t} canEdit={canEdit} canApprove={canPayrollApprove} />;
  }
  if (t === 'payroll') return <PayrollWorkspace tab="runs" canEdit={canEdit} canApprove={canPayrollApprove} />;
  if (t === 'stp') return <StpWorkspace canEdit={canEdit} canLodge={canStpLodge} />;
  if (t === 'payhistory') return <PayHistoryPanel canSee={canPayrollApprove} />;
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Organisation', label)} />
      {(t === 'structure' || t === 'structures') && <OrgStructureScreen canEdit={canEdit} start={t === 'structures' ? 'list' : undefined} />}
      {t === 'positions' && <Positions canEdit={canEdit} />}
      {/* The employee register's empty state names Onboarding, which is a tab of
          this same workspace, so it is handed the tab setter rather than being
          left to tell somebody to go and find it. `canEdit` gates it because
          Onboarding is where a recruitment round is WORKED, not read. */}
      {t === 'employees' && <Employees canEdit={canEdit} onGoOnboarding={canEdit ? () => setT('onboarding') : null} />}
      {t === 'approvals' && <ApprovalsWorkspace canEdit={canEdit} canConfigure={canConfigureApprovals} />}
    </div>
  );
}

// ============================================================ ORG STRUCTURE
/* Build 58 (Changes v18): "Please consolidate the Structures and the Org Structure screens
   into one screen, with multiple tabs if needed and ensure that there is no duplication or
   overlap in the functionality."
     Chart                     the operational structure today (or as at a date), its
                               positions and who fills them, and planned restructures
     Structures                every structure the council runs, its units, its own
                               level names and its details
     Who is in them            people placed in the structures other than the operational one
     Which workflows use them  the structure each workflow follows
   Editing units is one editor, opened from the Chart for the operational structure and
   from Structures for any of them. */
function OrgStructureScreen({ canEdit, start }: { canEdit: boolean; start?: string }) {
  const [structures, setStructures] = useState<any[]>([]);
  const [tab, setTab] = useState<string>(start || 'chart');
  const reload = () => api.orgStructures().then(setStructures).catch(() => {});
  useEffect(() => { reload(); }, []);
  return (
    <div className="lg-p-5 lg-org-screen">
      <ScreenTabs value={tab} onChange={setTab} tabs={[
        { key: 'chart', label: 'Chart', render: () => <Structure canEdit={canEdit} /> },
        { key: 'list', label: 'Structures', badge: <TabBadge n={structures.length} />,
          lead: 'A council runs several at once over the same people, for different purposes. The operational one carries approvals and payroll; any of them can feed a Service Requests team. Each has its own level names.',
          render: () => <StructureList structures={structures} canEdit={canEdit} onChanged={reload} /> },
        { key: 'placements', label: 'Who is in them',
          lead: 'A structure other than the operational one places the PERSON, not the position, and can place a share of them, which is what a cost centre structure exists to express.',
          render: () => <Placements structures={structures} canEdit={canEdit} /> },
        { key: 'usage', label: 'Which workflows use them',
          lead: 'Choose the structure each workflow follows. Most councils leave everything on the operational structure; a council with its own escalation or approval lines builds a structure for them and chooses it here.',
          render: () => <WorkflowStructures structures={structures} canEdit={canEdit} /> },
      ]} />
    </div>
  );
}

function Structure({ canEdit }: { canEdit: boolean }) {
  const [tree, setTree] = useState<any>(null);
  const [selDir, setSelDir] = useState<string | null>(null);
  const [selPos, setSelPos] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [editStructure, setEditStructure] = useState(false);
  /* Build 35: every level below each top unit, the council's level names, restructures, and the structure as at a date. */
  const [nodes, setNodes] = useState<any[]>([]);
  const [levels, setLevels] = useState<Level[]>([]);
  const [restructures, setRestructures] = useState(false);
  const [asAt, setAsAt] = useState('');
  const [asAtTree, setAsAtTree] = useState<any | null>(null);
  const reload = () => setNonce((n) => n + 1);
  useEffect(() => {
    api.orgTree().then((d) => { setTree(d); setSelDir((cur) => cur || d.directorates?.[0]?.id || null); }).catch((e) => setErr(String(e.message || e)));
    api.orgNodes().then((d) => { setNodes(d.nodes || []); setLevels(d.levels || []); }).catch(() => setNodes([]));
  }, [nonce]);
  useEffect(() => { if (!asAt) { setAsAtTree(null); return; } api.orgAsAt(asAt).then(setAsAtTree).catch((e) => setErr(String(e.message || e))); }, [asAt]);
  const findNode = (list: any[], id: string): any => { for (const n of list) { if (n.id === id) return n; const f = findNode(n.children || [], id); if (f) return f; } return null; };
  const posRow = (p: any, depth: number) => <PosRow key={p.id} p={p} sel={p.id === selPos} onClick={() => setSelPos(p.id)} indent={depth * 32} />;
  if (err) return <div className="lg-err lg-m-4" role="alert">{err}</div>;
  if (!tree) return <div className="lg-p-5 lg-text-muted">Loading…</div>;
  const dir = tree.directorates.find((d: any) => d.id === selDir) || tree.directorates[0];

  return (
    <div className="lg-grid lg-gap-5 lg-items-start lg-organisation-workspace__div-i1">
      {editStructure && <OrgStructureEditor onClose={() => setEditStructure(false)} onChange={reload} />}
      {restructures && <RestructuresDrawer canEdit={canEdit} onClose={() => setRestructures(false)} onApplied={reload} />}
      <div className="lg-flex lg-col lg-gap-4">
        {/* Build 58: one row of same-sized buttons, level with the date box. */}
        <div className="lg-org-toolbar">
          <label className="lg-label lg-org-asat">See the structure as at
            <DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></label>
          {asAt && <button type="button" className="lg-btn--ghost" onClick={() => setAsAt('')}>Back to today</button>}
          <button type="button" className="lg-btn--ghost" onClick={() => setRestructures(true)}>Restructures</button>
          {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setEditStructure(true)}>Edit units</button>}
        </div>
        {asAtTree && (
          <div className="lg-organisation-workspace__structure-panel">
            <div className="lg-flex lg-items-center lg-gap-3 lg-organisation-workspace__structure-ruled">
              <span className="lg-fw-700 lg-fs-base">The structure as at {asAtTree.asAt}</span>
              <span className="lg-fs-sm lg-text-muted">{asAtTree.note}</span>
            </div>
            {(asAtTree.nodes || []).map((n: any) => <div key={n.id}><div className="lg-org-tree__row lg-org-depth-0"><span className="lg-fw-700">{n.name}</span> <span className="lg-fs-sm lg-text-muted">{n.levelName}</span></div><OrgTree node={n} renderPosition={posRow} /></div>)}
            {!asAtTree.nodes?.length && <div className="lg-p-4 lg-text-muted">There was no structure recorded on that date.</div>}
          </div>
        )}
        {tree.gm && (
          <div className="lg-text-white lg-flex lg-items-center lg-gap-4 lg-organisation-workspace__structure-box">
            <div className="lg-organisation-workspace__div-i11">{initials(tree.gm.incumbentName)}</div>
            <div className="lg-flex-1"><div className="lg-fw-700 lg-fs-lg">{tree.gm.incumbentName || 'Vacant'}</div><div className="lg-fs-md lg-organisation-workspace__structure-tone">{tree.gm.title} · Executive</div></div>
            <div className="lg-text-right lg-fs-sm lg-organisation-workspace__structure-tone">{tree.directorates.length} {levelName(levels, 'directorate').toLowerCase()}{tree.directorates.length === 1 ? '' : 's'}<br />{tree.totalPositions} positions · {tree.totalFilled} filled</div>
          </div>
        )}
        <div className="lg-grid lg-gap-3 lg-organisation-workspace__div-i2" style={cssVars({ '--lg-organisation-workspace-i2-grid-template-columns': cssPx(`repeat(${Math.min(4, tree.directorates.length)}, minmax(0,1fr))`) })}>
          {tree.directorates.map((d: any) => {
            const sel = d.id === dir?.id;
            return (
              <div key={d.id} onClick={() => { setSelDir(d.id); setSelPos(null); }} className="lg-pointer lg-organisation-workspace__structure-box-2 lg-organisation-workspace__div-i3" style={cssVars({ '--lg-organisation-workspace-i3-border': cssPx(`${sel ? 2 : 1}px solid ${sel ? BRAND : 'var(--lg-line)'}`) })}>
                <div className={`lg-fs-md lg-fw-700 lg-mb-2 ${(sel) ? 'lg-organisation-workspace__div-i4--v1a' : 'lg-organisation-workspace__div-i4--v1b'}`}>{d.name}</div>
                <div className="lg-fw-800 lg-organisation-workspace__structure-box-3">{d.positions}</div>
                <div className="lg-fs-sm lg-text-muted">positions</div>
                <div className="lg-flex lg-gap-2 lg-mt-2">{good(`${d.filled} filled`)}{d.vacant > 0 && warn(`${d.vacant} vacant`)}</div>
              </div>
            );
          })}
        </div>

        {dir && (
          <div className="lg-organisation-workspace__structure-panel">
            <div className="lg-flex lg-items-center lg-gap-3 lg-organisation-workspace__structure-ruled">
              <span className="lg-fw-700 lg-fs-base">{dir.name}</span>
              <span className="lg-fs-sm lg-text-muted">{dir.managerName ? `led by ${dir.managerName}` : ''}</span>
            </div>
            {/* Build 35: every level below, each unit with its positions and filled count, collapsible. */}
            {findNode(nodes, dir.id)
              ? <OrgTree node={findNode(nodes, dir.id)} renderPosition={posRow} />
              : dir.directPositions.map((p: any) => posRow(p, 0))}
          </div>
        )}
      </div>

      <PositionRail id={selPos} canEdit={canEdit} onChange={reload} />
    </div>
  );
}

function PosRow({ p, sel, onClick, indent }: { p: any; sel: boolean; onClick: () => void; indent: number }) {
  return (
    <div onClick={onClick} className={`lg-flex lg-items-center lg-gap-3 lg-pointer lg-organisation-workspace__pos-row-ruled lg-organisation-workspace__div-i5 ${(sel) ? 'lg-organisation-workspace__div-i5--v1a' : 'lg-organisation-workspace__div-i5--v1b'}`} style={cssVars({ '--lg-organisation-workspace-i5-padding': cssPx(`10px 18px 10px ${18 + indent}px`), '--lg-organisation-workspace-i5-background': cssPx(sel ? BRAND : p.vacant ? 'var(--lg-grey-25-4)' : 'var(--lg-white)') })}>
      <div className={`lg-organisation-workspace__div-i16 ${((sel)) ? 'lg-organisation-workspace__div-i16--v1a' : 'lg-organisation-workspace__div-i16--v1b'}`} style={cssVars({ '--lg-organisation-workspace-i16-background': cssPx((sel) ? 'var(--lg-white)' : (p.vacant) ? 'var(--lg-amber-100)' : 'var(--lg-brand-edge)') })}>{p.vacant ? '·' : initials(p.incumbentName)}</div>
      <div className="lg-flex-1">
        <div className="lg-fw-600 lg-fs-md">{p.title}</div>
        <div className={`lg-fs-sm ${(sel) ? 'lg-organisation-workspace__div-i6--v1a' : 'lg-organisation-workspace__div-i6--v1b'}`}>{p.vacant ? `Vacant · ${p.grade || ''}` : `${p.incumbentName} · ${p.grade || ''}${p.step ? ', Step ' + p.step : ''}`}</div>
      </div>
      {p.vacant ? warn('Vacant') : (Number(p.purchaseLimit) > 0 && <span className={`lg-fs-xs ${(sel) ? 'lg-organisation-workspace__span-i7--v1a' : 'lg-organisation-workspace__span-i7--v1b'}`}>Approves to {money(p.purchaseLimit)}</span>)}
    </div>
  );
}

function PositionRail({ id, canEdit = false, onChange }: { id: string | null; canEdit?: boolean; onChange?: () => void }) {
  const [railErr, setRailErr] = useState<string | null>(null);
  const [pos, setPos] = useState<any>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [editPos, setEditPos] = useState(false);
  const [assign, setAssign] = useState(false);
  const [offboard, setOffboard] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  // Swallowed before: a failed load left the rail saying "Loading…" for ever.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => { if (id) api.orgPosition(id).then((r) => { setLoadErr(null); setPos(r); }).catch((e: any) => { setLoadErr(String(e.message || e)); setPos(null); }); };
  useEffect(() => { setPos(null); load(); }, [id]);
  if (!id) return <div className="lg-p-6 lg-text-muted lg-fs-md lg-organisation-workspace__position-rail-panel">Select a position to see its incumbent, delegations and documents.</div>;
  if (!pos) return <div className={`lg-p-6 lg-organisation-workspace__position-rail-panel ${(loadErr) ? 'lg-organisation-workspace__div-i8--v1a' : 'lg-organisation-workspace__div-i8--v1b'}`} role={loadErr ? 'alert' : undefined}>{loadErr ? `This position could not be loaded. ${loadErr}` : 'Loading…'}</div>;

  async function upload(e: any) {
    const f = e.target.files?.[0]; if (!f) return; setBusy(true);
    try { await api.orgAddPosDocument(id!, await fileToPayload(f)); load(); } catch (err: any) { setRailErr(err?.message || String(err)); } finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  }
  async function vacate() {
    if (await ask({
      title: `Vacate ${pos.title}?`,
      consequence: `${pos.incumbentName} is unassigned from this position and the position shows as vacant on the structure. The employee record itself is kept, so they can be assigned to a position again.`,
      confirmLabel: 'Vacate the position',
      danger: true,
    }) === null) return;
    try { await api.orgVacatePosition(id!, {}); load(); onChange?.(); } catch (err: any) { setRailErr(err?.message || String(err)); }
  }
  const afterEdit = () => { setEditPos(false); setAssign(false); setOffboard(false); load(); onChange?.(); };
  const row = (k: string, v: any) => <div className="lg-flex lg-justify-between lg-fs-md lg-organisation-workspace__position-rail-ruled"><span className="lg-text-muted">{k}</span><span className="lg-fw-600 lg-text-right">{v || '—'}</span></div>;

  return (
    <div className="lg-flex lg-col lg-gap-4">
      {confirmNode}
      {railErr && <div className="lg-err" role="alert">{railErr}</div>}
      <div className="lg-organisation-workspace__structure-panel">
        <div className="lg-organisation-workspace__position-rail-ruled-2">
          <div className="lg-flex lg-justify-between lg-items-start">
            <div className="lg-organisation-workspace__div-i9">
              <div className="lg-organisation-workspace__position-rail-eyebrow">Position</div>
              <div className="lg-fs-xl lg-fw-800 lg-mt-1">{pos.title}</div>
              <div className="lg-fs-md lg-text-muted lg-mt-1">{pos.unit}{pos.directorate ? ` · ${pos.directorate}` : ''}</div>
            </div>
            {canEdit && <button className="lg-organisation-workspace__structure-mini-btn" onClick={() => setEditPos(true)}>Edit</button>}
          </div>
        </div>
        <div className="lg-organisation-workspace__position-rail-box">
          {row('Incumbent', pos.vacant ? 'Vacant' : pos.incumbentName)}
          {row('Reports to', pos.reportsToTitle)}
          {row('Award & grade', `${pos.grade || '—'}${pos.step ? ', Step ' + pos.step : ''}`)}
          {row('Cost centre', pos.costCentre)}
          {row('Direct reports', pos.directReports)}
        </div>
        {canEdit && (
          <div className="lg-flex lg-gap-2 lg-wrap lg-organisation-workspace__position-rail-box-2">
            {pos.vacant
              ? <button className="lg-btn" onClick={() => setAssign(true)}>Appoint incumbent</button>
              : <>
                  <button className="lg-btn--ghost" onClick={() => setAssign(true)}>Reassign</button>
                  <button className="lg-btn--ghost" onClick={vacate}>Vacate</button>
                  <button className="lg-btn--ghost lg-organisation-workspace__position-rail-btn" onClick={() => setOffboard(true)}>Offboard</button>
                </>}
          </div>
        )}
      </div>

      {editPos && <PositionEditor pos={pos} onClose={() => setEditPos(false)} onSaved={afterEdit} />}
      {assign && <IncumbentEditor positionId={id} positionTitle={pos.title} onClose={() => setAssign(false)} onSaved={afterEdit} />}
      {offboard && <OffboardModal employeeId={pos.incumbentId} name={pos.incumbentName} onClose={() => setOffboard(false)} onSaved={afterEdit} />}

      <div className="lg-organisation-workspace__position-rail-panel-2">
        <div className="lg-mb-3 lg-organisation-workspace__position-rail-eyebrow">Delegations &amp; approvals</div>
        <div className="lg-flex lg-justify-between lg-fs-md lg-organisation-workspace__position-rail-ruled-3"><span>Purchase approval</span><b>{money(pos.purchaseLimit)}</b></div>
        <div className="lg-flex lg-justify-between lg-fs-md lg-organisation-workspace__position-rail-ruled-3"><span>Leave approval</span><b>{pos.approvesLeave ? 'Direct reports' : '—'}</b></div>
        <div className="lg-flex lg-justify-between lg-fs-md lg-organisation-workspace__position-rail-box-3"><span>Timesheet approval</span><b>{pos.approvesTimesheets ? 'Team' : '—'}</b></div>
        {pos.actingDelegateTitle && <div className="lg-mt-3 lg-fs-sm lg-text-brand lg-organisation-workspace__position-rail-box-4">When on leave, approvals route automatically to <b>{pos.actingDelegateTitle}</b> under the acting delegation.</div>}
      </div>

      <div className="lg-organisation-workspace__position-rail-panel-2">
        <div className="lg-flex lg-items-center lg-justify-between lg-mb-3">
          <span className="lg-organisation-workspace__position-rail-eyebrow">Documents</span>
          <span className="lg-fs-sm lg-fw-600 lg-text-brand lg-pointer" onClick={() => fileRef.current?.click()}>＋ Add</span>
        </div>
        <input ref={fileRef} type="file" className="lg-organisation-workspace__input-i10" onChange={upload} />
        <div className="lg-flex lg-col lg-gap-2">
          {(pos.documents || []).map((d: any) => (
            <a key={d.id} href={`${(import.meta as any).env?.VITE_API_BASE ?? 'http://localhost:3000'}${d.url}`} target="_blank" rel="noreferrer" className="lg-flex lg-items-center lg-gap-3 lg-text-ink lg-organisation-workspace__position-rail-link">
              <span className="lg-organisation-workspace__span-i17">{fileGlyph()}</span>
              <div className="lg-flex-1 lg-organisation-workspace__div-i9"><div className="lg-fs-md lg-fw-600 lg-nowrap lg-organisation-workspace__position-rail-box-5" title={d.filename}>{d.filename}</div><div className="lg-fs-xs lg-text-muted">{d.docType || 'document'}{d.uploadedBy ? ` · ${d.uploadedBy}` : ''}</div></div>
              {d.isVerified && good('Verified')}
            </a>
          ))}
          {/* The real <input type="file"> above is display:none, and the only
              thing that opened it was this `<div onClick>`. Neither is focusable,
              so attaching a position description or a delegation could not be
              done from a keyboard: WCAG 2.1.1, Level A. The zone keeps its click
              for the mouse; the button inside performs the same click. */}
          <div onClick={() => fileRef.current?.click()} className="lg-p-3 lg-text-center lg-pointer lg-organisation-workspace__position-rail-panel-3">
            <div className="lg-fs-md lg-fw-600 lg-organisation-workspace__position-rail-tone">{busy ? 'Uploading…' : <>Drop a file here, or
              <button type="button" onClick={(e) => { e.stopPropagation(); fileRef.current?.click(); }}
                className="lg-text-brand lg-pointer lg-organisation-workspace__position-rail-btn-2">choose a file</button></>}</div>
            <div className="lg-fs-xs lg-text-muted lg-mt-1">Position description, delegation · up to 10&nbsp;MB</div>
          </div>
        </div>
      </div>

      {/* ---- THE POSITION'S FILE ------------------------------------------
          The card above is this screen's own uploader and its own list. This is
          the records FILE: the same documents with what each is filed under and
          how long it is kept. The rail is narrow, so the file scrolls sideways
          inside its own box (RegisterScroll) rather than pushing the page wide.
          `canEdit` is not passed on — `canEdit` here is the ORG structure's edit
          permission, which is not the same question as "may this person file a
          document", and the server answers that one on `file.canFile`. */}
      <div className="lg-organisation-workspace__position-rail-panel-2">
        <FileDocuments register="hr_position" recordId={id} title="Everything on this position’s file" />
      </div>
    </div>
  );
}

// ============================================================ POSITIONS GRID
function Positions({ canEdit = false }: { canEdit?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [detail, setDetail] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // Swallowed before: a refused or failed load emptied the grid and left "No
  // positions yet." on screen, a statement about the council's structure rather
  // than about a request that never came back. DataGrid's `error` replaces the
  // empty row with a role="alert" cell.
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.orgPositions().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols = [
    { key: 'positionNumber', label: 'Reference', width: 70 },
    { key: 'title', label: 'Position' },
    { key: 'unit', label: 'Team' },
    { key: 'grade', label: 'Grade', render: (r: any) => `${r.grade || '—'}${r.step ? ', Step ' + r.step : ''}` },
    { key: 'incumbentName', label: 'Incumbent', render: (r: any) => r.vacant ? <StatusChip label="Vacant" tone="warning" /> : r.incumbentName },
    { key: 'purchaseLimit', label: 'Approves to', align: 'right' as const, render: (r: any) => Number(r.purchaseLimit) > 0 ? money(r.purchaseLimit) : '—' },
  ];
  return (
    <div className="lg-p-5">
      <DataGrid gridId="org:positions" columns={cols as any} rows={rows} error={err} onRowClick={(r) => setDetail(r.id)}
        createLabel={canEdit ? 'New position' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined} empty={emptyState('No positions yet.', 'A position is a job on the establishment, which is what a delegation, an approval limit and a process step all point at. Build the structure here before adding employees.')} />
      {detail && (
        <div className="lg-flex lg-justify-end lg-organisation-workspace__positions-layer" onClick={() => setDetail(null)}>
          <div className="lg-p-4 lg-organisation-workspace__positions-box" onClick={(e) => e.stopPropagation()}>
            <div className="lg-flex lg-justify-end lg-mb-2"><button className="lg-btn--ghost" onClick={() => setDetail(null)}>Close</button></div>
            <PositionRail id={detail} canEdit={canEdit} onChange={load} />
          </div>
        </div>
      )}
      {creating && <PositionEditor pos={null} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); load(); }} />}
    </div>
  );
}

// ============================================================ EMPLOYEES
/**
 * THE EMPLOYEE REGISTER, AND THE ONE PLACE AN EMPLOYEE CAN BE CORRECTED.
 *
 * What the API will and will not do, because the screen is built around it.
 * `POST /api/org/employees` with an `id` runs one UPDATE:
 *
 *   first_name, last_name and email are written UNCONDITIONALLY. Whatever the
 *   screen sends replaces what is stored, and an omitted email is stored as
 *   null. So this screen must send the whole of the name and the email on every
 *   save, prefilled from the register, or a person editing the super fund would
 *   silently wipe the email. It does.
 *
 *   is_first_aider is COALESCEd. Send nothing and the stored value is kept.
 *
 *   super_fund is written only when the key is present in the payload. Leave it
 *   out and the stored fund is kept; send it, empty or not, and the column is
 *   written, including to nothing. That is what makes a fund clearable, and it
 *   is why this screen sends the key ONLY once it has read the stored value
 *   back. See EmployeeDrawer.
 *
 * What the register returns, because the controls are built around that too.
 * `GET /api/org/people` returns the name in three forms (both halves and the
 * joined-up one) and the first-aid flag, so neither has to be guessed at. It
 * does NOT return the superannuation fund, and deliberately: the route needs
 * only people.view, which several roles hold purely so their staff picker
 * works, and an employee's fund is not theirs to see.
 *
 * The fund comes instead from `GET /api/org/employees/:id`, one record at a
 * time, at people.edit. That is the same authority that already writes it, so
 * nobody reads a fund here who could not already overwrite it, and a picker
 * readable by half the council never carries one.
 *
 * First and last name are both required by the API, so both boxes are required
 * here too and the message is ours rather than the server's.
 */
type Employee = {
  id: string;
  employeeNumber: string;
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  email: string | null;
  status: string;
  isFirstAider: boolean | null;
  positionId: string | null;
  positionTitle: string | null;
};

/** Changes for Claude version 8: a new employee from the Employees register. A person can be
 *  placed in a position later, from Positions or Onboarding. */
function NewEmployee({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string) => void }) {
  const [v, setV] = useState<{ firstName: string; lastName: string; email: string; isFirstAider: boolean }>({ firstName: '', lastName: '', email: '', isFirstAider: false });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const gaps = [!v.firstName.trim() && 'First name', !v.lastName.trim() && 'Last name'].filter(Boolean);
    if (gaps.length) { setErr(`${gaps.join(' and ')} ${gaps.length === 1 ? 'is' : 'are'} required.`); return; }
    setBusy(true); setErr(null);
    try { await api.orgSaveEmployee({ firstName: v.firstName.trim(), lastName: v.lastName.trim(), email: v.email.trim() || null, isFirstAider: v.isFirstAider }); onSaved(`${v.firstName} ${v.lastName} added to the register.`); }
    catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  };
  return (
    <Drawer title="New Employee" width={560} onClose={onClose}
      footer={<div className="lg-flex lg-gap-2 lg-justify-end lg-w-full">{err && <span className="lg-text-danger lg-fs-sm" role="alert">{err}</span>}<button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button><button type="button" className="lg-btn" title={busy ? 'The employee is being saved.' : undefined} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Add employee'}</button></div>}>
      <label className="lg-label" htmlFor="ne-first">First name *</label>
      <input id="ne-first" className="lg-input lg-mb-3" aria-required="true" value={v.firstName} onChange={(e) => setV({ ...v, firstName: e.target.value })} />
      <label className="lg-label" htmlFor="ne-last">Last name *</label>
      <input id="ne-last" className="lg-input lg-mb-3" aria-required="true" value={v.lastName} onChange={(e) => setV({ ...v, lastName: e.target.value })} />
      <label className="lg-label" htmlFor="ne-email">Email</label>
      <input id="ne-email" className="lg-input lg-mb-3" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />
      <label className="lg-flex lg-items-center lg-gap-2"><input type="checkbox" checked={v.isFirstAider} onChange={(e) => setV({ ...v, isFirstAider: e.target.checked })} /> Nominated first aider</label>
      <p className="lg-hint">Place the person in a position from Positions, or start their onboarding, once they are on the register.</p>
    </Drawer>
  );
}

function Employees({ canEdit, onGoOnboarding }: { canEdit: boolean; onGoOnboarding: (() => void) | null }) {
  /* "Administration, Set Up Your Council" is now a control, on the three empty
     states that name it. The name comes from the module table (so this is not a
     fourth place a screen name is written down) and the navigation from
     ScreenNav.openScreen, which hands back null where this officer does not hold
     `migration.run` — and EmptyStateLink then draws the words with no button,
     because a button that 403s is worse than a true sentence. */
  const nav = useContext(ScreenNav);
  const setupLabel = screenName('Administration', 'Set Up Your Council');
  const goSetup = nav.openScreen(screenNav('Administration', setupLabel) || 'setup');
  const [rows, setRows] = useState<Employee[]>([]);
  const [open, setOpen] = useState<Employee | null>(null);
  /* Changes for Claude version 8: every search screen can create a new record. */
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* A refused read used to leave the last load's people on screen under a red
     banner, and a successful reload used to leave the banner. The register is
     emptied on a failure and the error cleared on a success, so the grid and the
     message can only ever say the same thing about the same request. */
  const load = () => api.orgPeople().then((r: Employee[]) => { setRows(r); setErr(null); }).catch((e) => { setRows([]); setErr(String(e.message || e)); });
  useEffect(() => { load(); }, []);

  const statusLabel = (s: string) => (s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const cols: GridCol[] = [
    { key: 'employeeNumber', label: 'Reference', width: 90 },
    { key: 'name', label: 'Employee', render: (r: Employee) => r.name || '—' },
    { key: 'email', label: 'Email', render: (r: Employee) => r.email || '—' },
    { key: 'positionTitle', label: 'Position', render: (r: Employee) => r.positionTitle || 'Unplaced' },
    { key: 'status', label: 'Status', render: (r: Employee) => r.status === 'active' ? good('Active') : info(statusLabel(r.status)) },
  ];

  return (
    <div className="lg-p-5">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {/* The live region is in the page from the first render and stays there.
          A region that is inserted at the same moment as its text is frequently
          not announced at all, so the wrapper is always present and only the
          banner inside it comes and goes. Focus has already been returned to the
          row by then, so this is the only way the result reaches a screen
          reader. */}
      <div role="status" aria-live="polite">
        {msg && <div className="lg-banner">{msg}</div>}
      </div>
      {rows.length > 0 && <p className="lg-fs-md lg-text-muted lg-organisation-workspace__employees-para">
        Everyone on strength, including people not currently placed in a position. Open a row to correct a
        name or an email, see or change the superannuation fund, or change a first-aid nomination.
        {!canEdit && ' Changing an employee record needs the People edit authority, so these records open read-only for you.'}
      </p>}
      <DataGrid gridId="org:employees" columns={cols} rows={rows} error={err} onRowClick={(r: Employee) => setOpen(r)}
        createLabel={canEdit ? 'New Employee' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined} empty={emptyState('No employees on the register yet.', <>An employee is a person who fills a position, so one appears here when you appoint an incumbent to a position or when somebody finishes <EmptyStateLink onGo={onGoOnboarding} label="Open Onboarding">Onboarding</EmptyStateLink>. The council's existing establishment can also be loaded under Administration, <EmptyStateLink onGo={goSetup} label={`Open ${setupLabel}`}>{setupLabel}</EmptyStateLink>.</>)} />
      {creating && <NewEmployee onClose={() => setCreating(false)} onSaved={(m) => { setCreating(false); setMsg(m); load(); }} />}
      {open && (
        <EmployeeDrawer
          emp={open}
          canEdit={canEdit}
          onClose={() => setOpen(null)}
          onSaved={(m) => { setOpen(null); setMsg(m); load(); }}
        />
      )}
    </div>
  );
}

/** The award rules the screen quotes back, so the two consequential fields state
 *  the council's own figures rather than a number hard-coded here that would go
 *  stale the first time the award was varied. `GET /api/payroll/award-rules` sits
 *  under the same `people` permission module as this screen, so anyone who can
 *  open the register can read it. */
type AwardRuleRow = { code: string; label: string; display: string; clause: string | null };
type AwardRules = { groups?: { title: string; rows?: AwardRuleRow[] }[] };

function EmployeeDrawer({ emp, canEdit, onClose, onSaved }: { emp: Employee; canEdit: boolean; onClose: () => void; onSaved: (msg: string) => void }) {
  // Both halves of the name come off the register as their own columns, so the
  // two boxes are prefilled with what is actually stored. They used to be filled
  // by splitting the display name at the last space, which put "Van Der Berg"
  // in the wrong boxes and re-saved it that way.
  const [firstName, setFirstName] = useState(emp.firstName || '');
  const [lastName, setLastName] = useState(emp.lastName || '');
  const [email, setEmail] = useState(emp.email || '');
  // The fund is not on the register row, so it is fetched one record at a time
  // from the route that is allowed to return it. Until that answers, the box
  // holds nothing and must not be treated as an officer's intention: `fundState`
  // is what the save reads, not the box. A failed or refused read leaves the
  // fund out of the payload entirely, so the stored value survives; an arrived
  // read means an empty box is somebody deliberately clearing it.
  const [superFund, setSuperFund] = useState('');
  const [storedFund, setStoredFund] = useState('');
  const [fundState, setFundState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  /* ---- HOW THIS PERSON IS PAID ------------------------------------------
     Nothing in the product could set any of this. Migration 0291 added
     salaried pay and a bank file, and the only way either could be reached
     was by loading demonstration data: a council could not put its own
     general manager on a salary, and could not give anybody an account to be
     paid into. Read from the same single-record route as the fund, and on the
     same rule — until it has arrived, an empty box is not an instruction. */
  const [pay, setPay] = useState({ payBasis: 'timesheet', annualSalary: '', bankBsb: '', bankAccountName: '' });
  const [storedPay, setStoredPay] = useState<{ payBasis: string; annualSalary: string; bankAccountMasked: string | null }>(
    { payBasis: 'timesheet', annualSalary: '', bankAccountMasked: null });
  /* The account number is its own two controls and NOT a prefilled box. Only
     the last three digits ever reach a browser, so a box showing •••418 that
     somebody saved would destroy the account it was hiding. Typing a whole new
     number replaces it; the tick box is the only way to remove one. */
  const [newAccount, setNewAccount] = useState('');
  const [clearAccount, setClearAccount] = useState(false);
  // The recorded nomination, so the tick box shows the truth. Anything other
  // than a true from the register is "not nominated": the column is nullable and
  // an unanswered flag is not a nomination.
  const wasFirstAider = emp.isFirstAider === true;
  const [firstAid, setFirstAid] = useState(wasFirstAider);
  const [award, setAward] = useState<{ firstAid: AwardRuleRow | null; superRate: AwardRuleRow | null }>({ firstAid: null, superRate: null });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    // Quietly ignored if it fails: the figures make the two warnings concrete,
    // but the screen still says what the flag and the fund DO without them, and
    // a failed lookup must not stop an officer correcting a misspelt surname.
    api.payAwardRules().then((d: AwardRules) => {
      const all = (d?.groups || []).flatMap((g) => g.rows || []);
      setAward({
        firstAid: all.find((r) => r.code === 'first_aid_allowance') || null,
        superRate: all.find((r) => r.code === 'super_guarantee') || null,
      });
    }).catch(() => {});
  }, []);

  useEffect(() => {
    // Not asked for at all without people.edit: the route would refuse, and a
    // refusal we already knew was coming is just noise in the server log. The
    // read-only drawer does not show the fund anyway.
    //
    // Where it IS asked for, a failure is treated as "the fund could not be
    // read" and leaves it out of the save entirely. Guessing at the value is the
    // one thing here that would do damage.
    if (!canEdit) { setFundState('unavailable'); return; }
    let live = true;
    api.orgEmployee(emp.id).then((rec) => {
      if (!live) return;
      const fund = rec.superFund || '';
      setStoredFund(fund); setSuperFund(fund);
      const basis = rec.payBasis === 'salary' ? 'salary' : 'timesheet';
      const salary = rec.annualSalary == null ? '' : String(rec.annualSalary);
      setPay({ payBasis: basis, annualSalary: salary, bankBsb: rec.bankBsb || '', bankAccountName: rec.bankAccountName || '' });
      setStoredPay({ payBasis: basis, annualSalary: salary, bankAccountMasked: rec.bankAccountMasked || null });
      setFundState('ready');
    }).catch(() => { if (live) setFundState('unavailable'); });
    return () => { live = false; };
  }, [emp.id, canEdit]);

  async function save() {
    if (!firstName.trim() || !lastName.trim()) { setErr('Enter both a given name and a family name. The employee record needs each of them separately.'); return; }
    setBusy(true); setErr(null);
    // The whole of the name and the email go on every save because the API
    // overwrites those three columns unconditionally. The first-aid flag goes
    // every time too, now that the box was filled from the recorded value and
    // therefore says what the officer means. The super fund goes only when it
    // was actually read back: the API writes the column whenever the key is
    // present, so sending an empty box that was never filled from the record
    // would clear somebody's fund on a save meant to fix a surname. Omit it and
    // the stored fund is kept.
    const fund = superFund.trim();
    const dto: Record<string, any> = {
      id: emp.id,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.trim() || null,
      isFirstAider: firstAid,
    };
    if (fundState === 'ready') dto.superFund = fund;
    /* The pay fields go on the same rule as the fund: only once the record has
       actually been read back, so a save meant to fix a surname cannot wipe
       somebody's salary. The account NUMBER is different again — it is sent
       only when a new one was typed or a removal was ticked, because there is
       no form of "keep it" that involves sending it. */
    if (fundState === 'ready') {
      dto.payBasis = pay.payBasis;
      dto.annualSalary = pay.annualSalary.trim().replace(/[$,\s]/g, '');
      dto.bankBsb = pay.bankBsb.trim();
      dto.bankAccountName = pay.bankAccountName.trim();
      if (clearAccount) dto.bankAccountNumber = '';
      else if (newAccount.trim()) dto.bankAccountNumber = newAccount.trim();
    }
    try {
      const saved: any = await api.orgSaveEmployee(dto);
      // The confirmation says what will happen to the person's pay, not just
      // "saved". An allowance starting or stopping is the part the officer has
      // to be able to repeat back to whoever asked for it, so it is stated only
      // when the nomination actually moved. The fund is stated on the same rule,
      // and clearing one is named as clearing rather than left silent, because a
      // contribution with no destination is the failure this screen exists to
      // prevent.
      let m = `Saved ${firstName.trim()} ${lastName.trim()}.`;
      // Held for approval (WP04.08): the pay details are NOT changed yet.
      if (saved?.held) m += ` Your council approves payroll changes before they are made, so the change to their ${(saved.held.changed || []).map((k: string) => ({ superFund: 'super fund', payBasis: 'pay basis', annualSalary: 'salary', bankBsb: 'BSB', bankAccountNumber: 'bank account number', bankAccountName: 'bank account name' } as any)[k] || k).join(', ')} is waiting for approval under ${saved.held.reference}. They are paid as before until it is approved.`;
      if (firstAid && !wasFirstAider) m += ' The first-aid allowance will be paid in every pay run from the next one.';
      if (!firstAid && wasFirstAider) m += ' The first-aid allowance stops from the next pay run.';
      if (fundState === 'ready' && fund !== storedFund) {
        m += fund
          ? ` Superannuation fund recorded as ${fund}.`
          : ' The superannuation fund has been cleared, so contributions have no recorded destination until one is entered.';
      }
      /* Each of these is money, so each one is said back. "Saved" is not an
         adequate answer to somebody who has just put a person on a salary. */
      if (fundState === 'ready') {
        if (pay.payBasis !== storedPay.payBasis) {
          m += pay.payBasis === 'salary'
            ? ' Paid from an annual salary from the next pay run, pro-rata on the position FTE, with award overtime and penalties still applying on top.'
            : ' Paid from timesheets from the next pay run — no payslip is produced for a period with no timesheet in it.';
        } else if (pay.payBasis === 'salary' && pay.annualSalary.trim() !== storedPay.annualSalary) {
          m += ' The new salary applies from the next pay run.';
        }
        if (clearAccount) m += ' The bank account has been removed, so this person will be left out of a bank file until one is entered — which the file refuses to do rather than paying everybody else.';
        else if (newAccount.trim()) m += ' The bank account has been replaced; the next bank file pays into the new one.';
      }
      onSaved(m);
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }

  const recordRow = (k: string, v: any) => (
    <div className="lg-flex lg-justify-between lg-gap-4 lg-fs-md lg-organisation-workspace__position-rail-ruled">
      <span className="lg-text-muted">{k}</span><span className="lg-fw-600 lg-text-right">{v || '—'}</span>
    </div>
  );

  const subtitle = `${emp.employeeNumber}${emp.positionTitle ? ` · ${emp.positionTitle}` : ' · unplaced'}`;

  // A user without people.edit gets the record itself rather than a form whose
  // Save would come back 403. Same drawer, same reading order, no dead controls.
  if (!canEdit) return (
    <ActionDrawer width={560} title={emp.name || 'Employee'} onClose={onClose}
      footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      <div className="lg-mb-2 lg-organisation-workspace__position-rail-eyebrow">Employee record</div>
      {recordRow('Employee number', emp.employeeNumber)}
      {recordRow('Name', emp.name)}
      {recordRow('Email', emp.email)}
      {recordRow('Position', emp.positionTitle || 'Unplaced')}
      {recordRow('Status', (emp.status || '').replace(/_/g, ' '))}
      {/* Shown here as well because it is the one thing on this record that is
          worth knowing in an emergency, and the register returns it. The fund is
          not listed, and not fetched either: reading it needs People edit, which
          is exactly what this reader does not have. */}
      {recordRow('First-aid nomination', emp.isFirstAider === true ? 'Nominated first-aider' : 'Not nominated')}
      <RegisterLink kind="employee" id={emp.id} canEdit={false} />
      <p className="lg-fs-md lg-text-muted lg-mt-4 lg-organisation-workspace__employee-drawer-para">
        Seeing or correcting the superannuation fund, and changing anything else on an employee record
        including the first-aid nomination, needs the People edit authority. Ask whoever administers
        your access if you need it.
      </p>
    </ActionDrawer>
  );

  return (
    <ActionDrawer width={560} title={emp.name || 'Employee'} onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-4">{subtitle}</div>
      <RegisterLink kind="employee" id={emp.id} canEdit />

      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <Field label="Given name(s)">
            <input className="lg-organisation-workspace__employee-drawer-inp-input" value={firstName} onChange={(e) => setFirstName(e.target.value)} required aria-required="true" autoComplete="off" />
          </Field>
        </div>
        <div className="lg-flex-1">
          <Field label="Family name">
            <input className="lg-organisation-workspace__employee-drawer-inp-input" value={lastName} onChange={(e) => setLastName(e.target.value)} required aria-required="true" autoComplete="off" />
          </Field>
        </div>
      </div>
      <p className="lg-fs-sm lg-text-muted lg-organisation-workspace__employee-drawer-para-2">
        Both halves are held separately on the employee record. The register sorts and searches by the family name.
      </p>

      <Field label="Email">
        <input className="lg-organisation-workspace__employee-drawer-inp-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@council.nsw.gov.au" autoComplete="off" />
      </Field>

      {/* ---- The two fields that are not a typo correction ------------------
          A name or an email is a clerical fix. These two move money, so each one
          says what it does in a sentence before the officer touches it, inside a
          band that is marked "Affects pay" in words. The colour is the same
          amber this app already uses for a caution and it carries none of the
          meaning on its own. */}
      <div className="lg-mb-1 lg-organisation-workspace__employee-drawer-panel">
        <div className="lg-fs-xs lg-fw-800 lg-uppercase lg-mb-3 lg-organisation-workspace__employee-drawer-tone">Affects pay</div>

        {/* The box is read-only until the recorded fund arrives, and stays
            read-only if it never does. Read-only rather than disabled on
            purpose: a disabled input drops out of the tab order and is skipped
            by a screen reader, so somebody working through the drawer by keyboard
            would never learn the field was there at all, let alone why it was
            not accepting anything. Read-only keeps it reachable and announced,
            and the sentence below says which of the two states it is in. */}
        <Field label="Superannuation fund">
          <input
            className={`lg-organisation-workspace__input-i18 ${((fundState === 'ready')) ? '' : 'lg-organisation-workspace__input-i18--v1b'}`}
            value={superFund}
            onChange={(e) => setSuperFund(e.target.value)}
            readOnly={fundState !== 'ready'}
            aria-busy={fundState === 'loading'}
            aria-describedby="employee-super-fund-help employee-super-fund-state"
            placeholder="e.g. Active Super"
            autoComplete="off"
          />
        </Field>
        {/* The fund does not change the amount. Every pay run calculates the
            employer contribution on the gross either way; the fund records WHERE
            that money is to be sent. Blank or wrong means a contribution is
            computed with no correct destination, which is the kind of error only
            found when the employee asks why their fund is empty.
            The box now opens showing what is recorded, read from
            GET /api/org/employees/:id at people.edit rather than from the staff
            register, which any people.view holder can load and which therefore
            must never carry a fund. Because the value is in hand, an empty box
            is a real instruction and clearing one works. That is also why the
            box is inert until the read lands: an empty box nobody filled in
            would otherwise wipe a fund on a save meant to fix a surname. */}
        <p id="employee-super-fund-help" className="lg-fs-sm lg-text-ink lg-organisation-workspace__employee-drawer-para-3">
          Where this employee's compulsory employer contributions{award.superRate ? ` (${award.superRate.display} of gross)` : ''} are sent.
          The contribution is calculated on every pay run whether or not a fund is recorded, so a blank or
          wrong fund means money with nowhere correct to go. Clearing the box and saving removes the
          recorded fund.
        </p>
        {/* Always in the page so it is announced when it fills, for the same
            reason as the first-aid one below. */}
        <div id="employee-super-fund-state" role="status" aria-live="polite" className="lg-organisation-workspace__employee-drawer-box">
          {fundState === 'loading' && (
            <p className="lg-fs-sm lg-text-muted lg-m-0 lg-organisation-workspace__employee-drawer-para-4">
              Reading the recorded fund. The box cannot be edited until it arrives.
            </p>
          )}
          {fundState === 'unavailable' && (
            <p className="lg-fs-sm lg-fw-600 lg-m-0 lg-organisation-workspace__employee-drawer-para-5">
              The recorded fund could not be read, so it cannot be changed here now. Saving will leave it
              exactly as it is. Close the drawer and open it again to try once more.
            </p>
          )}
          {fundState === 'ready' && !superFund.trim() && storedFund && (
            <p className="lg-fs-sm lg-fw-600 lg-m-0 lg-organisation-workspace__employee-drawer-para-6">
              Saving now removes the recorded fund ({storedFund}), leaving contributions with no destination.
            </p>
          )}
          {fundState === 'ready' && !superFund.trim() && !storedFund && (
            <p className="lg-fs-sm lg-text-muted lg-m-0 lg-organisation-workspace__employee-drawer-para-4">
              No fund is recorded for this employee.
            </p>
          )}
        </div>

        {/* ---- First-aid nomination -----------------------------------------
            This is an allowance, paid every pay run to a nominated first-aider
            (payroll adds a "First-aid allowance" line whenever the flag is set),
            so leaving the box in the wrong state stops or starts real money.
            That is safe to put in one tick box only because the register now
            returns the recorded flag: the box opens showing what is true, and an
            officer here to fix a surname saves it back unchanged. It was three
            radio buttons for as long as the register did not return it, because
            an unticked box for an unknown value would have quietly cancelled the
            allowance of whoever was being paid it. */}
        <fieldset className="lg-p-0 lg-m-0 lg-organisation-workspace__employee-drawer-fieldset">
          <legend className="lg-fs-sm lg-fw-700 lg-p-0 lg-mb-2 lg-organisation-workspace__position-rail-tone">First-aid nomination</legend>
          <p className="lg-fs-sm lg-text-ink lg-organisation-workspace__employee-drawer-para-7">
            A nominated first-aider is paid the first-aid allowance{award.firstAid ? ` of ${award.firstAid.display} a week` : ''} in every pay run.
            Nominating someone starts that payment; removing the nomination stops it.
            {award.firstAid?.clause ? ` Award ${award.firstAid.clause}.` : ''}
          </p>
          <label className="lg-flex lg-items-start lg-gap-2 lg-fs-md lg-text-ink lg-pointer lg-organisation-workspace__employee-drawer-label">
            <input type="checkbox" checked={firstAid} onChange={(e) => setFirstAid(e.target.checked)} className="lg-mt-1" />
            <span>Nominated first-aider</span>
          </label>
          {/* The change is named before it is saved, so the consequence is read
              at the moment it is chosen and not only in the confirmation. The
              live region is always in the DOM and only the sentence inside it
              comes and goes: a region inserted at the same moment as its text is
              often not announced, and this is the one thing on the screen that
              has to reach somebody who cannot see the tick move. */}
          <div role="status" aria-live="polite">
            {firstAid !== wasFirstAider && (
              <p className="lg-fs-sm lg-fw-600 lg-organisation-workspace__employee-drawer-para-8">
                {firstAid
                  ? 'Saving starts the first-aid allowance from the next pay run.'
                  : 'Saving stops the first-aid allowance from the next pay run.'}
              </p>
            )}
          </div>
        </fieldset>
      </div>

      {/* ---- How this person is paid, and where it goes --------------------
          A second band rather than more fields in the first, because these are
          not an allowance: they decide whether a payslip is produced at all and
          which account the money lands in. Same amber, same words, same rule
          about the record having to arrive first. */}
      <div className="lg-mt-4 lg-organisation-workspace__employee-drawer-panel">
        <div className="lg-fs-xs lg-fw-800 lg-uppercase lg-mb-3 lg-organisation-workspace__employee-drawer-tone">How this person is paid</div>

        <fieldset className="lg-p-0 lg-organisation-workspace__employee-drawer-fieldset-2" disabled={fundState !== 'ready'}>
          <legend className="lg-fs-sm lg-fw-700 lg-p-0 lg-mb-2 lg-organisation-workspace__position-rail-tone">Pay basis</legend>
          <p className="lg-fs-sm lg-text-ink lg-organisation-workspace__employee-drawer-para-7">
            Where the ordinary pay comes from. It is not a kind of employee: a salaried officer who works a
            public holiday still gets the award penalty, from the same engine. Somebody on a salary is paid
            even in a period with no timesheet; somebody on timesheets is not paid at all without one.
          </p>
          {[
            { v: 'timesheet', t: 'From timesheets', d: 'Hours come off a submitted timesheet each period.' },
            { v: 'salary', t: 'From an annual salary', d: 'Spread over the period and pro-rata on the position FTE.' },
          ].map((o) => (
            <label key={o.v} className="lg-flex lg-items-start lg-gap-2 lg-fs-md lg-text-ink lg-pointer lg-mb-2 lg-organisation-workspace__employee-drawer-label">
              <input type="radio" name="employee-pay-basis" value={o.v} checked={pay.payBasis === o.v}
                onChange={() => setPay((p) => ({ ...p, payBasis: o.v }))} className="lg-mt-1" />
              <span><b>{o.t}</b><br /><span className="lg-text-muted lg-fs-sm">{o.d}</span></span>
            </label>
          ))}
        </fieldset>

        {pay.payBasis === 'salary' && (
          <>
            <Field label="Annual salary (full time)">
              <input className={`lg-organisation-workspace__input-i18 ${((fundState === 'ready')) ? '' : 'lg-organisation-workspace__input-i19--v1b'}`} value={pay.annualSalary}
                readOnly={fundState !== 'ready'} inputMode="decimal" autoComplete="off" placeholder="e.g. 118000"
                onChange={(e) => setPay((p) => ({ ...p, annualSalary: e.target.value }))} />
            </Field>
            <p className="lg-fs-sm lg-text-ink lg-organisation-workspace__employee-drawer-para-9">
              The full-time figure. A position at less than full time is paid its share of it, so enter the
              salary the job carries rather than what this person receives. Without a figure they would not
              appear in a pay run at all, and nothing on the screen would say why.
            </p>
          </>
        )}

        <div className="lg-flex lg-gap-3">
          <div className="lg-organisation-workspace__employee-drawer-w-130">
            <Field label="BSB">
              <input className={`lg-organisation-workspace__input-i18 ${((fundState === 'ready')) ? '' : 'lg-organisation-workspace__input-i20--v1b'}`} value={pay.bankBsb}
                readOnly={fundState !== 'ready'} autoComplete="off" placeholder="012-345"
                onChange={(e) => setPay((p) => ({ ...p, bankBsb: e.target.value }))} />
            </Field>
          </div>
          <div className="lg-flex-1">
            <Field label="Account name">
              <input className={`lg-organisation-workspace__input-i18 ${((fundState === 'ready')) ? '' : 'lg-organisation-workspace__input-i21--v1b'}`} value={pay.bankAccountName}
                readOnly={fundState !== 'ready'} autoComplete="off" placeholder="as it appears at the bank"
                onChange={(e) => setPay((p) => ({ ...p, bankAccountName: e.target.value }))} />
            </Field>
          </div>
        </div>

        <Field label={storedPay.bankAccountMasked ? 'Replace the account number' : 'Account number'}>
          <input className={`lg-organisation-workspace__input-i18 ${((fundState === 'ready' && !clearAccount)) ? '' : 'lg-organisation-workspace__input-i22--v1b'}`}
            value={newAccount} readOnly={fundState !== 'ready' || clearAccount} autoComplete="off"
            aria-describedby="employee-bank-help"
            placeholder={storedPay.bankAccountMasked ? `on file: ${storedPay.bankAccountMasked} — leave blank to keep it` : 'five to nine digits'}
            onChange={(e) => setNewAccount(e.target.value)} />
        </Field>
        <p id="employee-bank-help" className="lg-fs-sm lg-text-ink lg-organisation-workspace__employee-drawer-para-10">
          Only the last three digits of a stored account are ever shown here. The file the bank reads is built
          on the server from the whole number, so it is never sent to a screen and there is nothing to keep by
          leaving this box as it was found. Type a whole new number to replace what is on file.
        </p>
        {storedPay.bankAccountMasked && (
          <label className="lg-flex lg-items-start lg-gap-2 lg-fs-md lg-text-ink lg-pointer lg-organisation-workspace__employee-drawer-label">
            <input type="checkbox" checked={clearAccount} disabled={fundState !== 'ready'}
              onChange={(e) => { setClearAccount(e.target.checked); if (e.target.checked) setNewAccount(''); }} className="lg-mt-1" />
            <span>Remove the stored account altogether</span>
          </label>
        )}
        <div role="status" aria-live="polite">
          {clearAccount && (
            <p className="lg-fs-sm lg-fw-600 lg-organisation-workspace__employee-drawer-para-8">
              Saving removes the account. A bank file will then be refused until one is entered, rather than
              produced without this person in it.
            </p>
          )}
        </div>
      </div>
    </ActionDrawer>
  );
}

// ---- editing drawers (authority: people.edit) ------------------------------
/* Build 38 (Changes for Claude version 8): "Some of the forms (example: New position form) open on
   the left hand side of the screen". These forms opened in a panel of this module's own; they now
   open through the shared Drawer like every other form: a new record as a page where Create
   Customer opens, an existing one beside the screen. */
function Drawer({ title, children, onClose, width, footer }: { title: string; children: any; onClose: () => void; width?: number; footer?: any }) {
  return <ActionDrawer title={title} width={width ?? 620} onClose={onClose} footer={footer}>{children}</ActionDrawer>;
}
function Field({ label, children }: { label: string; children: any }) {
  return <label className="lg-block lg-mb-4"><div className="lg-fs-sm lg-fw-700 lg-mb-1 lg-organisation-workspace__position-rail-tone">{label}</div>{children}</label>;
}

function PositionEditor({ pos, onClose, onSaved }: { pos: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(() => pos ? {
    id: pos.id, title: pos.title || '', grade: pos.grade || '', step: pos.step ?? '', costCentre: pos.costCentre || '',
    orgUnitId: pos.orgUnitId || '', reportsToId: pos.reportsToId || '', purchaseLimit: pos.purchaseLimit ?? 0,
    approvesLeave: !!pos.approvesLeave, approvesTimesheets: !!pos.approvesTimesheets, employmentType: pos.employmentType || 'permanent',
  } : { title: '', grade: '', step: '', costCentre: '', orgUnitId: '', reportsToId: '', purchaseLimit: 0, approvesLeave: false, approvesTimesheets: false, employmentType: 'permanent' });
  const [units, setUnits] = useState<any[]>([]);
  const [positions, setPositions] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Both pickers were swallowed, so a failed load left "Unassigned" and "None
  // (top of tree)" as the only choices and a position was created outside the
  // structure with nothing said about why the lists were empty.
  useEffect(() => { api.orgUnits().then(setUnits).catch((e: any) => setErr(String(e.message || e))); api.orgPositionPicker().then(setPositions).catch((e: any) => setErr(String(e.message || e))); }, []);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() {
    if (!f.title.trim()) { setErr('A position title is required.'); return; }
    setBusy(true); setErr(null);
    try {
      const r: any = await api.orgSavePosition({ ...f, step: f.step === '' ? null : Number(f.step), purchaseLimit: Number(f.purchaseLimit) || 0 });
      // Held for approval (WP04.09): nothing has changed yet, and the officer is told so.
      if (r?.held) { setHeld(`Your council approves position changes before they are made. The change (${(r.held.changed || []).join(', ')}) is waiting for approval under ${r.held.reference}, and the position is as it was until it is approved.`); return; }
      onSaved();
    }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  const [held, setHeld] = useState<string | null>(null);
  return (
    <Drawer title={pos ? 'Edit position' : 'New position'} onClose={held ? onSaved : onClose}>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {held && <div className="lg-banner lg-mb-3" role="status">{held}</div>}
      <Field label="Position title"><input className="lg-organisation-workspace__employee-drawer-inp-input" value={f.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. Coordinator Payroll" /></Field>
      <Field label="Team / unit">
        <select className="lg-organisation-workspace__employee-drawer-inp-input" value={f.orgUnitId} onChange={(e) => set('orgUnitId', e.target.value)}>
          <option value="">— Unassigned —</option>
          {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </Field>
      <Field label="Reports to">
        <select className="lg-organisation-workspace__employee-drawer-inp-input" value={f.reportsToId} onChange={(e) => set('reportsToId', e.target.value)}>
          <option value="">— None (top of tree) —</option>
          {positions.filter((p) => p.id !== f.id).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select>
      </Field>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><Field label="Grade"><input className="lg-organisation-workspace__employee-drawer-inp-input" value={f.grade} onChange={(e) => set('grade', e.target.value)} placeholder="Grade 5" /></Field></div>
        <div className="lg-organisation-workspace__position-editor-w-90"><Field label="Step"><input className="lg-organisation-workspace__employee-drawer-inp-input" value={f.step} onChange={(e) => set('step', e.target.value)} placeholder="3" /></Field></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><Field label="Cost centre"><input className="lg-organisation-workspace__employee-drawer-inp-input" value={f.costCentre} onChange={(e) => set('costCentre', e.target.value)} placeholder="2100" /></Field></div>
        <div className="lg-flex-1"><Field label="Employment type">
          <select className="lg-organisation-workspace__employee-drawer-inp-input" value={f.employmentType} onChange={(e) => set('employmentType', e.target.value)}>
            {['permanent', 'temporary', 'casual', 'contract'].map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}
          </select>
        </Field></div>
      </div>
      <Field label="Purchase approval limit ($)"><input className="lg-organisation-workspace__employee-drawer-inp-input" value={f.purchaseLimit} onChange={(e) => set('purchaseLimit', e.target.value)} placeholder="0" /></Field>
      <label className="lg-flex lg-items-center lg-gap-2 lg-mb-3 lg-fs-md"><input type="checkbox" checked={f.approvesLeave} onChange={(e) => set('approvesLeave', e.target.checked)} /> Approves leave for direct reports</label>
      <label className="lg-flex lg-items-center lg-gap-2 lg-mb-5 lg-fs-md"><input type="checkbox" checked={f.approvesTimesheets} onChange={(e) => set('approvesTimesheets', e.target.checked)} /> Approves team timesheets</label>
      <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Saving…' : pos ? 'Save changes' : 'Create position'}</button>
    </Drawer>
  );
}

function IncumbentEditor({ positionId, positionTitle, onClose, onSaved }: { positionId: string; positionTitle: string; onClose: () => void; onSaved: () => void }) {
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [people, setPeople] = useState<any[]>([]);
  const [employeeId, setEmployeeId] = useState('');
  const [nf, setNf] = useState<any>({ firstName: '', lastName: '', email: '', isFirstAider: false });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Swallowed before: a failed load left the "choose a person" list empty and
  // the only route left was creating a duplicate employee record.
  useEffect(() => { api.orgPeople().then(setPeople).catch((e: any) => setErr(String(e.message || e))); }, []);
  async function save() {
    setBusy(true); setErr(null);
    try {
      if (mode === 'existing') {
        if (!employeeId) { setErr('Choose a person to appoint.'); setBusy(false); return; }
        await api.orgAssignIncumbent(positionId, { employeeId });
      } else {
        if (!nf.firstName.trim() || !nf.lastName.trim()) { setErr('Enter a first and last name.'); setBusy(false); return; }
        await api.orgAssignIncumbent(positionId, nf);
      }
      onSaved();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title={`Appoint to ${positionTitle}`} onClose={onClose}>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-mb-4">
        <button className={`${((mode === 'existing')) ? 'lg-organisation-workspace__button-i23--v1a' : 'lg-organisation-workspace__button-i23--v1b'}`} onClick={() => setMode('existing')}>Existing employee</button>
        <button className={`${((mode === 'new')) ? 'lg-organisation-workspace__button-i24--v1a' : 'lg-organisation-workspace__button-i24--v1b'}`} onClick={() => setMode('new')}>New hire</button>
      </div>
      {mode === 'existing' ? (
        <Field label="Employee">
          <select className="lg-organisation-workspace__employee-drawer-inp-input" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">— Select a person —</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeNumber}){p.positionTitle ? ` · currently ${p.positionTitle}` : ' · unplaced'}</option>)}
          </select>
        </Field>
      ) : (
        <>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><Field label="First name"><input className="lg-organisation-workspace__employee-drawer-inp-input" value={nf.firstName} onChange={(e) => setNf({ ...nf, firstName: e.target.value })} /></Field></div>
            <div className="lg-flex-1"><Field label="Last name"><input className="lg-organisation-workspace__employee-drawer-inp-input" value={nf.lastName} onChange={(e) => setNf({ ...nf, lastName: e.target.value })} /></Field></div>
          </div>
          <Field label="Email"><input className="lg-organisation-workspace__employee-drawer-inp-input" value={nf.email} onChange={(e) => setNf({ ...nf, email: e.target.value })} placeholder="name@council.nsw.gov.au" /></Field>
          <label className="lg-flex lg-items-center lg-gap-2 lg-mb-5 lg-fs-md"><input type="checkbox" checked={nf.isFirstAider} onChange={(e) => setNf({ ...nf, isFirstAider: e.target.checked })} /> Nominated first-aider (award allowance)</label>
        </>
      )}
      <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Appoint to position'}</button>
    </Drawer>
  );
}

// The approvals inbox, its delegations and its paths are ApprovalsWorkspace.tsx.

// ---- little style helpers ----
function kpi(label: string, value: any, sub: string) {
  return <div className="lg-flex-1 lg-organisation-workspace__panel"><div className="lg-organisation-workspace__position-rail-eyebrow">{label}</div><div className="lg-fw-800 lg-mt-1 lg-organisation-workspace__structure-box-3">{value}</div><div className="lg-fs-sm lg-text-muted">{sub}</div></div>;
}
function fileGlyph() { return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></svg>; }
function initials(name?: string) { return (name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·'; }
function abbr(name: string) { return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase(); }
function OffboardModal({ employeeId, name, onClose, onSaved }: { employeeId: string; name: string; onClose: () => void; onSaved: () => void }) {
  const [lastDay, setLastDay] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  async function save() {
    if (await ask({
      title: `Offboard ${name}?`,
      consequence: 'They are marked terminated, removed from their position (which then shows as vacant) and a standard exit checklist is raised for equipment, access, final pay and the exit interview. Reversing it means reinstating the employee and reassigning the position by hand.',
      confirmLabel: 'Offboard and create checklist',
      danger: true,
    }) === null) return;
    setBusy(true); setErr(null);
    try { await api.orgOffboard(employeeId, { lastDay: lastDay || undefined, reason: reason || undefined }); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <Drawer title={`Offboard ${name || 'employee'}`} onClose={onClose}>
      {confirmNode}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-4 lg-organisation-workspace__employee-drawer-para-4">Records the separation and raises a standard exit checklist (equipment, access, final pay, exit interview).</div>
      <Field label="Last day worked"><DateInput type="date" className="lg-organisation-workspace__dateinput-i25" wrapClassName="lg-date-input--fill lg-organisation-workspace__dateinput-wrap-i25" value={lastDay} onChange={(e) => setLastDay(e.target.value)} /></Field>
      <Field label="Reason">
        <select className="lg-organisation-workspace__employee-drawer-inp-input" value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">— Select —</option>
          {['Resignation', 'Retirement', 'End of contract', 'Redundancy', 'Dismissal', 'Other'].map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </Field>
      <button className="lg-btn lg-w-full lg-organisation-workspace__offboard-modal-btn" disabled={busy} onClick={save}>{busy ? 'Offboarding…' : 'Offboard and create checklist'}</button>
    </Drawer>
  );
}

function OffboardingView({ canEdit }: { canEdit: boolean }) {
  const [cases, setCases] = useState<any[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [starting, setStarting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.orgOffboardingCases().then(setCases).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  /* Kept apart from `err`: `err` replaces the whole screen, which is right for a
     register that could not be loaded and wrong for one refused tick. */
  const [taskErr, setTaskErr] = useState<string | null>(null);
  useEffect(() => { if (openId) api.orgOffboardingCase(openId).then(setDetail).catch((e: any) => setTaskErr(String(e.message || e))); else setDetail(null); }, [openId]);
  /* This write had NO catch. Ticking a checklist item off an offboarding case
     (return the laptop, revoke the building pass, final pay) fired the save and
     re-read the case; when the server refused, the rejection went nowhere and
     the re-read simply put the tick back where it was. The officer watched a box
     they had just ticked quietly untick itself, with nothing said. On an
     offboarding checklist that is a building pass believed to be revoked. */
  async function toggle(taskId: string, done: boolean) {
    setTaskErr(null);
    try { await api.orgSetOffboardTask(taskId, done); }
    catch (e: any) { setTaskErr(String(e.message || e)); }
    finally { if (openId) api.orgOffboardingCase(openId).then(setDetail).catch(() => { /* the error above is the one that matters */ }); load(); }
  }

  if (err) return <div className="lg-err lg-m-4" role="alert">{err}</div>;
  return (
    <div className="lg-p-5">
      {taskErr && <div className="lg-err lg-mb-3" role="alert">{taskErr}</div>}
      {canEdit && <div className="lg-flex lg-justify-end lg-mb-3"><button className="lg-btn" onClick={() => setStarting(true)}>Start offboarding</button></div>}
      <div className="lg-organisation-workspace__structure-panel">
        <div className="lg-fw-700 lg-fs-base lg-organisation-workspace__structure-ruled">Offboarding in progress</div>
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Employee</th><th className="lg-th--last">Last day</th><th className="lg-th--last">Reason</th><th className="lg-th--last">Checklist</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {cases.map((cs) => (
              <tr key={cs.id}>
                <td className="lg-td"><b>{cs.employeeName}</b> <span className="lg-text-muted lg-fs-xs">{cs.employeeNumber}</span></td>
                <td className="lg-td">{cs.lastDay || '—'}</td>
                <td className="lg-td">{cs.reason || '—'}</td>
                <td className="lg-td">{cs.doneCount}/{cs.taskCount} done</td>
                <td className="lg-td">{cs.status === 'complete' ? good('Complete') : warn('In progress')}</td>
                <td className="lg-td lg-text-right" ><button className="lg-organisation-workspace__offboarding-view-mini-link" onClick={() => setOpenId(cs.id)}>Open</button></td>
              </tr>
            ))}
            {cases.length === 0 && <tr><td className="lg-td lg-text-muted" colSpan={6}>No offboarding in progress. Start one, or use “Offboard” on a position.</td></tr>}
          </tbody>
        </table>
      </div>

      {detail && (
        <div className="lg-flex lg-justify-end lg-organisation-workspace__drawer-layer" onClick={() => setOpenId(null)}>
          <div className="lg-organisation-workspace__offboarding-view-box" onClick={(e) => e.stopPropagation()}>
            <div className="lg-text-white lg-flex lg-justify-between lg-organisation-workspace__offboarding-view-box-2">
              <div><div className="lg-fs-lg lg-fw-800">{detail.employeeName}</div><div className="lg-fs-sm lg-organisation-workspace__offboarding-view-box-3">{detail.positionTitle || ''}{detail.lastDay ? ` · last day ${detail.lastDay}` : ''}</div></div>
              <button onClick={() => setOpenId(null)} className="lg-text-white lg-pointer lg-fw-700 lg-fs-sm lg-organisation-workspace__drawer-btn">Close</button>
            </div>
            <div className="lg-p-5">
              <div className="lg-mb-3 lg-organisation-workspace__position-rail-eyebrow">Exit checklist</div>
              <div className="lg-flex lg-col lg-gap-2">
                {(detail.tasks || []).map((t: any) => (
                  <label key={t.id} className={`lg-flex lg-items-center lg-gap-3 lg-organisation-workspace__offboarding-view-label ${(canEdit) ? 'lg-organisation-workspace__label-i12--v1a' : 'lg-organisation-workspace__label-i12--v1b'}`}>
                    <input type="checkbox" checked={t.isDone} disabled={!canEdit} onChange={(e) => toggle(t.id, e.target.checked)} />
                    <div><div className={`lg-fs-md lg-fw-600 ${(t.isDone) ? 'lg-organisation-workspace__div-i13--v1a' : 'lg-organisation-workspace__div-i13--v1b'}`}>{t.label}</div><div className="lg-fs-xs lg-text-muted">{t.category}</div></div>
                  </label>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {starting && <StartOffboardModal onClose={() => setStarting(false)} onSaved={() => { setStarting(false); load(); }} />}
    </div>
  );
}

function StartOffboardModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [people, setPeople] = useState<any[]>([]);
  const [employeeId, setEmployeeId] = useState('');
  const [lastDay, setLastDay] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Swallowed before: a failed load left the employee list empty and offboarding
  // could not be started, with nothing on screen saying why.
  useEffect(() => { api.orgPeople().then(setPeople).catch((e: any) => setErr(String(e.message || e))); }, []);
  async function save() {
    if (!employeeId) { setErr('Choose an employee.'); return; }
    setBusy(true); setErr(null);
    try { await api.orgOffboard(employeeId, { lastDay: lastDay || undefined, reason: reason || undefined }); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <Drawer title="Start offboarding" onClose={onClose}>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <Field label="Employee">
        <select className="lg-organisation-workspace__employee-drawer-inp-input" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
          <option value="">— Select a person —</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeNumber}){p.positionTitle ? ` · ${p.positionTitle}` : ''}</option>)}
        </select>
      </Field>
      <Field label="Last day worked"><DateInput type="date" className="lg-organisation-workspace__dateinput-i25" wrapClassName="lg-date-input--fill lg-organisation-workspace__dateinput-wrap-i26" value={lastDay} onChange={(e) => setLastDay(e.target.value)} /></Field>
      <Field label="Reason">
        <select className="lg-organisation-workspace__employee-drawer-inp-input" value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">— Select —</option>
          {['Resignation', 'Retirement', 'End of contract', 'Redundancy', 'Dismissal', 'Other'].map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </Field>
      <button className="lg-btn lg-w-full lg-organisation-workspace__offboard-modal-btn" disabled={busy} onClick={save}>{busy ? 'Offboarding…' : 'Offboard and create checklist'}</button>
    </Drawer>
  );
}

