import { ResidentApplicationsPanel } from './ResidentApplicationsPanel';
import { useEffect, useState } from 'react';
import { AgencyMessagesPanel, RegistryFileButton } from './AgencyConnections';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { PURPLE, MUT, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { Drawer } from './Drawer';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { FileDocuments } from './FileDocuments';
import { KpiTiles, DashCard, DashTwoCol, Worklist, type KpiTile, type WorkItem } from './DashKit';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';
import { AnimalChanges } from './ResidentServices';

/* =============================================================================
 * COMPANION ANIMALS — the staff side.
 *
 * Five things on this screen are not cosmetic, and each one is a rule the
 * Companion Animals Act 1998 puts on the council rather than a preference:
 *
 *   IDENTIFICATION AND REGISTRATION ARE SHOWN SEPARATELY. A microchip is
 *   implanted by twelve weeks; registration happens by six months. An animal
 *   can be identified and unregistered, which is the commonest state a ranger
 *   meets, and the register says so rather than leaving a blank.
 *
 *   THE FEE IS NEVER TYPED. The officer picks the category and the screen asks
 *   the server what it would cost, this year. A registration fee is set by the
 *   Regulation and part of what the council collects is remitted to the
 *   Companion Animals Fund, so a field somebody could type into is a field
 *   somebody types last year's figure into.
 *
 *   THE HOLDING PERIOD IS THE POUND SCREEN'S WHOLE SUBJECT. Seven days for an
 *   animal that cannot be identified, fourteen for one that can, and the screen
 *   shows which clock each animal is on and how long is left. Red is not
 *   decoration there: an animal past its period is one the council is holding
 *   with nothing on the record saying what it has decided.
 *
 *   A DECLARATION IS A PROCESS. The screen walks it: notice of intention,
 *   objection period, declaration, controls, revocation, appeal. The Declare
 *   button is not offered before the objection period closes, because a
 *   declaration made inside it is set aside on appeal with costs.
 *
 *   THE REGISTER THE COUNCIL DOES NOT RUN. Nothing here reaches the NSW
 *   Companion Animals Register. A lodgement is recorded with the reference the
 *   Office of Local Government's system gave back, and the screen says so where
 *   somebody would otherwise assume it had been sent.
 * ===========================================================================*/

export const ANIMAL_TABS: Array<{ key: string; label: string; perm?: string }> = [
  { key: 'dashboard', label: 'Animal Dashboard' },
  { key: 'register', label: 'Animal Register' },
  { key: 'apps', label: 'Applications from the App' },
  { key: 'renewals', label: 'Renewals Due' },
  { key: 'declarations', label: 'Dangerous Dog Declarations' },
  { key: 'incidents', label: 'Attacks & Nuisance' },
  { key: 'history', label: 'Warnings & History' },
  { key: 'pound', label: 'The Pound' },
  /* Owner, address and microchip changes told to the council in the app (21d). */
  { key: 'changes', label: 'Changes from the App' },
  { key: 'return', label: 'Annual Return' },
  { key: 'settings', label: 'Animal Settings', perm: 'animals.config' },
];
const TITLES: Record<string, string> = {
  dashboard: 'Dashboard', register: 'Register', apps: 'Applications from the App', renewals: 'Renewals Due',
  declarations: 'Declarations', incidents: 'Attacks & Nuisance', history: 'Warnings & History', pound: 'The Pound', changes: 'Changes from the App',
  return: 'Annual Return', settings: 'Settings',
};

const SPECIES: Record<string, string> = { dog: 'Dog', cat: 'Cat', other: 'Other' };
const DECL: Record<string, string> = { dangerous: 'Dangerous', menacing: 'Menacing', restricted: 'Restricted' };
const STAGE: Record<string, string> = {
  notice_of_intention: 'Notice of intention', declared: 'Declared', revoked: 'Revoked',
  lapsed: 'Lapsed', set_aside: 'Set aside on appeal',
};
const INCIDENT: Record<string, string> = {
  attack_person: 'Attack on a person', attack_animal: 'Attack on an animal', rush: 'Rush',
  nuisance_barking: 'Barking', nuisance_roaming: 'Roaming', faeces: 'Faeces', other: 'Other',
};
const SEIZE_REASON: Record<string, string> = {
  roaming: 'Roaming at large', attack: 'After an attack', nuisance: 'Nuisance',
  surrendered: 'Surrendered by the owner', abandoned: 'Abandoned', unregistered: 'Unregistered',
  court_order: 'Court order', other: 'Other',
};
const OUTCOME: Record<string, string> = {
  reclaimed: 'Reclaimed by the owner', rehomed: 'Rehomed', transferred: 'Transferred',
  euthanased: 'Euthanased', died: 'Died', escaped: 'Escaped', released_no_fee: 'Released, no fee',
};
const nowLocalDate = () => new Date().toISOString().slice(0, 10);

export function AnimalsWorkspace({ tab = 'dashboard', canEdit = true, canDeclare = false, canImpound = false, canConfig = false }: {
  tab?: string; canEdit?: boolean; canDeclare?: boolean; canImpound?: boolean; canConfig?: boolean;
}) {
  const [t, setT] = useState(tab);
  const [regFilter, setRegFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const goRegister = (f: string) => { setRegFilter(f); setT('register'); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Companion Animals', TITLES[t] || 'Register')} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard onRegister={goRegister} onPound={() => setT('pound')}
          onDeclarations={() => setT('declarations')} onIncidents={() => setT('incidents')} onRenewals={() => setT('renewals')} />}
        {t === 'register' && <Register key={regFilter} canEdit={canEdit} initialFilter={regFilter} onOpen={setOpen} />}
        {t === 'apps' && <ResidentApplicationsPanel queue="animals" canEdit={canEdit} />}
        {t === 'renewals' && <Renewals canEdit={canEdit} onOpen={setOpen} />}
        {t === 'declarations' && <Declarations canDeclare={canDeclare} onOpen={setOpen} />}
        {t === 'incidents' && <Incidents canEdit={canEdit} onOpen={setOpen} />}
        {t === 'history' && <WarningsHistory />}
        {t === 'pound' && <Pound canImpound={canImpound} onOpen={setOpen} />}
        {t === 'changes' && <AnimalChanges canEdit={canEdit} canConfig={canConfig} />}
        {t === 'return' && <AnnualReturn />}
        {t === 'settings' && <Settings canConfig={canConfig} />}
      </div>
      {open && <AnimalDrawer id={open} canEdit={canEdit} canDeclare={canDeclare} onClose={() => setOpen(null)} />}
    </div>
  );
}

// ===========================================================================
// DASHBOARD
// ===========================================================================
function Dashboard({ onRegister, onPound, onDeclarations, onIncidents, onRenewals }: {
  onRegister: (f: string) => void; onPound: () => void; onDeclarations: () => void;
  onIncidents: () => void; onRenewals: () => void;
}) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [cats, setCats] = useState<any[] | null>(null);
  useEffect(() => { api.animalSummary().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  /* HOW MANY CATEGORIES CAN ACTUALLY TAKE A REGISTRATION. The categories ship
     with no figures, so in a council's first month this is the most useful
     number on the screen, and after it the number is uninteresting and stays
     out of the way. A NIL figure counts as priced, because two categories are
     exempt under the Act. */
  useEffect(() => { api.animalCategories().then(setCats).catch(() => setCats(null)); }, []);
  if (err) return <div className="lg-err" role="alert">The animal dashboard could not be loaded, so none of its figures are shown. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;

  const tiles: KpiTile[] = [
    { label: 'On the register', value: d.active, onClick: () => onRegister(''), context: `${d.dogs} dogs, ${d.cats} cats` },
    { label: 'Not registered', value: d.notRegistered, onClick: () => onRegister('unregistered'), severity: Number(d.notRegistered) > 0 ? 'warn' : undefined, context: 'identified or not, no lifetime registration' },
    { label: 'In the pound', value: d.inPound, onClick: onPound, severity: Number(d.pastHolding) > 0 ? 'crit' : undefined, context: Number(d.pastHolding) > 0 ? `${d.pastHolding} past the holding period` : 'all inside the holding period' },
    { label: 'Declared dogs', value: d.declared, onClick: onDeclarations, context: `${d.intentions} notice(s) of intention open` },
  ];

  const work: WorkItem[] = [
    { title: 'Held past the statutory period', meta: 'an animal the council is holding with nothing decided', tag: String(d.pastHolding || 0), tagKind: Number(d.pastHolding) > 0 ? 'crit' : 'info', onClick: onPound },
    { title: 'Owners to tell their animal is here', meta: 'identified, and nobody has rung them yet', tag: String(d.toNotify || 0), tagKind: Number(d.toNotify) > 0 ? 'warn' : 'info', onClick: onPound },
    { title: 'Enclosures not yet signed off', meta: 'declared dogs whose enclosure has never passed', tag: String(d.enclosureOutstanding || 0), tagKind: Number(d.enclosureOutstanding) > 0 ? 'warn' : 'info', onClick: onDeclarations },
    { title: 'Attacks not reported to the OLG', meta: 'in the last twelve months', tag: String(d.attacksNotReported || 0), tagKind: Number(d.attacksNotReported) > 0 ? 'warn' : 'info', onClick: onIncidents },
    { title: 'Open attack and nuisance reports', meta: 'nothing recorded as done yet', tag: String(d.openIncidents || 0), tagKind: 'info', onClick: onIncidents },
    { title: 'Annual permits expired', meta: 'a cat not desexed, or a declared dog', tag: String(d.permitsExpired || 0), tagKind: Number(d.permitsExpired) > 0 ? 'warn' : 'info', onClick: onRenewals },
  ];

  const identified = Math.max(0, Number(d.active) - Number(d.notIdentified));
  const priced = cats ? cats.filter((c) => c.priced).length : 0;
  return (
    <div>
      <KpiTiles items={tiles} />
      <DashTwoCol
        main={
          <DashCard title="Identification and registration, which are two different questions">
            <Lead tone="plain">
              An animal is <b>identified</b> when a microchip is implanted, by twelve weeks of age. It is
              <b> registered</b> later, by six months. Most of a council's work is on animals that are one and not the
              other, so the register counts them separately rather than showing a single tick.
            </Lead>
            <Bar label="Identified (microchipped)" n={identified} of={Number(d.active) || 1} colour="var(--lg-blue-500-2)" />
            <Bar label="Not identified" n={Number(d.notIdentified)} of={Number(d.active) || 1} colour="var(--lg-warning)" />
            <Bar label="Registered for life" n={Math.max(0, Number(d.active) - Number(d.notRegistered))} of={Number(d.active) || 1} colour="var(--lg-success)" />
            <Bar label="Not registered" n={Number(d.notRegistered)} of={Number(d.active) || 1} colour="var(--lg-danger)" />
            <div className="lg-mt-3 lg-fs-md lg-text-muted">
              Dogs {d.dogs} · Cats {d.cats} · Annual permits live {d.permitsLive} · Outstanding {fmtMoney(d.outstanding)}
            </div>
          </DashCard>
        }
        rail={<>
          <DashCard title="Waiting on the council" pad={false}>
            <Worklist items={work} />
          </DashCard>
          {cats && priced < cats.length && (
            <DashCard title="Registration categories ready to use">
              <div className="lg-fw-800 lg-text-warning lg-animals-workspace__dashboard-box">{priced} of {cats.length}</div>
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                A category with no figure for this financial year cannot take a registration. The figures are set by the
                Companion Animals Regulation and part of what a council collects is remitted to the Companion Animals
                Fund, so this product ships the categories with none of them filled in. Two of them are <b>nil</b>: a
                working dog on rural land and an assistance animal are exempt under the Act, and entering their nil
                figure is how a council shows the exemption was deliberate.
              </div>
            </DashCard>
          )}
          <DashCard title="Attacks on people" sub="in the last twelve months">
            <div className={`lg-fw-800 lg-animals-workspace__dashboard-box ${(Number(d.attacksOnPeople) > 0) ? 'lg-animals-workspace__div-i1--v1a' : 'lg-animals-workspace__div-i1--v1b'}`}>{d.attacksOnPeople}</div>
            <div className="lg-fs-md lg-text-muted lg-mt-1">
              Each one is reportable to the Office of Local Government, and each one is what a dangerous dog declaration
              rests on if it is appealed.
            </div>
          </DashCard>
        </>}
      />
    </div>
  );
}
function Bar({ label, n, of, colour }: { label: string; n: number; of: number; colour: string }) {
  return (
    <div className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
      <span className="lg-animals-workspace__bar-w-170 lg-animals-workspace__span-i2">{label}</span>
      <div className="lg-flex-1 lg-animals-workspace__bar-box">
        <div className="lg-animals-workspace__bar-h-10 lg-animals-workspace__div-i3" style={cssVars({ '--lg-animals-workspace-i3-width': cssPx(`${Math.min(100, (n / Math.max(1, of)) * 100)}%`), '--lg-animals-workspace-i3-background': cssPx(colour) })} />
      </div>
      <span className="lg-text-right lg-fw-700 lg-animals-workspace__bar-w-44">{n}</span>
    </div>
  );
}

// ===========================================================================
// THE REGISTER
// ===========================================================================
function Register({ canEdit, initialFilter = '', onOpen }: { canEdit: boolean; initialFilter?: string; onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [species, setSpecies] = useState('');
  const [status, setStatus] = useState('active');
  const [unregistered, setUnregistered] = useState(initialFilter === 'unregistered');
  const [search, setSearch] = useState('');
  const [key, setKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    const t = setTimeout(() => api.animalList({
      species: species || undefined, status: status || undefined,
      unregistered: unregistered ? 'true' : undefined, q: search.trim() || undefined,
    }).then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }), 180);
    return () => clearTimeout(t);
  }, [species, status, unregistered, search, key]);

  const cols: GridCol[] = [
    { key: 'animalNumber', label: 'Reference', width: 100, render: (r) => <b className="lg-text-brand">{r.animalNumber}</b> },
    { key: 'name', label: 'Name', render: (r) => r.name || '—' },
    { key: 'species', label: 'Species', width: 80, render: (r) => SPECIES[r.species] || r.species, value: (r) => r.species },
    { key: 'breed', label: 'Breed', render: (r) => r.breed || '—' },
    {
      key: 'microchipNumber', label: 'Microchip', width: 150,
      /* NOT A BLANK. "Not identified" is a state the Act cares about and a
         blank cell reads as missing data rather than as the thing a council has
         to act on. */
      render: (r) => r.microchipNumber || <span className="lg-text-warning">not identified</span>,
    },
    { key: 'isDesexed', label: 'Desexed', width: 80, render: (r) => (r.isDesexed ? 'Yes' : 'No'), value: (r) => (r.isDesexed ? 'yes' : 'no') },
    { key: 'ownerName', label: 'Owner', render: (r) => r.ownerName || '—' },
    {
      key: 'isRegistered', label: 'Registered', width: 110,
      render: (r) => (r.isRegistered
        ? <StatusChip status="registered" tone="good" label="For life" />
        : <StatusChip status="unregistered" tone="bad" label="No" />),
      value: (r) => (r.isRegistered ? 'yes' : 'no'),
    },
    {
      key: 'declaredAs', label: 'Declared', width: 100,
      render: (r) => (r.declaredAs ? <StatusChip status="declared" tone="bad" label={DECL[r.declaredAs] || r.declaredAs} /> : '—'),
      value: (r) => r.declaredAs || '',
    },
  ];

  return (
    <div>
      {flashRegion}
      <Lead>
        Every cat and dog in the area is <b>identified</b> (microchipped) by twelve weeks and <b>registered</b> by six
        months, and the two are different acts with different deadlines. An animal can be identified and unregistered,
        which is the commonest state a ranger meets, so the register shows both separately. The registration fee is set
        by the Companion Animals Regulation and part of what the council collects is remitted to the Companion Animals
        Fund, so it is asked for rather than typed.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by species" className="lg-input lg-mb-0 lg-animals-workspace__register-w-130" value={species} onChange={(e) => setSpecies(e.target.value)}>
          <option value="">Dogs and cats</option>
          {Object.entries(SPECIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Filter by status" className="lg-input lg-mb-0 lg-animals-workspace__register-w-160" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="active">On the register</option>
          <option value="">Including past animals</option>
          <option value="deceased">Deceased</option>
          <option value="rehomed">Rehomed</option>
          <option value="missing">Missing</option>
        </select>
        <input aria-label="Find an animal by number, name, breed, microchip or owner" placeholder="Number, name, breed, microchip or owner"
          className="lg-input lg-mb-0 lg-animals-workspace__register-w-300" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">
          <input type="checkbox" checked={unregistered} onChange={(e) => setUnregistered(e.target.checked)} />
          Only the ones with no lifetime registration
        </label>
      </div>
      <DataGrid gridId="ca:register" columns={cols} rows={rows} error={err}
        actions={[{ label: 'Open', onClick: (r) => onOpen(r.id) }]}
        createLabel={canEdit ? 'New animal' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined}
        onRowClick={(r) => onOpen(r.id)}
        empty={emptyState('No animals on the register.',
          'An animal is added here with its microchip number, its species and whether it is desexed, because the microchip is what identifies it at a pound door and desexing is what decides the fee. A council with an existing register usually loads it rather than typing it.')} />
      {creating && <AnimalEditor onClose={() => setCreating(false)}
        onSaved={(id, num) => { setCreating(false); setKey((k) => k + 1); setFlash(`${num} added to the register.`); onOpen(id); }} />}
    </div>
  );
}

// ===========================================================================
// ADDING AND AMENDING AN ANIMAL
// ===========================================================================
function AnimalEditor({ animal, onClose, onSaved }: { animal?: any; onClose: () => void; onSaved: (id: string, num: string) => void }) {
  const [f, setF] = useState<any>(animal ? { ...animal } : { species: 'dog', sex: 'unknown', isDesexed: false });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try {
      const r = animal ? await api.animalAmend(animal.id, f) : await api.animalSave(f);
      onSaved((r as any).id || animal?.id, (r as any).animalNumber || animal?.animalNumber || 'The animal');
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={animal ? `${animal.animalNumber} — ${animal.name || 'unnamed'}` : 'New animal'} width={640} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">{animal ? 'Save' : 'Add to the register'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <Lead tone="plain">
        An animal needs <b>either a name or a microchip number</b>, because one of the two is how anybody finds it again.
        A microchip number identifies one animal in the world, so entering one that is already on the register opens that
        animal rather than making a second record of it.
      </Lead>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-animals-workspace__animal-editor-w-120"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Species</label>
          <select className="lg-input" value={f.species} onChange={(e) => setF((s: any) => ({ ...s, species: e.target.value }))}>
            {Object.entries(SPECIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-flex-1 lg-animals-workspace__div-i4"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Name</label>
          <input className="lg-input" value={f.name || ''} onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} /></div>
        <div className="lg-animals-workspace__animal-editor-w-110"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Sex</label>
          <select className="lg-input" value={f.sex || 'unknown'} onChange={(e) => setF((s: any) => ({ ...s, sex: e.target.value }))}>
            <option value="male">Male</option><option value="female">Female</option><option value="unknown">Unknown</option>
          </select></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-flex-1 lg-animals-workspace__div-i5"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Breed</label>
          <input className="lg-input" value={f.breed || ''} onChange={(e) => setF((s: any) => ({ ...s, breed: e.target.value }))} /></div>
        <div className="lg-flex-1 lg-animals-workspace__div-i4"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Cross with</label>
          <input className="lg-input" value={f.breedSecondary || ''} onChange={(e) => setF((s: any) => ({ ...s, breedSecondary: e.target.value }))} /></div>
        <div className="lg-animals-workspace__animal-editor-w-140"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Colour</label>
          <input className="lg-input" value={f.colour || ''} onChange={(e) => setF((s: any) => ({ ...s, colour: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Markings</label>
      <input className="lg-input" value={f.markings || ''} onChange={(e) => setF((s: any) => ({ ...s, markings: e.target.value }))} />

      <div className="lg-fw-700 lg-text-brand lg-animals-workspace__animal-editor-box">Identification</div>
      <Lead tone="plain">
        The microchip is implanted by twelve weeks of age, or at the point of sale, whichever comes first. It is the
        number that answers "whose dog is this" at a pound door.
      </Lead>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-animals-workspace__animal-editor-w-190"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Microchip number</label>
          <input className="lg-input" value={f.microchipNumber || ''} onChange={(e) => setF((s: any) => ({ ...s, microchipNumber: e.target.value }))} /></div>
        <div className="lg-animals-workspace__register-w-160"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Implanted</label>
          <DateInput type="date" className="lg-input" value={f.microchipImplantedDate ? String(f.microchipImplantedDate).slice(0, 10) : ''}
            onChange={(e) => setF((s: any) => ({ ...s, microchipImplantedDate: e.target.value }))} /></div>
        <div className="lg-flex-1 lg-animals-workspace__div-i5"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">By whom</label>
          <input className="lg-input" value={f.microchipImplanter || ''} onChange={(e) => setF((s: any) => ({ ...s, microchipImplanter: e.target.value }))} /></div>
      </div>

      <div className="lg-fw-700 lg-text-brand lg-animals-workspace__animal-editor-box">Desexing, which decides the fee</div>
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-pb-3">
          <input type="checkbox" checked={!!f.isDesexed} onChange={(e) => setF((s: any) => ({ ...s, isDesexed: e.target.checked }))} />
          Desexed
        </label>
        <div className="lg-animals-workspace__register-w-160"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Date</label>
          <DateInput type="date" className="lg-input" disabled={!f.isDesexed} value={f.desexedDate ? String(f.desexedDate).slice(0, 10) : ''}
            onChange={(e) => setF((s: any) => ({ ...s, desexedDate: e.target.value }))} /></div>
        <div className="lg-flex-1 lg-animals-workspace__div-i5"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Certificate</label>
          <input className="lg-input" disabled={!f.isDesexed} value={f.desexingCertificate || ''}
            onChange={(e) => setF((s: any) => ({ ...s, desexingCertificate: e.target.value }))} /></div>
        <div className="lg-animals-workspace__register-w-160"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Date of birth</label>
          <DateInput type="date" className="lg-input" value={f.dateOfBirth ? String(f.dateOfBirth).slice(0, 10) : ''}
            onChange={(e) => setF((s: any) => ({ ...s, dateOfBirth: e.target.value }))} /></div>
      </div>

      <div className="lg-fw-700 lg-text-brand lg-animals-workspace__animal-editor-box">The categories that change what is owed</div>
      <Lead tone="plain">
        Each of these is a statutory category rather than a label. A working dog on rural land and an assistance animal
        are <b>exempt from the registration fee</b> under the Act, and a greyhound registered for racing is registered
        with the racing authority rather than with the council.
      </Lead>
      {([['isWorkingDog', 'A working dog on rural land'], ['isAssistance', 'An assistance animal'],
         ['isBreederAnimal', 'A recognised breeder’s animal'], ['isRacingGreyhound', 'A greyhound registered for racing']] as const).map(([k, l]) => (
        <label key={k} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-animals-workspace__animal-editor-label">
          <input type="checkbox" checked={!!f[k]} onChange={(e) => setF((s: any) => ({ ...s, [k]: e.target.checked }))} />
          {l}
        </label>
      ))}
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">The Companion Animals Register number, if the council has been given one</label>
      <input className="lg-input" value={f.carNumber || ''} onChange={(e) => setF((s: any) => ({ ...s, carNumber: e.target.value }))} />
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Notes</label>
      <textarea className="lg-input lg-animals-workspace__animal-editor-textarea" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Drawer>
  );
}

// ===========================================================================
// ONE ANIMAL
// ===========================================================================
function AnimalDrawer({ id, canEdit, canDeclare, onClose }: { id: string; canEdit: boolean; canDeclare: boolean; onClose: () => void }) {
  const [a, setA] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const load = () => api.animalGet(id).then((r) => { setA(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  const done = (m: string) => { setAct(null); setFlash(m); load(); };

  if (!a) {
    return <Drawer title="Animal" width={780} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">That animal could not be loaded. {err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const live = a.status === 'active';
  const lifetime = (a.registrations || []).find((r: any) => r.kind === 'lifetime' && r.status === 'active');
  const term = (a.registrations || []).find((r: any) => r.kind === 'term' && r.status === 'active');
  const permit = (a.registrations || []).find((r: any) => r.kind === 'annual_permit' && r.status === 'active');
  const declaration = (a.declarations || []).find((d: any) => ['notice_of_intention', 'declared'].includes(d.stage));

  return (
    <Drawer title={`${a.animalNumber} — ${a.name || 'unnamed'}`}
      subtitle={<span className="lg-ml-3"><StatusChip status={a.status} /></span>} width={780} onClose={onClose}
      headerActions={<>
        {canEdit && <button className="lg-animals-workspace__animal-drawer-hdr-btn" onClick={() => setEditing(true)}>Edit</button>}
        {canEdit && live && !lifetime && <button className="lg-animals-workspace__animal-drawer-hdr-btn" onClick={() => setAct('register')}>Register</button>}
        {canEdit && live && !permit && <button className="lg-animals-workspace__animal-drawer-hdr-btn" onClick={() => setAct('permit')}>Annual permit</button>}
        {canEdit && live && <button className="lg-animals-workspace__animal-drawer-hdr-btn" onClick={() => setAct('transfer')}>Transfer</button>}
        {canEdit && live && <button className="lg-animals-workspace__animal-drawer-hdr-btn" onClick={() => setAct('deceased')}>Deceased</button>}
        {canDeclare && live && a.species === 'dog' && !declaration && <button className="lg-animals-workspace__animal-drawer-hdr-btn" onClick={() => setAct('intention')}>Notice of intention</button>}
      </>}>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      {/* THE TWO FACTS A COUNTER IS ASKED FOR, side by side and told apart. */}
      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
        <Stat label="Identified" v={a.microchipNumber || 'No'} color={a.microchipNumber ? 'var(--lg-success)' : 'var(--lg-danger)'} />
        {term ? <Stat label="Registered" v={`to ${fmtDate(term.expiresOn)}`} color={new Date(term.expiresOn) >= new Date(new Date().toISOString().slice(0, 10)) ? 'var(--lg-success)' : 'var(--lg-danger)'} />
          : <Stat label="Registered for life" v={lifetime ? fmtDate(lifetime.startsOn) : 'No'} color={lifetime ? 'var(--lg-success)' : 'var(--lg-danger)'} />}
        <Stat label="Annual permit" v={permit ? `to ${fmtDate(permit.expiresOn)}` : 'None'} color={permit ? PURPLE : MUT} />
        <Stat label="Desexed" v={a.isDesexed ? (a.desexedDate ? fmtDate(a.desexedDate) : 'Yes') : 'No'} />
      </div>

      <Field label="Species">{SPECIES[a.species] || a.species}{a.breed ? ` · ${a.breed}` : ''}{a.breedSecondary ? ` × ${a.breedSecondary}` : ''}</Field>
      <Field label="Colour">{[a.colour, a.markings].filter(Boolean).join(' · ') || '—'}</Field>
      <Field label="Sex">{a.sex || 'unknown'}</Field>
      <Field label="Date of birth">{a.dateOfBirth ? `${fmtDate(a.dateOfBirth)}${a.dobIsEstimated ? ' (estimated)' : ''}` : '—'}</Field>
      <Field label="Microchip">
        {a.microchipNumber
          ? <>{a.microchipNumber}{a.microchipImplantedDate ? ` · implanted ${fmtDate(a.microchipImplantedDate)}` : ''}{a.microchipImplanter ? ` by ${a.microchipImplanter}` : ''}</>
          : <span className="lg-text-warning">Not identified. A cat or dog has to be microchipped by twelve weeks of age, or at the point of sale.</span>}
      </Field>
      <Field label="Owner">{a.ownerName || '—'}{a.ownerPhone ? ` · ${a.ownerPhone}` : ''}</Field>
      <Field label="Kept at">{a.propertyAddress || '—'}</Field>
      {(a.isWorkingDog || a.isAssistance || a.isBreederAnimal || a.isRacingGreyhound) && (
        <Field label="Categories">{[
          a.isWorkingDog && 'a working dog on rural land', a.isAssistance && 'an assistance animal',
          a.isBreederAnimal && 'a recognised breeder’s animal', a.isRacingGreyhound && 'a greyhound registered for racing',
        ].filter(Boolean).join(', ')}</Field>
      )}
      {a.carNumber && <Field label="Companion Animals Register">{a.carNumber}</Field>}
      {a.notes && <Field label="Notes">{a.notes}</Field>}

      {(a.registrations || []).length > 0 && (
        <Block title="Registrations and permits">
          {a.registrations.map((r: any) => (
            <div key={r.id} className="lg-flex lg-animals-workspace__animal-drawer-row-box">
              <div className="lg-flex-1 lg-animals-workspace__div-i9">
                <div className="lg-fs-md">
                  <b>{r.kind === 'lifetime' ? 'Lifetime registration' : r.kind === 'term' ? `${r.termYears || ''} year registration` : 'Annual permit'}</b> · {r.categoryCode.replace(/_/g, ' ')}
                  {' · '}{Number(r.amount) > 0 ? fmtMoney(r.amount) : 'no fee'}
                </div>
                <div className="lg-fs-md lg-text-muted">
                  From {fmtDate(r.startsOn)}{r.expiresOn ? ` to ${fmtDate(r.expiresOn)}` : ' (for life)'}
                  {r.chargeNumber ? ` · charge ${r.chargeNumber}` : ''}
                  {Number(r.outstanding) > 0 ? ` · ${fmtMoney(r.outstanding)} outstanding` : ''}
                  {r.carLodgedAt ? ` · on the Companion Animals Register${r.carReference ? ` (${r.carReference})` : ''}` : ' · not yet on the Companion Animals Register'}
                </div>
              </div>
              <StatusChip status={r.status} />
              {canEdit && (r.kind === 'annual_permit' || r.kind === 'term') && r.status === 'active' && (
                <button className="lg-animals-workspace__animal-drawer-link-btn" onClick={() => setAct(`renew:${r.id}`)}>Renew</button>
              )}
              {canEdit && !r.carLodgedAt && <button className="lg-animals-workspace__animal-drawer-link-btn" onClick={() => setAct(`car:registration:${r.id}`)}>Lodged on the CAR</button>}
            </div>
          ))}
        </Block>
      )}

      {(a.declarations || []).length > 0 && (
        <Block title="Declarations">
          {a.declarations.map((d: any) => (
            <DeclarationRow key={d.id} d={d} canDeclare={canDeclare} onAct={setAct} />
          ))}
        </Block>
      )}

      {(a.impounds || []).length > 0 && (
        <Block title="In the pound">
          {a.impounds.map((i: any) => (
            <div key={i.id} className="lg-flex lg-animals-workspace__animal-drawer-row-box">
              <div className="lg-flex-1 lg-animals-workspace__div-i9">
                <div className="lg-fs-md"><b>{i.impoundNumber}</b> · {SEIZE_REASON[i.reason] || i.reason}</div>
                <div className="lg-fs-md lg-text-muted">
                  Seized {fmtDateTime(i.seizedAt)}{i.facility ? ` · ${i.facility}` : ''}
                  {i.holdingUntil ? ` · held until ${fmtDate(i.holdingUntil)}` : ''}
                </div>
              </div>
              <StatusChip status={i.outcome || 'in the pound'} label={i.outcome ? OUTCOME[i.outcome] || i.outcome : 'Still held'} />
            </div>
          ))}
        </Block>
      )}

      {(a.incidents || []).length > 0 && (
        <Block title="Attacks and nuisance reports">
          {a.incidents.map((i: any) => (
            <div key={i.id} className="lg-flex lg-animals-workspace__animal-drawer-row-box">
              <div className="lg-flex-1 lg-animals-workspace__div-i9">
                <div className="lg-fs-md"><b>{INCIDENT[i.kind] || i.kind}</b> · {fmtDate(i.happenedAt)}{i.locationText ? ` · ${i.locationText}` : ''}</div>
                <div className="lg-fs-md lg-text-muted">{i.description}</div>
              </div>
              <StatusChip status={i.closedAt ? 'closed' : 'open'} />
            </div>
          ))}
        </Block>
      )}

      {/* The file: the photograph a pound takes, the desexing certificate, the
          enclosure photographs an officer brings back from an inspection. */}
      <div className="lg-mt-4">
        <AgencyMessagesPanel subjectType="animal" subjectId={a.id} title="Sent to the Pet Registry" />
        <FileDocuments register="animal" recordId={a.id} title="Documents on this animal" />
      </div>

      <Block title="History">
        {(a.events || []).map((e: any, i: number) => (
          <div key={i} className="lg-items-start lg-flex lg-animals-workspace__animal-drawer-row-box">
            <span className="lg-text-muted lg-fs-md lg-animals-workspace__animal-editor-w-140">{fmtDateTime(e.happenedAt)}</span>
            <span className="lg-fs-md lg-fw-700 lg-animals-workspace__animal-editor-w-120">{String(e.kind).replace(/_/g, ' ')}</span>
            <span className="lg-flex-1 lg-fs-md lg-animals-workspace__span-i2">{e.detail}{e.officerName ? <span className="lg-text-muted"> — {e.officerName}</span> : null}</span>
          </div>
        ))}
      </Block>

      {editing && <AnimalEditor animal={a} onClose={() => setEditing(false)}
        onSaved={() => { setEditing(false); setFlash('Saved.'); load(); }} />}
      {act && <AnimalAction animal={a} act={act} onClose={() => setAct(null)} onDone={done} onError={setErr} />}
    </Drawer>
  );
}

function DeclarationRow({ d, canDeclare, onAct }: { d: any; canDeclare: boolean; onAct: (a: string) => void }) {
  const closes = d.objectionClosesOn ? String(d.objectionClosesOn).slice(0, 10) : null;
  const today = nowLocalDate();
  const objectionOpen = d.stage === 'notice_of_intention' && closes && today < closes;
  return (
    <div className="lg-items-start lg-wrap lg-flex lg-animals-workspace__animal-drawer-row-box">
      <div className="lg-flex-1 lg-animals-workspace__div-i13">
        <div className="lg-fs-md">
          <b>{DECL[d.declarationType] || d.declarationType}</b> · {STAGE[d.stage] || d.stage}
        </div>
        <div className="lg-fs-md lg-text-muted">
          {d.intentionServedAt ? `Notice served ${fmtDate(d.intentionServedAt)}. ` : ''}
          {closes ? (objectionOpen
            ? <b className="lg-text-warning">The owner may object until {fmtDate(closes)}.</b>
            : `The objection period closed ${fmtDate(closes)}. `) : ''}
          {d.objectionReceivedAt ? ` An objection was received ${fmtDate(d.objectionReceivedAt)}.` : ''}
          {d.stage === 'declared' ? ` Declared ${fmtDate(d.declaredDate)}.` : ''}
          {d.revokedAt ? ` Revoked ${fmtDate(d.revokedAt)}: ${d.revocationReason}` : ''}
        </div>
        {d.stage === 'declared' && (
          <div className="lg-fs-md lg-text-muted lg-mt-1">
            Controls: enclosure {d.enclosureCompliant === true ? 'compliant' : d.enclosureCompliant === false ? <b className="lg-text-danger">NOT compliant</b> : 'never inspected'}
            {d.collarIssuedOn ? `, collar issued ${fmtDate(d.collarIssuedOn)}` : ', no collar issued'}
            {d.signageDisplayed === true ? ', signage displayed' : d.signageDisplayed === false ? ', signage NOT displayed' : ', signage unchecked'}
            {d.desexingRequiredBy ? `, desexing required by ${fmtDate(d.desexingRequiredBy)}` : ''}
          </div>
        )}
        {d.grounds && <div className="lg-fs-md lg-text-muted lg-mt-1">Grounds: {d.grounds}</div>}
      </div>
      {canDeclare && d.stage === 'notice_of_intention' && <>
        <button className="lg-animals-workspace__animal-drawer-link-btn" onClick={() => onAct(`objection:${d.id}`)}>Objection</button>
        {/* NOT OFFERED INSIDE THE OBJECTION PERIOD. A declaration made before
            the period closes is set aside on appeal, with costs, so the button
            is absent and the sentence above says when it returns. */}
        {!objectionOpen && <button className="lg-animals-workspace__animal-drawer-link-btn" onClick={() => onAct(`declare:${d.id}`)}>Declare</button>}
      </>}
      {canDeclare && d.stage === 'declared' && <>
        <button className="lg-animals-workspace__animal-drawer-link-btn" onClick={() => onAct(`controls:${d.id}`)}>Controls</button>
        <button className="lg-animals-workspace__animal-drawer-link-btn" onClick={() => onAct(`revoke:${d.id}`)}>Revoke</button>
        <button className="lg-animals-workspace__animal-drawer-link-btn" onClick={() => onAct(`appeal:${d.id}`)}>Appeal</button>
      </>}
    </div>
  );
}

/* Every act on one animal, in one form, because they share a shape: a few
   fields, a reason that is often required, and a refusal from the server that
   has to be shown where the officer is looking. */
function AnimalAction({ animal, act, onClose, onDone, onError }: {
  animal: any; act: string; onClose: () => void; onDone: (m: string) => void; onError: (m: string) => void;
}) {
  const kind = act.split(':')[0];
  const arg = act.split(':')[1];
  const arg2 = act.split(':')[2];
  const [f, setF] = useState<any>({ declarationType: 'dangerous', objectionDays: 7, startsOn: nowLocalDate() });
  const [cats, setCats] = useState<any[]>([]);
  const [quote, setQuote] = useState<any>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const registering = kind === 'register' || kind === 'permit';
  useEffect(() => { if (registering) api.animalCategories().then(setCats).catch(() => setCats([])); }, [registering]);

  /* THE FEE IS ASKED FOR, NEVER TYPED, and it is asked again whenever the
     category changes. The officer sees the figure, and whether it is nil
     because the Act exempts the animal, BEFORE they commit. */
  useEffect(() => {
    if (!registering || !f.categoryCode) { setQuote(null); setQuoteErr(null); return; }
    let alive = true;
    const extra: Record<string, string> = {};
    if (f.concession) extra.concession = f.concession;
    if (f.exemptionReference) extra.exemptionReference = f.exemptionReference;
    if (f.startsOn) extra.startsOn = f.startsOn;
    api.animalQuote(animal.id, f.categoryCode, extra)
      .then((q) => { if (alive) { setQuote(q); setQuoteErr(null); } })
      .catch((e: any) => { if (alive) { setQuote(null); setQuoteErr(e?.message || String(e)); } });
    return () => { alive = false; };
  }, [registering, f.categoryCode, f.concession, f.exemptionReference, f.startsOn, animal.id]);
  /* WP13.01: a WA council registers under the Dog Act and Cat Act. */
  const isWa = cats.some((c) => c.jurisdiction === 'WA');

  const TITLES2: Record<string, string> = {
    register: 'Register this animal', permit: 'Issue an annual permit',
    renew: 'Renew the annual permit', transfer: 'Transfer to a new owner',
    deceased: 'Record that the animal has died', intention: 'Serve a notice of intention to declare',
    objection: 'Record the owner’s objection', declare: 'Make the declaration',
    controls: 'Record the control requirements', revoke: 'Revoke the declaration',
    appeal: 'Record an appeal', car: 'Record a lodgement on the Companion Animals Register',
  };

  async function run() {
    setErr(null);
    try {
      if (kind === 'register' || kind === 'permit') {
        const r: any = await api.animalRegister(animal.id, { categoryCode: f.categoryCode, startsOn: f.startsOn, notes: f.notes, concession: f.concession || undefined, exemptionReference: f.exemptionReference || undefined });
        onDone(r.isExempt
          ? `Registered with no fee. ${r.carLodgementNeeded ? 'Enter it on the Companion Animals Register when you can.' : ''}`
          : `Registered for ${fmtMoney(r.amount)}${r.chargeNumber ? `, charge ${r.chargeNumber}` : ''}.`);
      } else if (kind === 'renew') {
        const r: any = await api.animalRenew(arg!, { notes: f.notes });
        onDone(`Renewed to ${fmtDate(r.expiresOn)}${Number(r.amount) > 0 ? `, ${fmtMoney(r.amount)}` : ', no fee'}.`);
      } else if (kind === 'transfer') {
        await api.animalTransfer(animal.id, { toName: f.toName, detail: f.detail });
        onDone('Transferred. Enter the change of owner on the Companion Animals Register when you can.');
      } else if (kind === 'deceased') {
        await api.animalDeceased(animal.id, { deceasedDate: f.deceasedDate, detail: f.detail });
        onDone('Recorded as deceased. Any annual permit has stopped.');
      } else if (kind === 'intention') {
        const r: any = await api.animalServeIntention(animal.id, {
          declarationType: f.declarationType, grounds: f.grounds,
          intentionServedAt: f.intentionServedAt, objectionDays: Number(f.objectionDays) || 7,
        });
        onDone(`Notice of intention recorded. The owner may object until ${fmtDate(r.objectionClosesOn)}, and the declaration cannot be made before then.`);
      } else if (kind === 'objection') {
        await api.animalRecordObjection(arg!, { detail: f.detail, receivedAt: f.receivedAt });
        onDone('Objection recorded. The council has to consider it before declaring.');
      } else if (kind === 'declare') {
        const r: any = await api.animalDeclare(arg!, { declaredDate: f.declaredDate, desexingRequiredBy: f.desexingRequiredBy });
        onDone(`Declared. Desexing is required by ${fmtDate(r.desexingRequiredBy)}, and the dog now needs an annual permit.`);
      } else if (kind === 'controls') {
        await api.animalRecordControls(arg!, {
          enclosureCompliant: f.enclosureCompliant, enclosureInspectedOn: f.enclosureInspectedOn,
          collarIssuedOn: f.collarIssuedOn, signageDisplayed: f.signageDisplayed, notes: f.notes,
        });
        onDone('Recorded.');
      } else if (kind === 'revoke') {
        await api.animalRevoke(arg!, { reason: f.reason, revokedAt: f.revokedAt });
        onDone('Revoked. Any annual permit for the declaration has stopped, because the obligation it paid for has gone.');
      } else if (kind === 'appeal') {
        await api.animalRecordAppeal(arg!, { lodgedAt: f.lodgedAt, outcome: f.outcome });
        onDone('Recorded.');
      } else if (kind === 'car') {
        await api.animalCarLodgement({ what: arg, id: arg2, reference: f.reference });
        onDone('Recorded as lodged. iConciergeCRM does not transmit to the Office of Local Government.');
      }
    } catch (e: any) { setErr(e?.message || String(e)); onError(''); }
  }

  const offered = cats.filter((c) => (kind === 'permit' ? c.kind === 'annual_permit' : (c.kind === 'lifetime' || c.kind === 'term'))
    && (!c.species || c.species === animal.species));

  return (
    <Drawer title={TITLES2[kind] || 'Act on the animal'} subtitle={animal.animalNumber} width={580} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(run)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}

      {registering && <>
        <Lead tone="plain">
          {kind === 'permit'
            ? 'An annual permit is needed on top of the lifetime registration for a cat that is not desexed by four months of age, and for a declared dangerous or restricted dog. It expires and is renewed.'
            : 'A lifetime registration is taken once and does not expire. The category decides the fee, and two of them are nil because the Act exempts the animal.'}
        </Lead>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('categoryCode')}>Category<RequiredMark /></label>
        <select {...form.require('categoryCode', 'Category', f.categoryCode)} className="lg-input" value={f.categoryCode || ''}
          onChange={(e) => setF((s: any) => ({ ...s, categoryCode: e.target.value }))}>
          <option value="">Choose the category…</option>
          {offered.map((c) => <option key={c.code} value={c.code}>{c.label}{c.priced ? '' : ' (no figure set for this year)'}</option>)}
        </select>
        {quote && (
          <div className="lg-animals-workspace__animal-action-panel">
            <div className="lg-fs-2xl lg-fw-800 lg-text-brand">{quote.amount > 0 ? fmtMoney(quote.amount) : 'No fee'}</div>
            <div className="lg-fs-md lg-text-muted">
              {quote.amount > 0
                ? 'The figure the council has set against this category for this financial year. Part of what is collected is remitted to the Companion Animals Fund.'
                : quote.why || 'This category is exempt under the Act, so no charge is raised at all.'}
            </div>
          </div>
        )}
        {quote?.concession && <div className="lg-fs-md lg-text-muted lg-mb-2">{quote.concession === 'pensioner' ? 'Pensioner concession: half the fee' : quote.concession === 'working_dog' ? 'Working dog: a quarter of the fee' : 'Registered from 1 June: half the one year fee'} (full fee {fmtMoney(quote.fullAmount)}){quote.expiresOn ? `. Runs to ${fmtDate(quote.expiresOn)}.` : ''}</div>}
        {!quote?.concession && quote?.expiresOn && <div className="lg-fs-md lg-text-muted lg-mb-2">Runs to {fmtDate(quote.expiresOn)}, the end of the registration year.</div>}
        {quoteErr && <div className="lg-err" role="alert">{quoteErr}</div>}
        {isWa && kind === 'register' && <div className="lg-flex lg-gap-4 lg-wrap">
          <div className="lg-animals-workspace__animal-action-w-220"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Concession</label>
            <select className="lg-input" value={f.concession || ''} onChange={(e) => setF((s: any) => ({ ...s, concession: e.target.value }))}>
              <option value="">None</option><option value="pensioner">Pensioner (half the fee)</option>{animal.species === 'dog' && <option value="working_dog">Working dog (a quarter of the fee)</option>}
            </select></div>
          {animal.species === 'cat' && !animal.isDesexed && <div className="lg-animals-workspace__register-w-300"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Breeder approval or vet certificate number</label>
            <input className="lg-input" value={f.exemptionReference || ''} onChange={(e) => setF((s: any) => ({ ...s, exemptionReference: e.target.value }))} /></div>}
        </div>}
        <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Starts</label>
          <DateInput type="date" className="lg-input" value={f.startsOn || ''} onChange={(e) => setF((s: any) => ({ ...s, startsOn: e.target.value }))} /></div>
      </>}

      {kind === 'renew' && <>
        <Lead tone="plain">
          The new term starts where the old one ended rather than today, so a resident who renews a fortnight late does
          not get a fortnight free and one who renews early does not lose one. A permit that lapsed more than a year ago
          starts today instead.
        </Lead>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Note</label>
        <input className="lg-input" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
      </>}

      {kind === 'transfer' && <>
        <Lead tone="plain">
          A transfer is its own act rather than an edit, because the register has to be able to say who held the animal
          when: a dog that attacked somebody in March is the responsibility of whoever owned it in March.
        </Lead>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('toName')}>The new owner<RequiredMark /></label>
        <input {...form.require('toName', 'The new owner', f.toName)} className="lg-input" value={f.toName || ''}
          onChange={(e) => setF((s: any) => ({ ...s, toName: e.target.value }))} />
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Any note</label>
        <input className="lg-input" value={f.detail || ''} onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      </>}

      {kind === 'deceased' && <>
        <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">When</label>
          <DateInput type="date" className="lg-input" value={f.deceasedDate || ''} onChange={(e) => setF((s: any) => ({ ...s, deceasedDate: e.target.value }))} /></div>
        <Lead tone="plain">
          Any annual permit stops. The lifetime registration is NOT cancelled: it happened, and the council took the
          money for it, so cancelling it would misrepresent the past.
        </Lead>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Note</label>
        <input className="lg-input" value={f.detail || ''} onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      </>}

      {kind === 'intention' && <>
        <Lead tone="plain">
          A council does not declare a dog dangerous out of the blue. It serves <b>notice of what it intends to do</b>,
          the owner has a period in which to object, and only then is the declaration made. A declaration with no notice
          behind it is set aside on appeal, the dog goes back to being an ordinary dog, and the council pays the costs.
        </Lead>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Which declaration</label>
            <select className="lg-input" value={f.declarationType} onChange={(e) => setF((s: any) => ({ ...s, declarationType: e.target.value }))}>
              {Object.entries(DECL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select></div>
          <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Notice served</label>
            <DateInput type="date" className="lg-input" value={f.intentionServedAt || ''} onChange={(e) => setF((s: any) => ({ ...s, intentionServedAt: e.target.value }))} /></div>
          <div className="lg-animals-workspace__animal-action-w-150"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Days to object</label>
            <input type="number" min={7} className="lg-input" value={f.objectionDays} onChange={(e) => setF((s: any) => ({ ...s, objectionDays: e.target.value }))} /></div>
        </div>
        <div className="lg-fs-md lg-text-muted lg-mb-2">Seven days is the minimum. A council may give longer and may not give less.</div>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('grounds')}>Grounds<RequiredMark /></label>
        <textarea {...form.require('grounds', 'Grounds', f.grounds)} className="lg-input lg-animals-workspace__animal-action-textarea" value={f.grounds || ''}
          onChange={(e) => setF((s: any) => ({ ...s, grounds: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted">
          These go on the notice the owner is served with, they are what the owner objects to, and they are the first
          thing a court asks for if the declaration is appealed.
        </div>
      </>}

      {kind === 'objection' && <>
        <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Received</label>
          <DateInput type="date" className="lg-input" value={f.receivedAt || ''} onChange={(e) => setF((s: any) => ({ ...s, receivedAt: e.target.value }))} /></div>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('detail')}>What the owner said<RequiredMark /></label>
        <textarea {...form.require('detail', 'What the owner said', f.detail)} className="lg-input lg-animals-workspace__animal-action-textarea-2" value={f.detail || ''}
          onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      </>}

      {kind === 'declare' && <>
        <Lead tone="plain">
          Declaring the dog starts the control requirements running: a compliant enclosure, a distinctive collar,
          signage at the property, and desexing by a date. The dog also needs an annual permit from now on, which is a
          separate fee.
        </Lead>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Declared</label>
            <DateInput type="date" className="lg-input" value={f.declaredDate || ''} onChange={(e) => setF((s: any) => ({ ...s, declaredDate: e.target.value }))} /></div>
          <div className="lg-animals-workspace__animal-editor-w-190"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Desexing required by</label>
            <DateInput type="date" className="lg-input" value={f.desexingRequiredBy || ''} onChange={(e) => setF((s: any) => ({ ...s, desexingRequiredBy: e.target.value }))} /></div>
        </div>
      </>}

      {kind === 'controls' && <>
        <Lead tone="plain">
          What an officer found on site. These are the owner's obligations under the declaration, and the dates are what
          the council relies on if any of them is not met.
        </Lead>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-animals-workspace__animal-action-label">
          <input type="checkbox" checked={f.enclosureCompliant === true}
            onChange={(e) => setF((s: any) => ({ ...s, enclosureCompliant: e.target.checked }))} />
          The enclosure is compliant
        </label>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Inspected</label>
            <DateInput type="date" className="lg-input" value={f.enclosureInspectedOn || ''} onChange={(e) => setF((s: any) => ({ ...s, enclosureInspectedOn: e.target.value }))} /></div>
          <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Collar issued</label>
            <DateInput type="date" className="lg-input" value={f.collarIssuedOn || ''} onChange={(e) => setF((s: any) => ({ ...s, collarIssuedOn: e.target.value }))} /></div>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-animals-workspace__animal-action-label">
          <input type="checkbox" checked={f.signageDisplayed === true}
            onChange={(e) => setF((s: any) => ({ ...s, signageDisplayed: e.target.checked }))} />
          The signage is displayed at the property
        </label>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Note</label>
        <textarea className="lg-input lg-animals-workspace__animal-editor-textarea" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
      </>}

      {kind === 'revoke' && <>
        <Lead tone="plain">
          Revoking ends the declaration and stops the annual permit that went with it, because the obligation the permit
          paid for has gone.
        </Lead>
        <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Revoked</label>
          <DateInput type="date" className="lg-input" value={f.revokedAt || ''} onChange={(e) => setF((s: any) => ({ ...s, revokedAt: e.target.value }))} /></div>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('reason')}>Why<RequiredMark /></label>
        <textarea {...form.require('reason', 'Why', f.reason)} className="lg-input lg-animals-workspace__animal-action-textarea" value={f.reason || ''}
          onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted">
          A dog that stops being dangerous on paper with no reason given is the entry a neighbour who was bitten will ask
          about.
        </div>
      </>}

      {kind === 'appeal' && <>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Lodged</label>
            <DateInput type="date" className="lg-input" value={f.lodgedAt || ''} onChange={(e) => setF((s: any) => ({ ...s, lodgedAt: e.target.value }))} /></div>
          <div className="lg-animals-workspace__animal-editor-w-190"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Outcome, when there is one</label>
            <select className="lg-input" value={f.outcome || ''} onChange={(e) => setF((s: any) => ({ ...s, outcome: e.target.value }))}>
              <option value="">Not decided yet</option>
              <option value="upheld">Upheld</option>
              <option value="set_aside">Set aside</option>
              <option value="varied">Varied</option>
              <option value="withdrawn">Withdrawn</option>
            </select></div>
        </div>
        <Lead tone="plain">An appeal that is set aside ends the declaration, exactly as a revocation does.</Lead>
      </>}

      {kind === 'car' && <>
        <Lead tone="plain">
          <b>iConciergeCRM transmits nothing.</b> A council transacts on the NSW Companion Animals Register through the Office of
          Local Government's own system, with its own credential. This records that a named officer entered it there and
          the reference that came back, so the council's own file says the Register was updated.
        </Lead>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">The reference the Register gave back, if you have it</label>
        <input className="lg-input" value={f.reference || ''} onChange={(e) => setF((s: any) => ({ ...s, reference: e.target.value }))} />
      </>}
    </Drawer>
  );
}

// ===========================================================================
// RENEWALS
// ===========================================================================
function Renewals({ canEdit, onOpen }: { canEdit: boolean; onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => { api.animalRenewalsDue().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [key]);
  const cols: GridCol[] = [
    { key: 'animalNumber', label: 'Animal', width: 100, render: (r) => <b className="lg-text-brand">{r.animalNumber}</b> },
    { key: 'name', label: 'Name', render: (r) => r.name || '—' },
    { key: 'species', label: 'Species', width: 80, render: (r) => SPECIES[r.species] || r.species },
    { key: 'categoryCode', label: 'Permit', render: (r) => String(r.categoryCode).replace(/_/g, ' ') },
    { key: 'ownerName', label: 'Owner', render: (r) => r.ownerName || '—' },
    { key: 'expiresOn', label: 'Expires', width: 110, render: (r) => fmtDate(r.expiresOn), value: (r) => r.expiresOn },
    {
      key: 'daysLeft', label: 'Days', align: 'right', width: 80,
      render: (r) => (Number(r.daysLeft) < 0
        ? <b className="lg-text-danger">{Math.abs(Number(r.daysLeft))} over</b>
        : Number(r.daysLeft)),
      value: (r) => Number(r.daysLeft),
    },
    { key: 'amount', label: 'Last fee', align: 'right', width: 90, render: (r) => fmtMoney(r.amount), value: (r) => Number(r.amount) },
  ];
  const actions: GridAction[] = [
    { label: 'Open the animal', onClick: (r) => onOpen(r.animalId) },
    {
      label: 'Renew', hide: () => !canEdit,
      onClick: async (r) => {
        try { const res: any = await api.animalRenew(r.id, {}); setKey((k) => k + 1); setFlash(`${r.animalNumber} renewed to ${fmtDate(res.expiresOn)}.`); }
        catch (e: any) { setErr(e?.message || String(e)); }
      },
    },
  ];
  return (
    <div>
      {flashRegion}
      <Lead>
        Only an <b>annual permit</b> expires: one is needed for a cat not desexed by four months of age and for a
        declared dangerous or restricted dog. A lifetime registration never appears here, because it never expires.
        Renewing starts the new term where the old one ended rather than today.
      </Lead>
      <DataGrid gridId="ca:renewals" columns={cols} rows={rows} error={err} actions={actions}
        onRowClick={(r) => onOpen(r.animalId)}
        empty="No annual permit is inside the renewal window. The window itself is a council setting." />
    </div>
  );
}

// ===========================================================================
// DECLARATIONS
// ===========================================================================
function Declarations({ canDeclare, onOpen }: { canDeclare: boolean; onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [stage, setStage] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.animalDeclarations({ stage: stage || undefined }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [stage]);
  const cols: GridCol[] = [
    { key: 'animalNumber', label: 'Animal', width: 100, render: (r) => <b className="lg-text-brand">{r.animalNumber || '—'}</b> },
    { key: 'dogName', label: 'Dog', render: (r) => r.dogName || '—' },
    { key: 'breed', label: 'Breed', render: (r) => r.breed || '—' },
    { key: 'declarationType', label: 'Declaration', width: 110, render: (r) => DECL[r.declarationType] || r.declarationType, value: (r) => r.declarationType },
    { key: 'stage', label: 'Stage', width: 150, render: (r) => <StatusChip status={r.stage} label={STAGE[r.stage] || r.stage} tone={r.stage === 'declared' ? 'bad' : r.stage === 'notice_of_intention' ? 'waiting' : 'neutral'} />, value: (r) => r.stage },
    { key: 'objectionClosesOn', label: 'Objection closes', width: 130, render: (r) => (r.objectionClosesOn ? fmtDate(r.objectionClosesOn) : '—'), value: (r) => r.objectionClosesOn || '' },
    { key: 'declaredDate', label: 'Declared', width: 110, render: (r) => (r.stage === 'declared' ? fmtDate(r.declaredDate) : '—'), value: (r) => r.declaredDate || '' },
    {
      key: 'enclosureCompliant', label: 'Enclosure', width: 110,
      render: (r) => (r.stage !== 'declared' ? '—'
        : r.enclosureCompliant === true ? <StatusChip status="compliant" tone="good" label="Compliant" />
        : r.enclosureCompliant === false ? <StatusChip status="breach" tone="bad" label="Not compliant" />
        : <StatusChip status="pending" tone="warning" label="Never inspected" />),
      value: (r) => String(r.enclosureCompliant),
    },
    { key: 'ownerName', label: 'Owner', render: (r) => r.ownerName || '—' },
  ];
  return (
    <div>
      <Lead>
        A declaration is a <b>process</b>, not a flag. The council serves notice of what it intends to do, the owner has
        a period in which to object, and only then is the dog declared. Each step is a date somebody is entitled to rely
        on, and a declaration made before the objection period closes is set aside on appeal with costs, so this module
        refuses to make one. The declaration is worked from the animal itself: open it and the steps are there.
        {!canDeclare && <> Declaring, revoking and recording the controls need the declaring permission, which is delegated by name.</>}
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap">
        <select aria-label="Filter by stage" className="lg-input lg-mb-0 lg-animals-workspace__declarations-w-200" value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">Every stage</option>
          {Object.entries(STAGE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </div>
      <DataGrid gridId="ca:declarations" columns={cols} rows={rows} error={err}
        actions={[{ label: 'Open the animal', onClick: (r) => r.animalId && onOpen(r.animalId), hide: (r) => !r.animalId }]}
        onRowClick={(r) => r.animalId && onOpen(r.animalId)}
        empty={emptyState('No declarations on the register.',
          'A declaration starts from the animal: open a dog on the register and serve a notice of intention against it. The notice gives the owner a period to object, and the declaration is made after that period closes.')} />
    </div>
  );
}

// ===========================================================================
// INCIDENTS
// ===========================================================================
function Incidents({ canEdit, onOpen }: { canEdit: boolean; onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [kind, setKind] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [closing, setClosing] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.animalIncidents({ kind: kind || undefined, open: openOnly ? 'true' : undefined })
      .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [kind, openOnly, key]);
  const cols: GridCol[] = [
    { key: 'happenedAt', label: 'When', width: 130, render: (r) => fmtDateTime(r.happenedAt), value: (r) => r.happenedAt },
    { key: 'kind', label: 'What', width: 160, render: (r) => INCIDENT[r.kind] || r.kind, value: (r) => r.kind },
    {
      key: 'animalNumber', label: 'Animal', width: 110,
      /* "NOT IDENTIFIED" rather than a blank, because the commonest attack
         report a council takes is about a dog nobody can identify, and that is
         a state rather than missing data. */
      render: (r) => (r.animalNumber
        ? <b className="lg-text-brand">{r.animalNumber}</b>
        : <span className="lg-text-warning">not identified</span>),
      value: (r) => r.animalNumber || '',
    },
    { key: 'animalDescribed', label: 'As described', render: (r) => r.animalDescribed || r.animalName || '—' },
    { key: 'locationText', label: 'Where', render: (r) => r.locationText || '—' },
    { key: 'victimName', label: 'Who was hurt', render: (r) => (r.victimIsAnimal ? 'an animal' : r.victimName || '—') },
    { key: 'outcome', label: 'Outcome', width: 130, render: (r) => (r.closedAt ? String(r.outcome || '').replace(/_/g, ' ') : <StatusChip status="open" />), value: (r) => r.outcome || '' },
    {
      key: 'olgReportedAt', label: 'Reported to OLG', width: 130,
      render: (r) => (['attack_person', 'attack_animal'].includes(r.kind)
        ? (r.olgReportedAt ? fmtDate(r.olgReportedAt) : <span className="lg-text-warning">no</span>)
        : '—'),
      value: (r) => r.olgReportedAt || '',
    },
  ];
  const actions: GridAction[] = [
    { label: 'Open the animal', onClick: (r) => onOpen(r.animalId), hide: (r) => !r.animalId },
    { label: 'Record the outcome', onClick: (r) => setClosing(r), hide: (r) => !canEdit || !!r.closedAt },
    {
      label: 'Reported to the OLG', hide: (r) => !canEdit || !!r.olgReportedAt || !['attack_person', 'attack_animal'].includes(r.kind),
      onClick: async (r) => {
        try { await api.animalOlgReport(r.id, {}); setKey((k) => k + 1); setFlash('Recorded as reported. iConciergeCRM does not transmit to the Office of Local Government.'); }
        catch (e: any) { setErr(e?.message || String(e)); }
      },
    },
  ];
  return (
    <div>
      {flashRegion}
      <Lead>
        This is where a declaration comes from: a declaration with no incident behind it is one the council cannot
        defend on appeal. The <b>animal is optional</b>, deliberately, because the commonest report a council takes is
        about a dog nobody can identify, and a register that insisted on one could not hold the report that matters most.
        An attack on a person or an animal is reportable to the Office of Local Government, and iConciergeCRM records that the
        report was made rather than making it.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap lg-items-center">
        <select aria-label="Filter by what happened" className="lg-input lg-mb-0 lg-animals-workspace__animal-editor-w-190" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Everything</option>
          {Object.entries(INCIDENT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
          Only the ones with nothing recorded as done
        </label>
      </div>
      <DataGrid gridId="ca:incidents" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canEdit ? 'New report' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined}
        empty={emptyState('No attack or nuisance reports.',
          'A report is taken whether or not the animal can be identified: the description of the dog goes on the report and the animal is attached if it is worked out later. An attack on a person needs the person named, because a report with no victim cannot be acted on.')} />
      {creating && <IncidentEditor onClose={() => setCreating(false)} onSaved={() => { setCreating(false); setKey((k) => k + 1); setFlash('Report recorded.'); }} />}
      {closing && <IncidentOutcome incident={closing} onClose={() => setClosing(null)}
        onSaved={() => { setClosing(null); setKey((k) => k + 1); setFlash('Outcome recorded.'); }} />}
    </div>
  );
}

function IncidentEditor({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ kind: 'attack_person', victimIsAnimal: false });
  const [err, setErr] = useState<string | null>(null);
  const [found, setFound] = useState<any[]>([]);
  const form = useDialogForm();
  /* THE MICROCHIP OR THE NAME FINDS THE ANIMAL, so a report taken over the
     telephone can be attached to the register without anybody leaving the form.
     Nothing is required: an unidentified dog is the normal case. */
  useEffect(() => {
    const q = String(f.animalSearch || '').trim();
    if (q.length < 3) { setFound([]); return; }
    const t = setTimeout(() => { api.animalList({ q, status: 'active' }).then((r) => setFound(r.slice(0, 6))).catch(() => setFound([])); }, 250);
    return () => clearTimeout(t);
  }, [f.animalSearch]);
  async function save() {
    setErr(null);
    try { await api.animalSaveIncident(f); onSaved(); } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="New attack or nuisance report" width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-animals-workspace__declarations-w-200"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">What happened</label>
          <select className="lg-input" value={f.kind} onChange={(e) => setF((s: any) => ({ ...s, kind: e.target.value }))}>
            {Object.entries(INCIDENT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-animals-workspace__incident-editor-w-210"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">When</label>
          <input type="datetime-local" className="lg-input" value={f.happenedAt || ''} onChange={(e) => setF((s: any) => ({ ...s, happenedAt: e.target.value }))} /></div>
        <div className="lg-flex-1 lg-animals-workspace__div-i5"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Where</label>
          <input className="lg-input" value={f.locationText || ''} onChange={(e) => setF((s: any) => ({ ...s, locationText: e.target.value }))} /></div>
      </div>

      <div className="lg-fw-700 lg-text-brand lg-animals-workspace__animal-editor-box">The animal</div>
      <Lead tone="plain">
        If the dog is on the register, find it. If nobody can identify it, describe it: that is the normal case and the
        report is worth taking either way.
      </Lead>
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Find it on the register</label>
      <input className="lg-input" placeholder="Number, name, breed, microchip or owner"
        value={f.animalSearch || ''} onChange={(e) => setF((s: any) => ({ ...s, animalSearch: e.target.value, animalId: null }))} />
      {found.length > 0 && !f.animalId && (
        <div className="lg-mb-2 lg-animals-workspace__incident-editor-box">
          {found.map((x) => (
            <button key={x.id} className="lg-block lg-animals-workspace__incident-editor-pick-row" onClick={() => setF((s: any) => ({ ...s, animalId: x.id, animalSearch: `${x.animalNumber} · ${x.name || 'unnamed'}` }))}>
              <b>{x.animalNumber}</b> {x.name || 'unnamed'} · {x.breed || SPECIES[x.species]} {x.ownerName ? `· ${x.ownerName}` : ''}
            </button>
          ))}
        </div>
      )}
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Or describe it</label>
      <input className="lg-input" placeholder="A large brown dog, no collar" value={f.animalDescribed || ''}
        onChange={(e) => setF((s: any) => ({ ...s, animalDescribed: e.target.value }))} />
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">And its owner, as described</label>
      <input className="lg-input" placeholder="Came out of the house on the corner" value={f.ownerDescribed || ''}
        onChange={(e) => setF((s: any) => ({ ...s, ownerDescribed: e.target.value }))} />

      <div className="lg-fw-700 lg-text-brand lg-animals-workspace__animal-editor-box">Who was hurt</div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-animals-workspace__incident-editor-label">
        <input type="checkbox" checked={!!f.victimIsAnimal} onChange={(e) => setF((s: any) => ({ ...s, victimIsAnimal: e.target.checked }))} />
        It was another animal rather than a person
      </label>
      {!f.victimIsAnimal && <>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('victimName')}>
          Their name{f.kind === 'attack_person' ? <RequiredMark /> : null}
        </label>
        {f.kind === 'attack_person'
          ? <input {...form.require('victimName', 'Their name', f.victimName)} className="lg-input" value={f.victimName || ''}
              onChange={(e) => setF((s: any) => ({ ...s, victimName: e.target.value }))} />
          : <input className="lg-input" value={f.victimName || ''} onChange={(e) => setF((s: any) => ({ ...s, victimName: e.target.value }))} />}
      </>}
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Injuries</label>
      <input className="lg-input" value={f.injuries || ''} onChange={(e) => setF((s: any) => ({ ...s, injuries: e.target.value }))} />
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Medical treatment</label>
      <input className="lg-input" value={f.medicalTreatment || ''} onChange={(e) => setF((s: any) => ({ ...s, medicalTreatment: e.target.value }))} />

      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('description')}>What happened<RequiredMark /></label>
      <textarea {...form.require('description', 'What happened', f.description)} className="lg-input lg-animals-workspace__incident-editor-textarea"
        value={f.description || ''} onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted">
        This is the whole of the record and it is what a declaration rests on, so it is written for somebody else to read.
      </div>
    </Drawer>
  );
}

function IncidentOutcome({ incident, onClose, onSaved }: { incident: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ outcome: 'warning' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { await api.animalCloseIncident(incident.id, f); onSaved(); } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="What the council did" subtitle={INCIDENT[incident.kind] || incident.kind} width={540} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Outcome</label>
      <select className="lg-input" value={f.outcome} onChange={(e) => setF((s: any) => ({ ...s, outcome: e.target.value }))}>
        <option value="no_action">No action</option>
        <option value="warning">A warning</option>
        <option value="penalty_notice">A penalty notice</option>
        <option value="declaration">A declaration</option>
        <option value="seizure">The animal was seized</option>
        <option value="court">Court</option>
        <option value="referred">Referred elsewhere</option>
        <option value="other">Other</option>
      </select>
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('detail')}>What was done<RequiredMark /></label>
      <textarea {...form.require('detail', 'What was done', f.detail)} className="lg-input lg-animals-workspace__animal-action-textarea-2"
        value={f.detail || ''} onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted">
        "No action" with no reason is the entry the complainant asks about, which is why a sentence is required whatever
        the outcome.
      </div>
    </Drawer>
  );
}

// ===========================================================================
// THE POUND
// ===========================================================================
function Pound({ canImpound, onOpen }: { canImpound: boolean; onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [openOnly, setOpenOnly] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [seizing, setSeizing] = useState(false);
  const [act, setAct] = useState<{ kind: string; row: any } | null>(null);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.animalImpounds({ open: openOnly ? 'true' : undefined })
      .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [openOnly, key]);

  const cols: GridCol[] = [
    { key: 'impoundNumber', label: 'Reference', width: 100, render: (r) => <b className="lg-text-brand">{r.impoundNumber}</b> },
    { key: 'species', label: 'Species', width: 80, render: (r) => SPECIES[r.species] || r.species },
    { key: 'description', label: 'As it arrived', render: (r) => [r.breed, r.colour, r.description].filter(Boolean).join(' · ') || '—' },
    {
      key: 'isIdentified', label: 'Identified', width: 160,
      /* THE WHOLE POINT OF THE SCREEN IS IN THIS COLUMN. Identified means the
         owner can be told, which means fourteen days rather than seven. */
      render: (r) => (r.isIdentified
        ? <span><StatusChip status="identified" tone="good" label="Yes" /> <span className="lg-fs-sm lg-text-muted">14 days</span></span>
        : <span><StatusChip status="unidentified" tone="warning" label="No" /> <span className="lg-fs-sm lg-text-muted">7 days</span></span>),
      value: (r) => (r.isIdentified ? 'yes' : 'no'),
    },
    { key: 'animalNumber', label: 'Animal', width: 100, render: (r) => r.animalNumber || '—' },
    { key: 'ownerName', label: 'Owner', render: (r) => r.ownerName || '—' },
    { key: 'seizedAt', label: 'Seized', width: 120, render: (r) => fmtDateTime(r.seizedAt), value: (r) => r.seizedAt },
    {
      key: 'holdingUntil', label: 'Held until', width: 170,
      render: (r) => {
        if (r.outcome) return fmtDate(r.holdingUntil);
        const left = Number(r.daysLeft);
        if (!r.holdingUntil) return '—';
        if (left < 0) return <b className="lg-text-danger">{fmtDate(r.holdingUntil)} — {Math.abs(left)} day(s) over</b>;
        return <span>{fmtDate(r.holdingUntil)} <span className="lg-text-muted lg-fs-sm">{left} day(s) left</span></span>;
      },
      value: (r) => r.holdingUntil || '',
    },
    { key: 'outcome', label: 'Outcome', width: 150, render: (r) => (r.outcome ? OUTCOME[r.outcome] || r.outcome : <StatusChip status="in the pound" tone="progress" label="Still held" />), value: (r) => r.outcome || '' },
  ];

  const actions: GridAction[] = [
    { label: 'Open the animal', onClick: (r) => onOpen(r.animalId), hide: (r) => !r.animalId },
    { label: 'Identify it', onClick: (r) => setAct({ kind: 'identify', row: r }), hide: (r) => !canImpound || !!r.outcome || r.isIdentified },
    {
      label: 'Owner told', hide: (r) => !canImpound || !!r.outcome || !!r.ownerNotifiedAt,
      onClick: async (r) => {
        const method = await confirm.ask({
          title: `How was the owner of ${r.impoundNumber} told?`,
          consequence: 'The date the owner is told is the date the holding period runs from where no owner could be found at the seizure, so it goes on the record.',
          confirmLabel: 'Record it',
          reason: { label: 'In person, by telephone, by post or by email', requiredMessage: 'Say how they were told.' },
        });
        if (method === null) return;
        try { await api.animalNotifyOwner(r.id, { method }); setKey((k) => k + 1); setFlash('Recorded.'); }
        catch (e: any) { setErr(e?.message || String(e)); }
      },
    },
    { label: 'Release to the owner', onClick: (r) => setAct({ kind: 'reclaim', row: r }), hide: (r) => !canImpound || !!r.outcome },
    { label: 'Record another outcome', onClick: (r) => setAct({ kind: 'outcome', row: r }), hide: (r) => !canImpound || !!r.outcome },
  ];

  return (
    <div>
      {flashRegion}
      {confirm.node}
      <Lead>
        <b>The holding period is not the council's to choose.</b> It is seven days for an animal that cannot be
        identified and fourteen for one that can, because an owner who can be told has to be given the chance to claim
        it. Nothing irreversible is done before the period runs out, and this module refuses to do it: the one exception
        is euthanasia on veterinary advice, which needs the vet's name and what they advised. An animal still here with
        its period run out is the worst state this register can be in, so it is drawn in red.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap lg-items-center">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
          Only the animals still here
        </label>
      </div>
      <DataGrid gridId="ca:pound" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canImpound ? 'Impound an animal' : undefined} onCreate={canImpound ? () => setSeizing(true) : undefined}
        empty={emptyState('No animal is in the pound.',
          'An animal is impounded with what is known about it at the door: its species, its colour and the microchip number from a scan. If the scan matches the register the owner is found at once and the holding period becomes fourteen days instead of seven.')} />
      {seizing && <ImpoundEditor onClose={() => setSeizing(false)}
        onSaved={(m) => { setSeizing(false); setKey((k) => k + 1); setFlash(m); }} />}
      {act && <PoundAction kind={act.kind} row={act.row} onClose={() => setAct(null)}
        onSaved={(m) => { setAct(null); setKey((k) => k + 1); setFlash(m); }} onError={setErr} />}
    </div>
  );
}

function ImpoundEditor({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ species: 'dog', reason: 'roaming' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try {
      const r: any = await api.animalImpound(f);
      onSaved(`${r.impoundNumber} impounded. ${r.holdingNote}`);
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Impound an animal" width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Impound it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <Lead tone="plain">
        <b>Scan it first.</b> A microchip number that is already on the register finds the owner without anybody typing
        a name, and it changes the holding period from seven days to fourteen, because an owner who can be told has to be
        given the chance to claim the animal.
      </Lead>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-animals-workspace__declarations-w-200"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Microchip, from the scan</label>
          <input className="lg-input" value={f.microchipScanned || ''} onChange={(e) => setF((s: any) => ({ ...s, microchipScanned: e.target.value }))} /></div>
        <div className="lg-animals-workspace__animal-editor-w-120"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Species</label>
          <select className="lg-input" value={f.species} onChange={(e) => setF((s: any) => ({ ...s, species: e.target.value }))}>
            {Object.entries(SPECIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-animals-workspace__declarations-w-200"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Why it was seized</label>
          <select className="lg-input" value={f.reason} onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))}>
            {Object.entries(SEIZE_REASON).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-flex-1 lg-animals-workspace__div-i4"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Breed</label>
          <input className="lg-input" value={f.breed || ''} onChange={(e) => setF((s: any) => ({ ...s, breed: e.target.value }))} /></div>
        <div className="lg-animals-workspace__animal-editor-w-140"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Colour</label>
          <input className="lg-input" value={f.colour || ''} onChange={(e) => setF((s: any) => ({ ...s, colour: e.target.value }))} /></div>
        <div className="lg-animals-workspace__animal-editor-w-110"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Sex</label>
          <select className="lg-input" value={f.sex || ''} onChange={(e) => setF((s: any) => ({ ...s, sex: e.target.value }))}>
            <option value="">Unknown</option><option value="male">Male</option><option value="female">Female</option>
          </select></div>
      </div>
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">How it looks, in a sentence</label>
      <input className="lg-input" placeholder="Large, brindle, no collar, thin" value={f.description || ''}
        onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} />
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-animals-workspace__incident-editor-w-210"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Seized</label>
          <input type="datetime-local" className="lg-input" value={f.seizedAt || ''} onChange={(e) => setF((s: any) => ({ ...s, seizedAt: e.target.value }))} /></div>
        <div className="lg-flex-1 lg-animals-workspace__div-i5"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">From where</label>
          <input className="lg-input" value={f.seizedFrom || ''} onChange={(e) => setF((s: any) => ({ ...s, seizedFrom: e.target.value }))} /></div>
        <div className="lg-flex-1 lg-animals-workspace__div-i5"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Held at</label>
          <input className="lg-input" placeholder="the council's own setting if left blank" value={f.facility || ''}
            onChange={(e) => setF((s: any) => ({ ...s, facility: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Notes</label>
      <textarea className="lg-input lg-animals-workspace__animal-editor-textarea" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Drawer>
  );
}

function PoundAction({ kind, row, onClose, onSaved, onError }: {
  kind: string; row: any; onClose: () => void; onSaved: (m: string) => void; onError: (m: string) => void;
}) {
  const [f, setF] = useState<any>({ outcome: 'rehomed' });
  const [quote, setQuote] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => {
    if (kind !== 'reclaim') return;
    api.animalReclaimQuote(row.id).then(setQuote).catch((e: any) => setErr(e?.message || String(e)));
  }, [kind, row.id]);

  const left = Number(row.daysLeft);
  const insidePeriod = !!row.holdingUntil && left >= 0;

  async function run() {
    setErr(null);
    try {
      if (kind === 'identify') {
        const r: any = await api.animalIdentifyImpounded(row.id, { microchipScanned: f.microchipScanned, animalId: f.animalId });
        onSaved(`Identified. The holding period is now ${r.holdingDays} days, to ${fmtDate(r.holdingUntil)}.`);
      } else if (kind === 'reclaim') {
        const r: any = await api.animalReclaim(row.id, { releasedTo: f.releasedTo, waiveFees: !!f.waiveFees, detail: f.detail });
        onSaved(Number(r.charged) > 0
          ? `Released. ${fmtMoney(r.charged)} raised as a charge${r.chargeNumber ? ` (${r.chargeNumber})` : ''}.`
          : 'Released with no fee.');
      } else {
        await api.animalCloseImpound(row.id, f);
        onSaved('Outcome recorded.');
      }
    } catch (e: any) { setErr(e?.message || String(e)); onError(''); }
  }

  const TITLES3: Record<string, string> = {
    identify: 'Identify this animal', reclaim: 'Release it to its owner', outcome: 'Record what happened to it',
  };
  return (
    <Drawer title={TITLES3[kind] || 'The pound'} subtitle={row.impoundNumber} width={560} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(run)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}

      {kind === 'identify' && <>
        <Lead tone="plain">
          Identifying the animal <b>lengthens</b> the holding period to fourteen days, because its owner can now be told
          it is here. The period only ever moves outwards: a later identification never shortens a period an animal has
          already been held under.
        </Lead>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Microchip number</label>
        <input className="lg-input" value={f.microchipScanned || row.microchipScanned || ''}
          onChange={(e) => setF((s: any) => ({ ...s, microchipScanned: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted">
          The number has to be on the register already. If the animal is not on it, add it on the register screen first
          and then identify this impounding against it.
        </div>
      </>}

      {kind === 'reclaim' && <>
        <Lead tone="plain">
          What the pound is owed is raised as charges through the one payments path, so a counter takes the money the way
          it takes everything else and a council that waives it waives it the way it waives everything else.
        </Lead>
        {quote && (
          <div className="lg-animals-workspace__animal-action-panel">
            {quote.lines.map((l: any, i: number) => (
              <div key={i} className="lg-flex lg-justify-between lg-fs-md lg-animals-workspace__pound-action-box">
                <span>{l.label}</span>
                <span>{l.priced ? fmtMoney(l.amount) : <i className="lg-text-warning">no figure set</i>}</span>
              </div>
            ))}
            <div className="lg-mt-2 lg-pt-2 lg-flex lg-justify-between lg-fw-800 lg-animals-workspace__pound-action-box-2">
              <span>To pay</span><span>{fmtMoney(quote.total)}</span>
            </div>
            {quote.note && <div className="lg-fs-md lg-text-warning lg-mt-2">{quote.note}</div>}
          </div>
        )}
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Released to</label>
        <input className="lg-input" value={f.releasedTo || row.ownerName || ''} onChange={(e) => setF((s: any) => ({ ...s, releasedTo: e.target.value }))} />
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-animals-workspace__animal-action-label">
          <input type="checkbox" checked={!!f.waiveFees} onChange={(e) => setF((s: any) => ({ ...s, waiveFees: e.target.checked }))} />
          Waive the fees
        </label>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Note</label>
        <input className="lg-input" value={f.detail || ''} onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      </>}

      {kind === 'outcome' && <>
        {insidePeriod && (
          <div className="lg-err lg-animals-workspace__pound-action-box-3" role="alert">
            This animal is held until {fmtDate(row.holdingUntil)}, which is {left} more day(s). Rehoming, transferring
            or euthanasing it before then is refused, because that is the time the Companion Animals Act gives its owner
            to claim it. The one exception is euthanasia on veterinary advice, which needs the vet's name and what they
            advised.
          </div>
        )}
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">What happened</label>
        <select className="lg-input" value={f.outcome} onChange={(e) => setF((s: any) => ({ ...s, outcome: e.target.value }))}>
          <option value="rehomed">Rehomed</option>
          <option value="transferred">Transferred to an organisation</option>
          <option value="euthanased">Euthanased</option>
          <option value="died">Died</option>
          <option value="escaped">Escaped</option>
          <option value="released_no_fee">Released with no fee</option>
        </select>
        {['rehomed', 'transferred', 'released_no_fee'].includes(f.outcome) && <>
          <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">To whom</label>
          <input className="lg-input" value={f.releasedTo || ''} onChange={(e) => setF((s: any) => ({ ...s, releasedTo: e.target.value }))} />
        </>}
        {f.outcome === 'euthanased' && <>
          <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('euthanasiaReason')}>Why<RequiredMark /></label>
          <textarea {...form.require('euthanasiaReason', 'Why', f.euthanasiaReason)} className="lg-input lg-animals-workspace__pound-action-textarea"
            value={f.euthanasiaReason || ''} onChange={(e) => setF((s: any) => ({ ...s, euthanasiaReason: e.target.value }))} />
          <label className="lg-block lg-animals-workspace__animal-editor-lbl-label" htmlFor={form.id('euthanasiaAuthorisedBy')}>Who authorised it<RequiredMark /></label>
          <input {...form.require('euthanasiaAuthorisedBy', 'Who authorised it', f.euthanasiaAuthorisedBy)} className="lg-input"
            value={f.euthanasiaAuthorisedBy || ''} onChange={(e) => setF((s: any) => ({ ...s, euthanasiaAuthorisedBy: e.target.value }))} />
          <div className="lg-fs-md lg-text-muted lg-mb-2">
            An animal destroyed with nobody named on the record is the entry an audit stops on.
          </div>
          <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Method</label>
          <input className="lg-input" value={f.euthanasiaMethod || ''} onChange={(e) => setF((s: any) => ({ ...s, euthanasiaMethod: e.target.value }))} />
          {insidePeriod && <>
            <div className="lg-fw-700 lg-text-brand lg-animals-workspace__pound-action-box-4">The veterinary advice, which is the only lawful way past the holding period</div>
            <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">The vet</label>
            <input className="lg-input" value={f.vetName || ''} onChange={(e) => setF((s: any) => ({ ...s, vetName: e.target.value }))} />
            <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">What they advised</label>
            <textarea className="lg-input lg-animals-workspace__pound-action-textarea" value={f.vetAdvice || ''} onChange={(e) => setF((s: any) => ({ ...s, vetAdvice: e.target.value }))} />
          </>}
        </>}
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Note</label>
        <input className="lg-input" value={f.detail || ''} onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      </>}
    </Drawer>
  );
}

// ===========================================================================
// THE ANNUAL RETURN
// ===========================================================================
function AnnualReturn() {
  const [year, setYear] = useState('');
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.animalAnnualReturn(year || undefined).then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, [year]);
  const years = (() => {
    const now = new Date();
    const cur = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    const out: string[] = [];
    for (let y = cur; y >= cur - 5; y--) out.push(String(y));
    return out;
  })();
  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;
  return (
    <div>
      <Lead>
        The figures the Act's annual return is built from, for one financial year. They are <b>prepared, not lodged</b>:
        iConciergeCRM sends nothing to the Office of Local Government, and these are the numbers to enter where the OLG asks for
        them. The pound counts are why each impounding records exactly one outcome.
      </Lead>
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4 lg-wrap">
        <div><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Financial year beginning</label>
          <select className="lg-input lg-animals-workspace__register-w-160" value={year} onChange={(e) => setYear(e.target.value)}>
            <option value="">This year</option>
            {years.map((y) => <option key={y} value={y}>{y}/{String(Number(y) + 1).slice(2)}</option>)}
          </select></div>
        <div className="lg-text-muted lg-fs-md lg-pb-3">
          {fmtDate(d.period.start)} to {fmtDate(d.period.end)}
        </div>
      </div>

      <div className="lg-grid lg-gap-4 lg-animals-workspace__div-i18">
        <ReturnCard title="Registrations taken">
          <Row2 k="Lifetime registrations" v={d.registrations.lifetime} />
          <Row2 k="Annual permits" v={d.registrations.annualPermits} />
          <Row2 k="Of those, exempt (no fee)" v={d.registrations.exempt} />
          <Row2 k="Fees raised" v={fmtMoney(d.registrations.feesRaised)} strong />
        </ReturnCard>
        <ReturnCard title="Declarations made">
          <Row2 k="Dangerous" v={d.declarations.dangerous} />
          <Row2 k="Menacing" v={d.declarations.menacing} />
          <Row2 k="Restricted" v={d.declarations.restricted} />
          <Row2 k="Revoked in the year" v={d.declarations.revoked} />
        </ReturnCard>
        <ReturnCard title="Attacks and nuisance">
          <Row2 k="Attacks on people" v={d.incidents.attacksOnPeople} strong />
          <Row2 k="Attacks on animals" v={d.incidents.attacksOnAnimals} />
          <Row2 k="Nuisance reports" v={d.incidents.nuisance} />
          <Row2 k="Reported to the OLG" v={d.incidents.reportedToOlg} />
        </ReturnCard>
        <ReturnCard title="The pound">
          <Row2 k="Animals seized" v={d.pound.seized} strong />
          <Row2 k="Reclaimed by their owner" v={d.pound.reclaimed} />
          <Row2 k="Rehomed" v={d.pound.rehomed} />
          <Row2 k="Transferred" v={d.pound.transferred} />
          <Row2 k="Euthanased" v={d.pound.euthanased} />
          <Row2 k="Still held at the end" v={d.pound.stillHeld} />
        </ReturnCard>
      </div>

      <RegistryFileButton />
      {(d.byCategory || []).length > 0 && (
        <div className="lg-mt-5">
          <div className="lg-fw-700 lg-text-brand lg-animals-workspace__annual-return-box">Registrations by category</div>
          <table className="lg-w-full lg-collapse lg-fs-md">
            <thead><tr>{['Category', 'Registrations', 'Fees'].map((h, i) => (
              <th key={h} className={`lg-text-muted lg-fw-600 lg-animals-workspace__annual-return-head-cell ${(i === 0) ? 'lg-animals-workspace__th-i19--v1a' : 'lg-animals-workspace__th-i19--v1b'}`}>{h}</th>
            ))}</tr></thead>
            <tbody>
              {d.byCategory.map((c: any) => (
                <tr key={c.categoryCode}>
                  <td className="lg-animals-workspace__annual-return-rtd">{String(c.categoryCode).replace(/_/g, ' ')}</td>
                  <td className="lg-text-right lg-animals-workspace__annual-return-rtd">{c.n}</td>
                  <td className="lg-text-right lg-animals-workspace__annual-return-rtd">{fmtMoney(c.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="lg-mt-4 lg-fs-md lg-text-muted">{d.lodgement}</div>
    </div>
  );
}
function ReturnCard({ title, children }: { title: string; children: any }) {
  return (
    <div className="lg-p-4 lg-animals-workspace__return-card-box">
      <div className="lg-fw-700 lg-text-brand lg-mb-2">{title}</div>
      {children}
    </div>
  );
}
function Row2({ k, v, strong }: { k: string; v: any; strong?: boolean }) {
  return (
    <div className="lg-flex lg-justify-between lg-fs-md lg-animals-workspace__pound-action-box">
      <span className="lg-text-muted">{k}</span>
      <span className={`lg-tabular ${(strong) ? 'lg-animals-workspace__span-i20--v1a' : 'lg-animals-workspace__span-i20--v1b'}`}>{v}</span>
    </div>
  );
}

// ===========================================================================
// SETTINGS
// ===========================================================================
function Settings({ canConfig }: { canConfig: boolean }) {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const form = useDialogForm();
  useEffect(() => { api.animalSettings().then((r) => { setS(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e))); }, []);
  async function save() {
    setErr(null);
    try {
      const r = await api.animalSaveSettings({
        holdingDaysUnidentified: Number(s.holdingDaysUnidentified),
        holdingDaysIdentified: Number(s.holdingDaysIdentified),
        permitMonths: Number(s.permitMonths),
        renewalReminderDays: s.renewalReminderDays === '' || s.renewalReminderDays === null ? null : Number(s.renewalReminderDays),
        poundName: s.poundName, poundAddress: s.poundAddress, poundPhone: s.poundPhone,
        catDesexingAgeMonths: Number(s.catDesexingAgeMonths), carWording: s.carWording, jurisdiction: s.jurisdiction || 'NSW',
      });
      setS(r); setFlash('Saved.');
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  if (!s) return err ? <div className="lg-err" role="alert">{err}</div> : <div className="lg-text-muted">Loading…</div>;
  return (
    <div className="lg-animals-workspace__settings-max-w-700">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <Lead>
        Two of these have a floor the council cannot go under. An animal that cannot be identified is held for at least
        seven days and one that can for at least fourteen, because an owner who can be told has to be given the chance to
        claim it. A shorter figure is refused here rather than producing animals destroyed while their owners were still
        entitled to claim them.
      </Lead>
      <fieldset disabled={!canConfig} className="lg-p-0 lg-m-0 lg-animals-workspace__settings-fieldset">
        <div className="lg-fw-700 lg-text-brand lg-animals-workspace__pound-action-box-4">The Act this council registers under</div>
        <div className="lg-animals-workspace__settings-w-360"><select className="lg-input" aria-label="The Act this council registers under" value={s.jurisdiction || 'NSW'} onChange={(e) => setS((x: any) => ({ ...x, jurisdiction: e.target.value }))}>
          <option value="NSW">NSW: Companion Animals Act 1998</option><option value="WA">WA: Dog Act 1976 and Cat Act 2011</option></select></div>
        <div className="lg-fs-md lg-text-muted">Under the WA Acts a dog or cat is registered for one year, three years or life, a term registration runs to 31 October, and an impounded animal is held for at least 3 days.</div>
        <div className="lg-fw-700 lg-text-brand lg-animals-workspace__pound-action-box-4">The pound's clock</div>
        <div className="lg-flex lg-gap-4 lg-wrap">
          <div className="lg-animals-workspace__settings-w-230"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Days held, cannot be identified</label>
            <input type="number" min={s.jurisdiction === 'WA' ? 3 : 7} className="lg-input" value={s.holdingDaysUnidentified ?? 7}
              onChange={(e) => setS((x: any) => ({ ...x, holdingDaysUnidentified: e.target.value }))} /></div>
          <div className="lg-animals-workspace__settings-w-230"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Days held, can be identified</label>
            <input type="number" min={s.jurisdiction === 'WA' ? 3 : 14} className="lg-input" value={s.holdingDaysIdentified ?? 14}
              onChange={(e) => setS((x: any) => ({ ...x, holdingDaysIdentified: e.target.value }))} /></div>
        </div>
        <div className="lg-fw-700 lg-text-brand lg-animals-workspace__animal-editor-box">Annual permits</div>
        <div className="lg-flex lg-gap-4 lg-wrap">
          <div className="lg-animals-workspace__settings-w-180"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">How many months a permit runs</label>
            <input type="number" className="lg-input" value={s.permitMonths ?? 12}
              onChange={(e) => setS((x: any) => ({ ...x, permitMonths: e.target.value }))} /></div>
          <div className="lg-animals-workspace__settings-w-230"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Remind this many days before expiry</label>
            <input type="number" className="lg-input" value={s.renewalReminderDays ?? ''} placeholder="leave empty for none"
              onChange={(e) => setS((x: any) => ({ ...x, renewalReminderDays: e.target.value }))} /></div>
          <div className="lg-animals-workspace__settings-w-230"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">A cat needs a permit if not desexed by</label>
            <input type="number" className="lg-input" value={s.catDesexingAgeMonths ?? 4}
              onChange={(e) => setS((x: any) => ({ ...x, catDesexingAgeMonths: e.target.value }))} />
            <div className="lg-fs-sm lg-text-muted">months of age</div></div>
        </div>
        <div className="lg-fw-700 lg-text-brand lg-animals-workspace__animal-editor-box">The pound</div>
        <div className="lg-fs-md lg-text-muted lg-mb-2">
          Named rather than assumed, because most NSW councils contract their pound to an animal welfare organisation,
          and this is what a resident is told when their animal is there.
        </div>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-flex-1 lg-animals-workspace__div-i21"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Name</label>
            <input className="lg-input" value={s.poundName || ''} onChange={(e) => setS((x: any) => ({ ...x, poundName: e.target.value }))} /></div>
          <div className="lg-flex-1 lg-animals-workspace__div-i21"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Address</label>
            <input className="lg-input" value={s.poundAddress || ''} onChange={(e) => setS((x: any) => ({ ...x, poundAddress: e.target.value }))} /></div>
          <div className="lg-animals-workspace__bar-w-170"><label className="lg-block lg-animals-workspace__animal-editor-lbl-label">Telephone</label>
            <input className="lg-input" value={s.poundPhone || ''} onChange={(e) => setS((x: any) => ({ ...x, poundPhone: e.target.value }))} /></div>
        </div>
        <label className="lg-block lg-animals-workspace__animal-editor-lbl-label">What a resident is told about the register the council does not run</label>
        <textarea className="lg-input lg-animals-workspace__animal-action-textarea" value={s.carWording || ''}
          onChange={(e) => setS((x: any) => ({ ...x, carWording: e.target.value }))} />
        <div className="lg-fs-md lg-text-muted">
          Shown to an owner beside their own animal, in the resident app. The NSW Companion Animals Register is run by
          the Office of Local Government; iConciergeCRM transmits nothing to it, and a council updates it in the OLG's own
          system.
        </div>
        {canConfig && <div className="lg-mt-4">{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save settings</button></div>}
      </fieldset>
    </div>
  );
}

// ===========================================================================
function Stat({ label, v, color }: { label: string; v: any; color?: string }) {
  return <div><div className="lg-fs-xl lg-fw-800 lg-animals-workspace__div-i23" style={cssVars({ '--lg-animals-workspace-i23-color': cssPx(color || PURPLE) })}>{v}</div><div className="lg-fs-sm lg-text-muted">{label}</div></div>;
}
function Field({ label, children }: { label: string; children: any }) {
  return (
    <div className="lg-flex lg-gap-3 lg-fs-md lg-animals-workspace__field-ruled">
      <span className="lg-text-muted lg-shrink-0 lg-animals-workspace__animal-action-w-150">{label}</span>
      <span className="lg-flex-1 lg-animals-workspace__span-i2">{children}</span>
    </div>
  );
}
function Block({ title, children }: { title: string; children: any }) {
  return <div className="lg-mt-4">
    <div className="lg-fw-700 lg-text-brand lg-animals-workspace__block-box">{title}</div>
    {children}
  </div>;
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as AnimalsDashboard };

// ===========================================================================
// WARNINGS AND HISTORY FOR A PERSON OR A PROPERTY (WP13.09)
// ===========================================================================
function WarningsHistory() {
  const [q, setQ] = useState(''); const [people, setPeople] = useState<any[]>([]); const [props, setProps] = useState<any[]>([]);
  const [who, setWho] = useState<string>(''); const [h, setH] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  const find = async () => {
    setErr(null); if (q.trim().length < 2) return;
    try { const [c, p] = await Promise.all([api.searchCustomers(q.trim()), api.searchPropertiesTool(q.trim())]); setPeople(c.slice(0, 8)); setProps(p.slice(0, 8)); } catch (e: any) { setErr(e.message); }
  };
  const open = async (kind: 'customerId' | 'propertyId', id: string, label: string) => {
    setErr(null); setWho(label);
    try { setH(await api.animalHistory({ [kind]: id })); setPeople([]); setProps([]); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div>
      <Lead>A person or a property, with their animals, any declaration, the attacks and nuisance reports, and every penalty notice and caution, in one place.</Lead>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end">
        <label className="lg-label">Person or address<input className="lg-input lg-animals-workspace__input-i25" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') find(); }} /></label>
        <button type="button" className="lg-btn--ghost" onClick={find}>Find</button>
      </div>
      {people.map((c) => <div key={c.id}><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-animals-workspace__warnings-history-btn" onClick={() => open('customerId', c.id, c.name)}>{c.name} ({c.customerNumber})</button></div>)}
      {props.map((p) => <div key={p.id}><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-animals-workspace__warnings-history-btn" onClick={() => open('propertyId', p.id, p.address)}>{p.address}</button></div>)}
      {h && <div className="lg-animals-workspace__warnings-history-box-box">
        <h3 className="lg-fs-lg lg-text-brand lg-animals-workspace__warnings-history-heading">{who}</h3>
        {h.warnings.length ? <div role="status" className="lg-fs-md lg-animals-workspace__warnings-history-callout">{h.warnings.join(' · ')}</div>
          : <div className="lg-text-muted lg-fs-md">No warnings.</div>}
        <div className="lg-fs-md lg-mt-2"><b>Animals:</b> {h.animals.length ? h.animals.map((a: any) => `${a.name || a.animalNumber} (${a.species}${a.status !== 'active' ? `, ${a.status}` : ''})`).join('; ') : 'none'}</div>
        <div className="lg-fs-md lg-mt-1"><b>Declarations:</b> {h.declarations.length ? h.declarations.map((d: any) => `${String(d.declarationType).replace(/_/g, ' ')}, ${String(d.stage).replace(/_/g, ' ')}${d.declaredDate ? ` ${fmtDate(d.declaredDate)}` : ''}`).join('; ') : 'none'}</div>
        <div className="lg-fs-md lg-mt-1"><b>Attacks and nuisance:</b> {h.incidents.length ? h.incidents.map((i: any) => `${String(i.kind).replace(/_/g, ' ')} ${fmtDate(i.happenedAt)}${i.outcome ? ` (${String(i.outcome).replace(/_/g, ' ')})` : ''}`).join('; ') : 'none'}</div>
        <table className="lg-table lg-mt-2" ><thead><tr>{['Notice', 'Offence', 'Date', 'Status', 'Amount'].map((x) => <th key={x} className="lg-th">{x}</th>)}</tr></thead>
          <tbody>{h.infringements.map((n: any) => <tr key={n.id}><td className="lg-td">{n.noticeNumber}</td><td className="lg-td">{n.offence}</td><td className="lg-td">{fmtDate(n.offenceAt)}</td><td className="lg-td">{String(n.status).replace(/_/g, ' ')}</td><td className="lg-td">{n.amount == null ? '' : fmtMoney(n.amount)}</td></tr>)}
            {!h.infringements.length && <tr><td className="lg-td" colSpan={5}>No penalty notices or cautions.</td></tr>}</tbody></table>
      </div>}
    </div>
  );
}
