import { useEffect, useMemo, useState } from 'react';
import { bk43Api } from './api';
import { fmtDate, fmtDateTime, useFlash, StatusChip, type StatusTone } from './ui';
import { DataGrid, GridCol, GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { DateInput } from './DateInput';
import { ScreenTabs } from './ScreenTabs';
import { FileDocuments } from './FileDocuments';
import { PasswordInput } from './PasswordInput';
import './styles/screens/itsm.css';
import './styles/screens/bookings43.css';

/* =============================================================================
 * BOOKINGS (build 43, BKG-08 to BKG-11)
 *
 *   FleetDriversKeys      Plant and Fleet: the register of drivers, each pool
 *                         vehicle's licence class, key and Outlook mailbox, keys
 *                         on each booking, and the connection settings.
 *   SportsgroundSeasons   Venue Hire: seasons, club applications, the fixture
 *                         grid, issuing, wet weather closures, ground condition.
 *   InternalRooms         Venue Hire: rooms, Outlook sync, panels, occupancy.
 *   LibraryAdmin          Venue Hire: the library system connection, member
 *                         checks, loanable items and loans with waitlists.
 *   MyRoomBookings        My Workspace: book an internal room, check in.
 * ===========================================================================*/
const err = (e: any) => String(e?.message || e);
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const KEY: Record<string, [string, StatusTone]> = { not_issued: ['Not issued', 'neutral'], authorised: ['Authorised', 'progress'], out: ['Key out', 'waiting'], returned: ['Returned', 'good'], revoked: ['Withdrawn', 'neutral'], failed: ['Not authorised', 'bad'] };
const toLocal = (d: Date) => { const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

// ============================================================================ FLEET
export function FleetDriversKeys({ canConfig }: { canConfig: boolean }) {
  return <ScreenTabs remember="fleet.drivers" tabs={[
    { key: 'drivers', label: 'Drivers', render: () => <FleetDrivers /> },
    { key: 'vehicles', label: 'Vehicles', render: () => <FleetVehicles /> },
    { key: 'keys', label: 'Bookings and Keys', render: () => <FleetKeys /> },
    { key: 'settings', label: 'Settings', render: () => <FleetSettings canConfig={canConfig} /> },
  ]} />;
}

function FleetDrivers() {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null); const [people, setPeople] = useState<any[]>([]); const [cfg, setCfg] = useState<any>(null);
  const load = () => bk43Api.drivers().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); bk43Api.fleetEmployees().then(setPeople).catch(() => setPeople([])); bk43Api.fleetSettings().then(setCfg).catch(() => setCfg(null)); }, []);
  const cols: GridCol[] = [
    { key: 'name', label: 'Driver' }, { key: 'employeeNumber', label: 'Employee' }, { key: 'licenceClasses', label: 'Classes', render: (r: any) => (r.licenceClasses || []).join(', ') },
    { key: 'licenceExpires', label: 'Licence expires', render: (r: any) => fmtDate(r.licenceExpires) }, { key: 'source', label: 'Checked by' },
    { key: 'inductionCompletedOn', label: 'Inducted', render: (r: any) => (r.inductionCompletedOn ? fmtDate(r.inductionCompletedOn) : 'No') },
    { key: 'current', label: 'May drive', render: (r: any) => <StatusChip label={r.current ? 'Current' : 'Not current'} tone={r.current ? 'good' : 'bad'} />, value: (r: any) => (r.current ? 'Current' : 'Not current') },
  ];
  return (
    <div>
      <p className="lg-fs-md lg-text-muted">{cfg?.eligibilityRequired ? 'Bookings are checked against this register: a driver needs a current, verified licence of the vehicle\'s class' + (cfg?.inductionRequired ? ' and the fleet induction.' : '.') : 'The register is kept, but bookings are not yet checked against it. Switch the check on under Settings.'}</p>
      <DataGrid gridId="fleet:drivers" columns={cols} rows={rows} error={problem} onRowClick={(r) => setOpen(r)} createLabel="Add a driver" onCreate={() => setOpen({ licenceClasses: ['C'] })}
        empty="No driver is on the register yet. Add each member of staff who drives pool vehicles, with their licence." />
      {open && <DriverDrawer initial={open} people={people} classes={cfg?.licenceClasses || ['C', 'LR', 'MR', 'HR', 'HC', 'MC', 'R']} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); load(); }} />}
    </div>
  );
}

function DriverDrawer({ initial, people, classes, onClose, onSaved }: { initial: any; people: any[]; classes: string[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>({ ...initial, licenceExpires: initial.licenceExpires || '', inductionCompletedOn: initial.inductionCompletedOn || '' });
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setD((x: any) => ({ ...x, [k]: v }));
  const save = async (verify: boolean) => {
    setBusy(true);
    try { await bk43Api.saveDriver({ ...d, verify }); onSaved(); } catch (e) { form.fail(err(e)); } finally { setBusy(false); }
  };
  return (
    <Drawer title={d.id ? d.name : 'Add a driver'} onClose={onClose} width={720} guided={false}
      footer={<><button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button>{form.whyDisabled}
        <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => save(false)}>Save</button>
        <button {...form.saveButton(() => save(true), { busy })} className="lg-btn">I have sighted the licence: save and verify</button></>}>
      {form.banner}
      {d.problems?.length > 0 && <p className="lg-itsm__warn">{d.problems.join(' ')}</p>}
      <div className="lg-itsm__form">
        {!d.id && <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('emp')}>Member of staff<RequiredMark /></label>
          <select {...form.require('emp', 'The member of staff', d.employeeId)} className="lg-input" value={d.employeeId || ''} onChange={(e) => set('employeeId', e.target.value)}>
            <option value="">Choose</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeNumber})</option>)}</select></div>}
        <div><label className="lg-label" htmlFor={form.id('ln')}>Licence number</label><input id={form.id('ln')} className="lg-input" value={d.licenceNumber || ''} onChange={(e) => set('licenceNumber', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('le')}>Licence expires</label><DateInput id={form.id('le')} value={d.licenceExpires} onChange={(e) => set('licenceExpires', e.target.value)} /></div>
        <div className="lg-itsm__wide"><span className="lg-label">Licence classes</span><div className="lg-itsm__row">{classes.map((c) => <label key={c} className="lg-fs-md"><input type="checkbox" checked={(d.licenceClasses || []).includes(c)} onChange={(e) => set('licenceClasses', e.target.checked ? [...(d.licenceClasses || []), c] : (d.licenceClasses || []).filter((x: string) => x !== c))} /> {c}</label>)}</div></div>
        <div><label className="lg-label" htmlFor={form.id('ind')}>Fleet induction completed</label><DateInput id={form.id('ind')} value={d.inductionCompletedOn} onChange={(e) => set('inductionCompletedOn', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('kc')}>Key cabinet PIN or card number</label><PasswordInput className="lg-input" id={form.id('kc')} value={d.keyCredential || ''} onChange={(e: any) => set('keyCredential', e.target.value)} placeholder={d.keyCredentialSet ? 'Set; type to replace' : ''} /></div>
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('dl')}>Driver Licences record (where the council issues licences)</label><input id={form.id('dl')} className="lg-input" value={d.dlLicenceId || ''} onChange={(e) => set('dlLicenceId', e.target.value)} placeholder="Leave empty for a licence sighted by the fleet officer" /></div>
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('nt')}>Notes</label><textarea id={form.id('nt')} className="lg-input" rows={2} value={d.notes || ''} onChange={(e) => set('notes', e.target.value)} /></div>
      </div>
      {d.verifiedAt && <p className="lg-fs-sm lg-text-muted lg-mt-2">Verified {fmtDateTime(d.verifiedAt)}{d.verifiedBy ? ` by ${d.verifiedBy}` : ''}.</p>}
    </Drawer>
  );
}

function FleetVehicles() {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null); const [open, setOpen] = useState<any | null>(null);
  const form = useDialogForm();
  const load = () => bk43Api.fleetVehicles().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [{ key: 'plantNumber', label: 'Vehicle' }, { key: 'name', label: 'Name' }, { key: 'registration', label: 'Registration' },
    { key: 'licenceClassRequired', label: 'Licence class needed' }, { key: 'keyId', label: 'Key number' }, { key: 'exchangeMailbox', label: 'Outlook resource mailbox' }];
  const save = () => bk43Api.saveFleetVehicle(open.id, open).then(() => { setOpen(null); load(); }).catch((e) => form.fail(err(e)));
  return (
    <div>
      <DataGrid gridId="fleet:vehicles" columns={cols} rows={rows} error={problem} onRowClick={(r) => setOpen({ ...r })}
        empty="No pool vehicle is set up. Tick A pool vehicle that staff can book on the vehicle in the plant register." />
      {open && <Drawer title={`${open.plantNumber}: ${open.name}`} onClose={() => setOpen(null)} width={560} guided={false}
        footer={<><button type="button" className="lg-btn--ghost" onClick={() => setOpen(null)}>Close</button><button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
        {form.banner}
        <div className="lg-itsm__form">
          <div><label className="lg-label" htmlFor={form.id('lc')}>Licence class needed</label><select id={form.id('lc')} className="lg-input" value={open.licenceClassRequired || 'C'} onChange={(e) => setOpen({ ...open, licenceClassRequired: e.target.value })}>{['C', 'LR', 'MR', 'HR', 'HC', 'MC', 'R'].map((c) => <option key={c}>{c}</option>)}</select></div>
          <div><label className="lg-label" htmlFor={form.id('ki')}>Key number in the cabinet</label><input id={form.id('ki')} className="lg-input" value={open.keyId || ''} onChange={(e) => setOpen({ ...open, keyId: e.target.value })} /></div>
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('mb')}>Outlook resource mailbox (optional)</label><input id={form.id('mb')} className="lg-input" value={open.exchangeMailbox || ''} onChange={(e) => setOpen({ ...open, exchangeMailbox: e.target.value })} placeholder="ute.12@council.nsw.gov.au" /></div>
        </div>
      </Drawer>}
    </div>
  );
}

function FleetKeys() {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null); const [log, setLog] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => bk43Api.poolBookings().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const open = (r: any) => bk43Api.keyLog(r.id).then((x) => setLog({ ...x, row: r })).catch((e) => setProblem(err(e)));
  const key = (action: string) => bk43Api.manualKey(log.bookingId, action).then((x) => { setLog({ ...x, row: log.row }); setFlash(action === 'issued' ? 'Key recorded as issued.' : 'Key recorded as returned.'); load(); }).catch((e) => setProblem(err(e)));
  const cols: GridCol[] = [
    { key: 'bookingNumber', label: 'Booking' }, { key: 'plantNumber', label: 'Vehicle' }, { key: 'bookedBy', label: 'Booked by' },
    { key: 'startsAt', label: 'From', render: (r: any) => fmtDateTime(r.startsAt) }, { key: 'endsAt', label: 'Until', render: (r: any) => fmtDateTime(r.endsAt) }, { key: 'status', label: 'Booking' },
    { key: 'keyStatus', label: 'Key', render: (r: any) => <span><StatusChip label={(KEY[r.keyStatus] || [r.keyStatus])[0]} tone={(KEY[r.keyStatus] || [null, 'neutral'])[1] as StatusTone} />{r.keyLate ? <> <StatusChip label="Late" tone="bad" /></> : null}</span>, value: (r: any) => (KEY[r.keyStatus] || [r.keyStatus])[0] },
    { key: 'inCalendar', label: 'In Outlook', render: (r: any) => (r.calendarError ? r.calendarError : r.inCalendar ? 'Yes' : 'No') },
  ];
  return (
    <div>{flashRegion}
      <DataGrid gridId="fleet:keys" columns={cols} rows={rows} error={problem} onRowClick={open} empty="No pool vehicle has been booked yet. Staff book from My Workspace, Pool Vehicles." />
      {log && <Drawer title={`${log.bookingNumber}: keys`} onClose={() => setLog(null)} width={620} guided={false}>
        <dl className="lg-itsm__facts">
          <div><dt>Key</dt><dd>{(KEY[log.keyStatus] || [log.keyStatus])[0]}{log.keyLate ? ', returned late or still out' : ''}</dd></div>
          <div><dt>Out</dt><dd>{log.keyOutAt ? fmtDateTime(log.keyOutAt) : 'Not yet'}</dd></div><div><dt>Back</dt><dd>{log.keyInAt ? fmtDateTime(log.keyInAt) : 'Not yet'}</dd></div>
        </dl>
        {log.keyError && <p className="lg-itsm__warn">{log.keyError}</p>}
        <div className="lg-itsm__row lg-mt-2">
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => key('issued')}>Key issued</button>
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => key('returned')}>Key returned</button>
        </div>
        <div className="lg-itsm__section"><h3>Key events</h3><ul className="lg-itsm__list">{(log.events || []).map((e: any, i: number) => <li key={i}>{fmtDateTime(e.at)} {e.event} ({e.source}){e.by ? `, ${e.by}` : ''}{e.detail ? `. ${e.detail}` : ''}</li>)}{!(log.events || []).length && <li>None yet.</li>}</ul></div>
      </Drawer>}
    </div>
  );
}

function FleetSettings({ canConfig }: { canConfig: boolean }) {
  const form = useDialogForm();
  const [s, setS] = useState<any>(null); const [secret, setSecret] = useState(''); const [test, setTest] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  useEffect(() => { bk43Api.fleetSettings().then(setS).catch((e) => form.fail(err(e))); }, []);
  if (!s) return <p className="lg-text-muted">Loading.</p>;
  const set = (k: string, v: any) => setS((x: any) => ({ ...x, [k]: v }));
  const save = () => bk43Api.saveFleetSettings({ ...s, keySecret: secret || undefined }).then((x) => { setS(x); setSecret(''); setFlash('Saved.'); }).catch((e) => form.fail(err(e)));
  return (
    <div>{flashRegion}{form.banner}
      <p className="lg-itsm__note">{s.keyMode}</p>
      <div className="lg-itsm__form">
        <label className="lg-fs-md lg-itsm__wide"><input type="checkbox" disabled={!canConfig} checked={s.eligibilityRequired} onChange={(e) => set('eligibilityRequired', e.target.checked)} /> Refuse a booking by somebody who is not a current driver of the vehicle's licence class</label>
        <label className="lg-fs-md lg-itsm__wide"><input type="checkbox" disabled={!canConfig} checked={s.inductionRequired} onChange={(e) => set('inductionRequired', e.target.checked)} /> A driver must have completed the fleet induction</label>
        <label className="lg-fs-md lg-itsm__wide"><input type="checkbox" disabled={!canConfig} checked={s.maintenanceBlocks} onChange={(e) => set('maintenanceBlocks', e.target.checked)} /> A vehicle with a service overdue or due before the booking ends cannot be booked (a vehicle in the workshop never can)</label>
        <label className="lg-fs-md lg-itsm__wide"><input type="checkbox" disabled={!canConfig} checked={s.outlookEnabled} onChange={(e) => set('outlookEnabled', e.target.checked)} /> Write each booking to the booker's Outlook calendar, and to the vehicle's resource mailbox where it has one</label>
        <label className="lg-fs-md lg-itsm__wide"><input type="checkbox" disabled={!canConfig} checked={s.keyCabinetEnabled} onChange={(e) => set('keyCabinetEnabled', e.target.checked)} /> Connect the electronic key cabinet</label>
        <div><label className="lg-label" htmlFor={form.id('kp')}>Key cabinet</label><select id={form.id('kp')} disabled={!canConfig} className="lg-input" value={s.keyProvider} onChange={(e) => set('keyProvider', e.target.value)}><option value="generic">Generic key cabinet service</option><option value="keywatcher">KeyWatcher (through its integration service)</option><option value="traka">Traka (through its integration service)</option></select></div>
        <div><label className="lg-label" htmlFor={form.id('ks')}>Site or cabinet name</label><input id={form.id('ks')} readOnly={!canConfig} className="lg-input" value={s.keySite} onChange={(e) => set('keySite', e.target.value)} /></div>
        <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('ku')}>Key cabinet service address</label><input id={form.id('ku')} readOnly={!canConfig} className="lg-input" value={s.keyBaseUrl} onChange={(e) => set('keyBaseUrl', e.target.value)} placeholder="https://keys.council.local/api" /></div>
        <div><label className="lg-label" htmlFor={form.id('kk')}>Service key</label><PasswordInput className="lg-input" id={form.id('kk')} value={secret} onChange={(e: any) => setSecret(e.target.value)} placeholder={s.keySecretSet ? 'Set; type to replace' : ''} /></div>
        <div><label className="lg-label" htmlFor={form.id('lg')}>Late after (minutes past the booking)</label><input id={form.id('lg')} type="number" readOnly={!canConfig} className="lg-input" value={s.lateGraceMinutes} onChange={(e) => set('lateGraceMinutes', e.target.value)} /></div>
      </div>
      {canConfig && <div className="lg-itsm__row lg-mt-3"><button {...form.saveButton(save)} className="lg-btn">Save</button>
        <button type="button" className="lg-btn--ghost" onClick={() => bk43Api.testCabinet().then((r) => setTest(r.message)).catch((e) => setTest(err(e)))}>Test the key cabinet</button>{test && <span className="lg-fs-md">{test}</span>}</div>}
    </div>
  );
}

// ============================================================================ SPORTSGROUNDS
export function SportsgroundSeasons({ canConfig }: { canConfig: boolean }) {
  const [seasons, setSeasons] = useState<any[]>([]); const [seasonId, setSeasonId] = useState(''); const [lk, setLk] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null); const [edit, setEdit] = useState<any | null>(null);
  const load = () => bk43Api.seasons().then((r) => { setSeasons(r); setSeasonId((cur) => cur || (r.find((s: any) => ['allocating', 'open'].includes(s.status)) || r[0])?.id || ''); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); bk43Api.sgLookups().then(setLk).catch(() => setLk({ venues: [], feeCategories: [], documentTypes: [] })); }, []);
  const cols: GridCol[] = [{ key: 'name', label: 'Season' }, { key: 'sport', label: 'Sport' }, { key: 'startsOn', label: 'From', render: (r: any) => fmtDate(r.startsOn) }, { key: 'endsOn', label: 'To', render: (r: any) => fmtDate(r.endsOn) },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.status} tone={r.status === 'open' ? 'good' : r.status === 'allocating' ? 'progress' : 'neutral'} />, value: (r: any) => r.status },
    { key: 'grounds', label: 'Grounds', align: 'right' }, { key: 'applications', label: 'Clubs', align: 'right' }, { key: 'teams', label: 'Teams', align: 'right' }, { key: 'allocations', label: 'Allocated', align: 'right' }];
  return (
    <div>
      <DataGrid gridId="sg:seasons" columns={cols} rows={seasons} error={problem} onRowClick={(r) => { setSeasonId(r.id); bk43Api.season(r.id).then(setEdit).catch((e) => setProblem(err(e))); }}
        createLabel={canConfig ? 'New season' : undefined} onCreate={canConfig ? () => setEdit({ requiredDocuments: ['insurance', 'child_safety'], slotMinutes: 30, dayStart: '06:00', dayEnd: '22:00', grounds: [] }) : undefined}
        empty="No sportsground season is set up. A season is one round of allocation, such as Winter 2027, with its grounds and dates." />
      {edit && <SeasonDrawer initial={edit} lk={lk} canConfig={canConfig} onClose={() => setEdit(null)} onSaved={(s) => { setEdit(s); load(); }} />}
      {seasonId && <div className="lg-mt-3"><ScreenTabs remember="sg.season" tabs={[
        { key: 'grid', label: 'Fixture Grid', render: () => <FixtureGrid key={seasonId} seasonId={seasonId} canConfig={canConfig} onChanged={load} /> },
        { key: 'apps', label: 'Club Applications', render: () => <SeasonApplications key={seasonId} seasonId={seasonId} /> },
        { key: 'weather', label: 'Wet Weather', render: () => <WetWeather key={seasonId} seasonId={seasonId} lk={lk} /> },
        { key: 'condition', label: 'Ground Condition', render: () => <GroundCondition lk={lk} /> },
      ]} /></div>}
    </div>
  );
}

function SeasonDrawer({ initial, lk, canConfig, onClose, onSaved }: { initial: any; lk: any; canConfig: boolean; onClose: () => void; onSaved: (s: any) => void }) {
  const form = useDialogForm(); const confirm = useConfirm();
  const [d, setD] = useState<any>({ ...initial, applicationsClose: initial.applicationsClose ? toLocal(new Date(initial.applicationsClose)) : '' });
  const set = (k: string, v: any) => setD((x: any) => ({ ...x, [k]: v }));
  const save = () => bk43Api.saveSeason({ ...d, applicationsClose: d.applicationsClose ? new Date(d.applicationsClose).toISOString() : null }).then(onSaved).catch((e) => form.fail(err(e)));
  const act = async (a: string, l: string) => { if ((await confirm.ask({ title: `${l}?`, consequence: a === 'open' ? 'Clubs can apply in the app until applications close.' : a === 'allocate' ? 'Applications close and you place teams on the grid.' : 'The season is closed.', confirmLabel: l })) !== null) bk43Api.seasonAction(d.id, a).then(onSaved).catch((e) => form.fail(err(e))); };
  const ground = (venueId: string) => (d.grounds || []).find((g: any) => g.venueId === venueId);
  const setGround = (venueId: string, patch: any) => set('grounds', ground(venueId) ? d.grounds.map((g: any) => (g.venueId === venueId ? { ...g, ...patch } : g)) : [...(d.grounds || []), { venueId, capacity: 1, lit: false, lightsUntil: '17:30', ...patch }]);
  return (
    <Drawer title={d.id ? `${d.name} (${d.status})` : 'New season'} onClose={onClose} width={860} guided={false}
      footer={canConfig ? <><button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save season</button></> : undefined}>
      {form.banner}{confirm.node}
      {d.id && canConfig && <div className="lg-itsm__row lg-mb-3">
        {d.status === 'draft' && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => act('open', 'Open to clubs')}>Open to clubs</button>}
        {d.status === 'open' && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => act('allocate', 'Close applications and allocate')}>Close applications and allocate</button>}
        {['open', 'allocating', 'issued'].includes(d.status) && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => act('close', 'Close the season')}>Close the season</button>}
      </div>}
      <div className="lg-itsm__form">
        <div><label className="lg-label" htmlFor={form.id('n')}>Season<RequiredMark /></label><input {...form.require('n', 'A name', d.name)} className="lg-input" value={d.name || ''} onChange={(e) => set('name', e.target.value)} placeholder="Winter 2027" /></div>
        <div><label className="lg-label" htmlFor={form.id('sp')}>Sport</label><input id={form.id('sp')} className="lg-input" value={d.sport || ''} onChange={(e) => set('sport', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('f')}>First day</label><DateInput id={form.id('f')} value={d.startsOn || ''} onChange={(e) => set('startsOn', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('t')}>Last day</label><DateInput id={form.id('t')} value={d.endsOn || ''} onChange={(e) => set('endsOn', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('ac')}>Applications close</label><input id={form.id('ac')} type="datetime-local" className="lg-input" value={d.applicationsClose} onChange={(e) => set('applicationsClose', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('fc')}>Seasonal fee category</label><select id={form.id('fc')} className="lg-input" value={d.feeCategoryId || ''} onChange={(e) => set('feeCategoryId', e.target.value || null)}><option value="">The venue's standard rate</option>{(lk?.feeCategories || []).map((f: any) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></div>
        <div><label className="lg-label" htmlFor={form.id('ds')}>Grid starts</label><input id={form.id('ds')} type="time" className="lg-input" value={d.dayStart} onChange={(e) => set('dayStart', e.target.value)} /></div>
        <div><label className="lg-label" htmlFor={form.id('de')}>Grid ends</label><input id={form.id('de')} type="time" className="lg-input" value={d.dayEnd} onChange={(e) => set('dayEnd', e.target.value)} /></div>
      </div>
      <div className="lg-itsm__section"><h3>Documents every club sends</h3><div className="lg-itsm__row">{(lk?.documentTypes || []).filter((t: any) => t.code !== 'other').map(({ code: k, label: l }: any) => <label key={k} className="lg-fs-md"><input type="checkbox" checked={(d.requiredDocuments || []).includes(k)} onChange={(e) => set('requiredDocuments', e.target.checked ? [...(d.requiredDocuments || []), k] : d.requiredDocuments.filter((x: string) => x !== k))} /> {String(l)}</label>)}</div></div>
      <div className="lg-itsm__section"><h3>Grounds in the season</h3>
        <table className="lg-itsm__matrix"><thead><tr><th>Ground</th><th>In the season</th><th>Teams at once</th><th>Lit</th><th>Usable until</th></tr></thead><tbody>
          {(lk?.venues || []).map((v: any) => { const g = ground(v.id); return (
            <tr key={v.id}><td>{v.name}</td>
              <td><input type="checkbox" aria-label={`${v.name} in the season`} checked={!!g} onChange={(e) => (e.target.checked ? setGround(v.id, {}) : set('grounds', d.grounds.filter((x: any) => x.venueId !== v.id)))} /></td>
              <td><input type="number" aria-label={`Teams at once on ${v.name}`} className="lg-input" disabled={!g} value={g?.capacity || 1} onChange={(e) => setGround(v.id, { capacity: e.target.value })} /></td>
              <td><input type="checkbox" aria-label={`${v.name} is lit`} disabled={!g} checked={!!g?.lit} onChange={(e) => setGround(v.id, { lit: e.target.checked, lightsUntil: e.target.checked ? '21:00' : '17:30' })} /></td>
              <td><input type="time" aria-label={`${v.name} usable until`} className="lg-input" disabled={!g} value={g?.lightsUntil || '17:30'} onChange={(e) => setGround(v.id, { lightsUntil: e.target.value })} /></td></tr>); })}
        </tbody></table></div>
    </Drawer>
  );
}

function FixtureGrid({ seasonId, canConfig, onChanged }: { seasonId: string; canConfig: boolean; onChanged: () => void }) {
  const [g, setG] = useState<any>(null); const [day, setDay] = useState(6); const [team, setTeam] = useState<any | null>(null); const [moving, setMoving] = useState<any | null>(null);
  const [problem, setProblem] = useState<string | null>(null); const confirm = useConfirm(); const { setFlash, flashRegion } = useFlash();
  const load = () => bk43Api.grid(seasonId).then((x) => { setG(x); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { bk43Api.grid(seasonId).then((x) => { setG(x); setProblem(null); const used = x.allocations.map((a: any) => a.day); if (used.length) setDay(Math.min(...used)); }).catch((e) => setProblem(err(e))); }, [seasonId]);
  const mins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  if (!g) return problem ? <div className="lg-err" role="alert">{problem}</div> : <p className="lg-text-muted">Loading.</p>;
  const editable = ['open', 'allocating'].includes(g.season.status);
  const place = (venueId: string, start: string) => {
    if (!editable) return;
    const body = moving ? { id: moving.id, teamId: moving.teamId, venueId, day, start, end: (() => { const len = mins(moving.end) - mins(moving.start); const e = mins(start) + len; return `${String(Math.floor(e / 60)).padStart(2, '0')}:${String(e % 60).padStart(2, '0')}`; })() } : team ? { teamId: team.id, venueId, day, start } : null;
    if (!body) return;
    bk43Api.allocate(seasonId, body).then((r) => { setG(r.grid); setMoving(null); if (team && !r.grid.teams.find((t: any) => t.id === team.id)?.unplaced) setTeam(null); setFlash(r.clashes.length ? `Placed, with a clash: ${r.clashes[0]}` : 'Placed.'); onChanged(); }).catch((e) => setProblem(err(e)));
  };
  const chipAction = async (a: any) => {
    if (a.status !== 'draft' || !editable) return;
    const what = await confirm.ask({ title: `${a.club}: ${a.team}`, consequence: `${DAYS[a.day]} ${a.start} to ${a.end}.${a.clashes.length ? ` ${a.clashes.join(' ')}` : ''} Move it (then choose a cell) or remove it.`, confirmLabel: 'Move', danger: false, reason: { label: 'Type REMOVE to remove it instead', required: false } });
    if (what === null) return;
    if (String(what).trim().toUpperCase() === 'REMOVE') bk43Api.removeAllocation(a.id).then(() => { load(); onChanged(); }).catch((e) => setProblem(err(e)));
    else { setMoving(a); setTeam(null); }
  };
  const issue = async () => {
    const ok = await confirm.ask({ title: 'Issue the allocations?', consequence: `Each allocation becomes a weekly seasonal booking from ${fmtDate(g.season.startsOn)} to ${fmtDate(g.season.endsOn)}, approved, which raises its invoice. ${g.clashes.length ? `${g.clashes.length} clash${g.clashes.length === 1 ? '' : 'es'} remain and will be accepted.` : ''}`, confirmLabel: 'Issue' });
    if (ok !== null) bk43Api.issueSeason(seasonId, true).then((r) => { setFlash(`${r.allocations} allocations issued as ${r.bookings} bookings and ${r.invoices} invoices${r.skipped ? `; ${r.skipped} dates could not be booked` : ''}.`); load(); onChanged(); }).catch((e) => setProblem(err(e)));
  };
  const here = g.allocations.filter((a: any) => a.day === day);
  const slotMins = g.season.slotMinutes;
  return (
    <div>{flashRegion}{confirm.node}{problem && <div className="lg-err" role="alert">{problem}</div>}
      <div className="lg-itsm__filters">
        <label>Day<select className="lg-input" value={day} onChange={(e) => setDay(Number(e.target.value))}>{DAYS.map((d, i) => <option key={d} value={i}>{d} ({g.allocations.filter((a: any) => a.day === i).length})</option>)}</select></label>
        {canConfig && g.season.status === 'allocating' && <button type="button" className="lg-btn" onClick={issue}>Issue the allocations as bookings</button>}
        {moving && <span className="lg-fs-md">Moving {moving.team}: choose the new cell. <button type="button" className="lg-itsm__link-btn" onClick={() => setMoving(null)}>Stop</button></span>}
      </div>
      {!editable && <p className="lg-fs-md lg-text-muted">The grid is read only: the season is {g.season.status}.</p>}
      {g.clashes.length > 0 && <ul className="lg-bk43__clashes" aria-label="Clashes">{g.clashes.map((c: any, i: number) => <li key={i}>{c.message}</li>)}</ul>}
      <div className="lg-bk43__layout">
        <div className="lg-bk43__teams" aria-label="Teams to place">
          <h3 className="lg-fs-md">Teams to place</h3>
          {g.teams.filter((t: any) => t.unplaced > 0).map((t: any) => (
            <button key={t.id} type="button" className="lg-bk43__team" aria-pressed={team?.id === t.id} onClick={() => { setTeam(team?.id === t.id ? null : t); setMoving(null); }}>
              <b>{t.club}: {t.name}</b><small>{t.ageGroup || ''} {t.need}, {t.unplaced} of {t.sessions} to place, {t.durationMinutes} min{t.preferredDays?.length ? `, prefers ${t.preferredDays.map((d: number) => DAYS[d].slice(0, 3)).join(' ')}` : ''}{t.preferredStart ? ` from ${t.preferredStart}` : ''}{t.needsLights ? ', needs lights' : ''}</small>
            </button>))}
          {!g.teams.some((t: any) => t.unplaced > 0) && <p className="lg-fs-md lg-text-muted">Every team is placed.</p>}
        </div>
        <div className="lg-bk43__gridwrap">
          <table className="lg-bk43__grid" aria-label={`Fixture grid for ${DAYS[day]}`}>
            <thead><tr><th scope="col">Time</th>{g.grounds.map((gr: any) => <th key={gr.venueId} scope="col">{gr.name}<br /><small>{gr.capacity} at once, {gr.lit ? `lit to ${gr.lightsUntil}` : `unlit, to ${gr.lightsUntil}`}</small></th>)}</tr></thead>
            <tbody>{g.slots.map((s: string) => (
              <tr key={s}><td className="lg-bk43__time">{s}</td>
                {g.grounds.map((gr: any) => {
                  const starts = here.filter((a: any) => a.venueId === gr.venueId && a.start === s);
                  const dark = mins(s) >= mins(gr.lightsUntil);
                  return <td key={gr.venueId} className={dark ? 'lg-bk43__dark' : undefined}>
                    {starts.map((a: any) => <button key={a.id} type="button" className={`lg-bk43__chip${a.clashes.length ? ' lg-bk43__chip--clash' : ''}${a.status === 'issued' ? ' lg-bk43__chip--issued' : ''}`} onClick={() => chipAction(a)} title={a.clashes.join(' ') || undefined}>{a.club}: {a.team} {a.start} to {a.end}{a.status === 'issued' ? `, ${a.seriesNumber}` : ''}</button>)}
                    {editable && (team || moving) && <button type="button" className="lg-bk43__cell" aria-label={`Place at ${gr.name} ${DAYS[day]} ${s}`} onClick={() => place(gr.venueId, s)}>&nbsp;</button>}
                  </td>;
                })}</tr>))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="lg-fs-sm lg-text-muted lg-mt-2">Each row is {slotMins} minutes. Shaded cells are past the lights, or past dusk on an unlit ground.</p>
    </div>
  );
}

function SeasonApplications({ seasonId }: { seasonId: string }) {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null); const [open, setOpen] = useState<any | null>(null);
  const confirm = useConfirm();
  const load = () => bk43Api.sgApplications(seasonId).then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, [seasonId]);
  const cols: GridCol[] = [{ key: 'reference', label: 'Reference' }, { key: 'clubName', label: 'Club' }, { key: 'contactName', label: 'Contact' }, { key: 'teams', label: 'Teams', align: 'right' }, { key: 'allocated', label: 'Placed', align: 'right' },
    { key: 'statusLabel', label: 'Status' }, { key: 'submittedAt', label: 'Sent', render: (r: any) => fmtDateTime(r.submittedAt) }];
  const decline = async () => { const n = await confirm.ask({ title: `Decline ${open.clubName}?`, consequence: 'The club is told the reason.', confirmLabel: 'Decline', danger: true, reason: { label: 'Reason' } }); if (n) bk43Api.sgDecline(open.id, n).then((x) => { setOpen(x); load(); }).catch((e) => setProblem(err(e))); };
  return (
    <div>{confirm.node}
      <DataGrid gridId="sg:applications" columns={cols} rows={rows} error={problem} onRowClick={(r) => bk43Api.sgApplication(r.id).then(setOpen).catch((e) => setProblem(err(e)))}
        empty="No club has applied to this season yet. Clubs apply in the resident app while the season is open." />
      {open && <Drawer title={`${open.reference}: ${open.clubName}`} subtitle={open.statusLabel} onClose={() => setOpen(null)} width={820} guided={false}>
        <dl className="lg-itsm__facts"><div><dt>Contact</dt><dd>{open.contactName}</dd></div><div><dt>Phone</dt><dd>{open.contactPhone || 'None'}</dd></div><div><dt>Email</dt><dd>{open.contactEmail || 'None'}</dd></div></dl>
        <div className="lg-itsm__section"><h3>Teams</h3><ul className="lg-itsm__list">{open.teams.map((t: any) => <li key={t.id}><b>{t.name}</b> {t.ageGroup || ''}, {t.need}, {t.sessions} a week, {t.durationMinutes} minutes{t.preferredDays?.length ? `, prefers ${t.preferredDays.map((d: number) => DAYS[d]).join(', ')}` : ''}{t.preferredStart ? ` from ${t.preferredStart}` : ''}{t.needsLights ? ', needs lights' : ''}
          {(t.allocations || []).map((a: any) => <div key={a.id} className="lg-fs-sm">{a.venue}, {DAYS[a.day]} {a.start} to {a.end} ({a.status}{a.seriesNumber ? `, ${a.seriesNumber}` : ''})</div>)}</li>)}</ul></div>
        <div className="lg-itsm__section"><h3>Documents</h3><p className="lg-fs-sm lg-text-muted">Needed: {open.requiredDocuments.map((d: any) => d.label).join(', ') || 'none'}.</p><FileDocuments register="sg_application" recordId={open.id} canEdit title={null} /></div>
        {open.status === 'submitted' && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={decline}>Decline</button>}
      </Drawer>}
    </div>
  );
}

function WetWeather({ seasonId, lk }: { seasonId: string; lk: any }) {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const [venues, setVenues] = useState<string[]>([]); const [date, setDate] = useState(new Date().toISOString().slice(0, 10)); const [reason, setReason] = useState('Grounds waterlogged after heavy rain');
  const confirm = useConfirm(); const { setFlash, flashRegion } = useFlash();
  const load = () => bk43Api.weatherClosures().then(setRows).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const close = async () => {
    const ok = await confirm.ask({ title: `Close ${venues.length} ground${venues.length === 1 ? '' : 's'} on ${fmtDate(date)}?`, consequence: 'Every booking on them that day is cancelled with no cancellation fee, and each club is told by app, email and SMS, as its contact has chosen.', confirmLabel: 'Close and tell the clubs', danger: true });
    if (ok !== null) bk43Api.closeForWeather({ seasonId, venueIds: venues, date, reason }).then((r) => { setFlash(`${r.cancelled} bookings cancelled; ${r.clubs} clubs, ${r.notified} told.`); setVenues([]); load(); }).catch((e) => setProblem(err(e)));
  };
  const noClose = !venues.length || !reason.trim();
  const cols: GridCol[] = [{ key: 'createdAt', label: 'When', render: (r: any) => fmtDateTime(r.createdAt) }, { key: 'grounds', label: 'Grounds' }, { key: 'reason', label: 'Reason' }, { key: 'cancelled', label: 'Bookings cancelled', align: 'right' }, { key: 'clubs', label: 'Clubs', align: 'right' }, { key: 'notified', label: 'Told', align: 'right' }, { key: 'by', label: 'By' }];
  return (
    <div>{flashRegion}{confirm.node}{problem && <div className="lg-err" role="alert">{problem}</div>}
      <div className="lg-itsm__card lg-mb-3"><h3>Close grounds for wet weather</h3>
        <div className="lg-itsm__row">{(lk?.venues || []).map((v: any) => <label key={v.id} className="lg-fs-md"><input type="checkbox" checked={venues.includes(v.id)} onChange={(e) => setVenues(e.target.checked ? [...venues, v.id] : venues.filter((x) => x !== v.id))} /> {v.name}</label>)}</div>
        <div className="lg-itsm__row lg-mt-2"><label className="lg-fs-md">Day <DateInput aria-label="Day" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <input aria-label="Reason" className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="button" className="lg-btn" title={noClose ? 'Choose the grounds and give the reason.' : undefined} disabled={noClose} onClick={close}>Close and tell the clubs</button></div>
      </div>
      <DataGrid gridId="sg:weather" columns={cols} rows={rows} error={null} actions={[{ label: 'Close more grounds', onClick: () => undefined, hide: () => true }]} empty="No ground has been closed for wet weather yet." />
    </div>
  );
}

function GroundCondition({ lk }: { lk: any }) {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null); const [open, setOpen] = useState<any | null>(null);
  const form = useDialogForm();
  const load = () => bk43Api.conditions().then(setRows).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [{ key: 'ground', label: 'Ground' }, { key: 'inspectedOn', label: 'Inspected', render: (r: any) => fmtDate(r.inspectedOn) },
    { key: 'condition', label: 'Condition', render: (r: any) => <StatusChip label={r.condition} tone={r.condition === 'good' ? 'good' : r.condition === 'fair' ? 'waiting' : 'bad'} />, value: (r: any) => r.condition },
    { key: 'notes', label: 'Notes' }, { key: 'fieldCaptureId', label: 'Field Inspections capture', render: (r: any) => (r.fieldCaptureId ? 'Linked' : '') }, { key: 'by', label: 'By' }];
  const save = () => bk43Api.saveCondition(open).then(() => { setOpen(null); load(); }).catch((e) => form.fail(err(e)));
  return (
    <div>
      <DataGrid gridId="sg:condition" columns={cols} rows={rows} error={problem} onCreate={() => setOpen({ condition: 'good' })} createLabel="Record an inspection" empty="No ground inspection has been recorded yet." />
      {open && <Drawer title="Ground inspection" onClose={() => setOpen(null)} width={560} guided={false} footer={<><button type="button" className="lg-btn--ghost" onClick={() => setOpen(null)}>Close</button><button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
        {form.banner}
        <div className="lg-itsm__form">
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('g')}>Ground<RequiredMark /></label><select {...form.require('g', 'The ground', open.venueId)} className="lg-input" value={open.venueId || ''} onChange={(e) => setOpen({ ...open, venueId: e.target.value })}><option value="">Choose</option>{(lk?.venues || []).map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></div>
          <div><label className="lg-label" htmlFor={form.id('c')}>Condition</label><select id={form.id('c')} className="lg-input" value={open.condition} onChange={(e) => setOpen({ ...open, condition: e.target.value })}><option value="good">Good</option><option value="fair">Fair</option><option value="poor">Poor</option><option value="closed">Closed</option></select></div>
          <div><label className="lg-label" htmlFor={form.id('d')}>Inspected</label><DateInput id={form.id('d')} value={open.inspectedOn || ''} onChange={(e) => setOpen({ ...open, inspectedOn: e.target.value })} /></div>
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('n')}>Notes</label><textarea id={form.id('n')} className="lg-input" rows={3} value={open.notes || ''} onChange={(e) => setOpen({ ...open, notes: e.target.value })} /></div>
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('fc')}>Field Inspections capture (optional)</label><input id={form.id('fc')} className="lg-input" value={open.fieldCaptureId || ''} onChange={(e) => setOpen({ ...open, fieldCaptureId: e.target.value })} placeholder="The capture's id, from Field Captures" /></div>
        </div>
      </Drawer>}
    </div>
  );
}

// ============================================================================ INTERNAL ROOMS
export function InternalRooms({ canConfig }: { canConfig: boolean }) {
  return <ScreenTabs remember="rooms" tabs={[
    { key: 'rooms', label: 'Rooms', render: () => <RoomsList canConfig={canConfig} /> },
    { key: 'bookings', label: 'Room Bookings', render: () => <RoomBookingsList /> },
    { key: 'occupancy', label: 'Occupancy', render: () => <RoomOccupancy /> },
  ]} />;
}

function RoomsList({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null); const [open, setOpen] = useState<any | null>(null); const [panel, setPanel] = useState<any | null>(null);
  const form = useDialogForm(); const { setFlash, flashRegion } = useFlash();
  const load = () => bk43Api.rooms().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const save = () => bk43Api.saveRoom({ ...open, layouts: String(open.layoutsText ?? (open.layouts || []).join(', ')), equipment: String(open.equipmentText ?? (open.equipment || []).join(', ')) }).then((r) => { setOpen(null); setFlash(`${r.name} saved.`); load(); }).catch((e) => form.fail(err(e)));
  const cols: GridCol[] = [{ key: 'name', label: 'Room' }, { key: 'capacity', label: 'Seats', align: 'right' }, { key: 'location', label: 'Where' }, { key: 'outlook', label: 'Outlook' },
    { key: 'checkinRequired', label: 'Check-in', render: (r: any) => (r.checkinRequired ? `Released after ${r.checkinReleaseMinutes} min` : 'Not needed') }, { key: 'lastPulledAt', label: 'Last read from Outlook', render: (r: any) => (r.lastPulledAt ? fmtDateTime(r.lastPulledAt) : '') }, { key: 'lastError', label: 'Problem' }];
  const actions: GridAction[] = [
    { label: 'Read Outlook now', onClick: (r: any) => bk43Api.syncRoom(r.id).then((x) => { setFlash(`Read from Outlook: ${x.added} added, ${x.removed} removed${x.conflicts ? `, ${x.conflicts} overlapping not taken` : ''}.`); load(); }).catch((e) => setProblem(err(e))), hide: (r: any) => !r.roomMailbox },
    { label: 'Panel address', onClick: (r: any) => bk43Api.panelToken(r.id).then((x) => setPanel({ ...x, room: r.name })).catch((e) => setProblem(err(e))), hide: () => !canConfig },
  ];
  return (
    <div>{flashRegion}
      <DataGrid gridId="rooms:list" columns={cols} rows={rows} error={problem} onRowClick={canConfig ? (r) => setOpen({ ...r }) : undefined} actions={actions}
        createLabel={canConfig ? 'Add a room' : undefined} onCreate={canConfig ? () => setOpen({ checkinRequired: true, checkinReleaseMinutes: 15, layouts: [], equipment: [] }) : undefined}
        empty="No internal room is set up. Add the council's own meeting rooms; residents never see them." />
      {panel && <Drawer title={`Panel for ${panel.room}`} onClose={() => setPanel(null)} width={620} guided={false}>
        <p className="lg-fs-md">Show this page full screen on the room's tablet or panel. It reads the room's bookings every twenty seconds, and offers check-in. A new address replaces the old one at once.</p>
        <p className="lg-bk43__panel-link">{window.location.origin.replace(/:\d+$/, ':3000')}{panel.page}</p>
        <p className="lg-fs-sm lg-text-muted">The bookings themselves, for a panel that reads data rather than a page: {panel.feed}</p>
      </Drawer>}
      {open && <Drawer title={open.id ? open.name : 'Add a room'} onClose={() => setOpen(null)} width={640} guided={false} footer={<><button type="button" className="lg-btn--ghost" onClick={() => setOpen(null)}>Close</button><button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
        {form.banner}
        <div className="lg-itsm__form">
          <div><label className="lg-label" htmlFor={form.id('n')}>Room<RequiredMark /></label><input {...form.require('n', 'A name', open.name)} className="lg-input" value={open.name || ''} onChange={(e) => setOpen({ ...open, name: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('c')}>Seats</label><input id={form.id('c')} type="number" className="lg-input" value={open.capacity || ''} onChange={(e) => setOpen({ ...open, capacity: e.target.value })} /></div>
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('l')}>Where</label><input id={form.id('l')} className="lg-input" value={open.location || ''} onChange={(e) => setOpen({ ...open, location: e.target.value })} /></div>
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('m')}>Outlook room mailbox</label><input id={form.id('m')} className="lg-input" value={open.roomMailbox || ''} onChange={(e) => setOpen({ ...open, roomMailbox: e.target.value })} placeholder="council.chambers@council.nsw.gov.au" /></div>
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('ly')}>Layouts, separated by commas</label><input id={form.id('ly')} className="lg-input" value={open.layoutsText ?? (open.layouts || []).join(', ')} onChange={(e) => setOpen({ ...open, layoutsText: e.target.value })} placeholder="Boardroom, Theatre, U shape" /></div>
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('eq')}>Equipment, separated by commas</label><input id={form.id('eq')} className="lg-input" value={open.equipmentText ?? (open.equipment || []).join(', ')} onChange={(e) => setOpen({ ...open, equipmentText: e.target.value })} placeholder="Screen, Video conference, Whiteboard" /></div>
          <label className="lg-fs-md"><input type="checkbox" checked={open.checkinRequired !== false} onChange={(e) => setOpen({ ...open, checkinRequired: e.target.checked })} /> Release the room when nobody checks in</label>
          <div><label className="lg-label" htmlFor={form.id('r')}>Release after (minutes)</label><input id={form.id('r')} type="number" className="lg-input" value={open.checkinReleaseMinutes || 15} onChange={(e) => setOpen({ ...open, checkinReleaseMinutes: e.target.value })} /></div>
        </div>
      </Drawer>}
    </div>
  );
}

function RoomBookingsList() {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const confirm = useConfirm();
  const load = () => bk43Api.roomBookings().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [{ key: 'reference', label: 'Reference' }, { key: 'room', label: 'Room' }, { key: 'subject', label: 'Subject' }, { key: 'organiser', label: 'Organiser' },
    { key: 'startAt', label: 'From', render: (r: any) => fmtDateTime(r.startAt) }, { key: 'endAt', label: 'Until', render: (r: any) => fmtDateTime(r.endAt) },
    { key: 'source', label: 'Made in', render: (r: any) => (r.source === 'outlook' ? 'Outlook' : 'iConciergeCRM') },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.status.replace('_', ' ')} tone={r.status === 'checked_in' ? 'good' : r.status === 'booked' ? 'progress' : 'neutral'} />, value: (r: any) => r.status },
    { key: 'syncError', label: 'Outlook problem' }];
  return (
    <div>{confirm.node}
      <DataGrid gridId="rooms:bookings" columns={cols} rows={rows} error={problem}
        actions={[{ label: 'Cancel', hide: (r: any) => !['booked', 'checked_in'].includes(r.status), onClick: (r: any) => confirm.ask({ title: `Cancel ${r.reference}?`, consequence: 'The room is freed, here and in Outlook.', confirmLabel: 'Cancel the booking', danger: true, reason: { label: 'Why' } }).then((why) => { if (why) bk43Api.cancelRoomBooking(r.id, why).then(load).catch((e) => setProblem(err(e))); }) }]}
        empty="No internal room is booked in the next fortnight. Staff book from My Workspace, Book a Room, or in Outlook." />
    </div>
  );
}

function RoomOccupancy() {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { bk43Api.occupancy().then(setRows).catch((e) => setProblem(err(e))); }, []);
  const cols: GridCol[] = [{ key: 'room', label: 'Room' }, { key: 'booked', label: 'Booked', align: 'right' }, { key: 'checkedIn', label: 'Checked in', align: 'right' }, { key: 'released', label: 'Released (nobody came)', align: 'right' },
    { key: 'bookedHours', label: 'Hours booked', align: 'right' }, { key: 'usedHours', label: 'Hours used', align: 'right' },
    { key: 'rate', label: 'Show rate', align: 'right', render: (r: any) => (r.booked ? `${Math.round((100 * r.checkedIn) / r.booked)}%` : ''), value: (r: any) => (r.booked ? r.checkedIn / r.booked : 0) }];
  return <div><p className="lg-fs-md lg-text-muted">The last thirty days: rooms booked against rooms actually used.</p><DataGrid gridId="rooms:occupancy" columns={cols} rows={rows} error={problem} actions={[{ label: 'Open', onClick: () => undefined, hide: () => true }]} empty="No internal room has been booked in the last thirty days." /></div>;
}

export function MyRoomBookings() {
  const [mine, setMine] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const now = new Date(); now.setMinutes(now.getMinutes() < 30 ? 30 : 60, 0, 0);
  const [from, setFrom] = useState(toLocal(now)); const [to, setTo] = useState(toLocal(new Date(now.getTime() + 3600000)));
  const [avail, setAvail] = useState<any[] | null>(null); const [subject, setSubject] = useState(''); const [attendees, setAttendees] = useState('');
  const [pick, setPick] = useState<Record<string, { layout?: string; equipment: string[] }>>({});
  const { setFlash, flashRegion } = useFlash();
  const load = () => bk43Api.myRooms().then((r) => { setMine(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const find = () => bk43Api.roomsAvailable({ startAt: new Date(from).toISOString(), endAt: new Date(to).toISOString(), attendees: attendees || undefined }).then(setAvail).catch((e) => setProblem(err(e)));
  const book = (r: any) => bk43Api.bookRoom({ roomId: r.id, startAt: new Date(from).toISOString(), endAt: new Date(to).toISOString(), subject, attendees: attendees || undefined, layout: pick[r.id]?.layout, equipment: pick[r.id]?.equipment || [] })
    .then((b) => { setFlash(`${b.room} booked (${b.reference}).`); setAvail(null); load(); }).catch((e) => setProblem(err(e)));
  const cols: GridCol[] = useMemo(() => [{ key: 'reference', label: 'Reference' }, { key: 'room', label: 'Room' }, { key: 'subject', label: 'Subject' }, { key: 'startAt', label: 'From', render: (r: any) => fmtDateTime(r.startAt) }, { key: 'endAt', label: 'Until', render: (r: any) => fmtDateTime(r.endAt) },
    { key: 'status', label: 'Status', render: (r: any) => r.status.replace('_', ' ') }], []);
  return (
    <div>{flashRegion}{problem && <div className="lg-err" role="alert">{problem}</div>}
      <div className="lg-itsm__card lg-mb-3"><h3>Book a room</h3>
        <div className="lg-itsm__row">
          <label className="lg-fs-md">From <input type="datetime-local" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="lg-fs-md">Until <input type="datetime-local" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="lg-fs-md">People <input type="number" className="lg-input" value={attendees} onChange={(e) => setAttendees(e.target.value)} /></label>
          <input aria-label="What the meeting is" className="lg-input" placeholder="What the meeting is" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <button type="button" className="lg-btn--ghost" onClick={find}>Find a room</button>
        </div>
        {avail && <ul className="lg-itsm__list lg-mt-2">{avail.map((r) => <li key={r.id}><b>{r.name}</b> {r.capacity ? `seats ${r.capacity}` : ''} {r.location || ''}
          {r.free ? <span className="lg-itsm__row lg-mt-1">
            {(r.layouts || []).length > 0 && <select aria-label={`Layout of ${r.name}`} className="lg-input" value={pick[r.id]?.layout || ''} onChange={(e) => setPick({ ...pick, [r.id]: { equipment: pick[r.id]?.equipment || [], layout: e.target.value || undefined } })}><option value="">Any layout</option>{r.layouts.map((l: string) => <option key={l}>{l}</option>)}</select>}
            {(r.equipment || []).map((q: string) => <label key={q} className="lg-fs-md"><input type="checkbox" checked={(pick[r.id]?.equipment || []).includes(q)} onChange={(e) => setPick({ ...pick, [r.id]: { layout: pick[r.id]?.layout, equipment: e.target.checked ? [...(pick[r.id]?.equipment || []), q] : (pick[r.id]?.equipment || []).filter((x) => x !== q) } })} /> {q}</label>)}
            <button type="button" className="lg-btn lg-btn--sm" onClick={() => book(r)}>Book</button></span> : <span className="lg-text-muted"> (booked then)</span>}</li>)}
          {!avail.length && <li>No internal room is set up.</li>}</ul>}
      </div>
      <DataGrid gridId="me:rooms" columns={cols} rows={mine} error={null}
        actions={[{ label: 'Check in', hide: (r: any) => r.status !== 'booked', onClick: (r: any) => bk43Api.checkInMyRoom(r.id).then(() => { setFlash('Checked in.'); load(); }).catch((e) => setProblem(err(e))) },
          { label: 'Cancel', hide: (r: any) => !['booked', 'checked_in'].includes(r.status), onClick: (r: any) => bk43Api.cancelMyRoom(r.id).then(() => { setFlash('Cancelled.'); load(); }).catch((e) => setProblem(err(e))) }]}
        empty="You have no room booked. Choose the time above and find a room." />
    </div>
  );
}

// ============================================================================ LIBRARIES
export function LibraryAdmin({ canConfig }: { canConfig: boolean }) {
  return <ScreenTabs remember="library" tabs={[
    { key: 'loans', label: 'Loans and Waitlists', render: () => <LibraryLoans /> },
    { key: 'items', label: 'Items to Lend', render: () => <LibraryItems canConfig={canConfig} /> },
    { key: 'connection', label: 'Library System', render: () => <LibraryConnection canConfig={canConfig} /> },
  ]} />;
}

function LibraryLoans() {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => bk43Api.libraryLoans().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const act = (r: any, a: 'issue' | 'return' | 'cancel', msg: string) => bk43Api.loanAction(r.id, a).then((x) => { setFlash(`${msg}${x.offeredTo?.length ? ` Offered next to ${x.offeredTo.join(', ')}.` : ''}`); load(); }).catch((e) => setProblem(err(e)));
  const cols: GridCol[] = [{ key: 'reference', label: 'Reference' }, { key: 'item', label: 'Item' }, { key: 'borrower', label: 'Borrower' }, { key: 'memberMask', label: 'Member' },
    { key: 'statusLabel', label: 'Status', render: (r: any) => <span>{r.statusLabel}{r.position ? `, number ${r.position}` : ''}{r.overdue ? <> <StatusChip label="Overdue" tone="bad" /></> : null}</span>, value: (r: any) => r.statusLabel },
    { key: 'requestedAt', label: 'Asked', render: (r: any) => fmtDateTime(r.requestedAt) }, { key: 'reservedUntil', label: 'Held until', render: (r: any) => fmtDate(r.reservedUntil) }, { key: 'dueOn', label: 'Due back', render: (r: any) => fmtDate(r.dueOn) }];
  const actions: GridAction[] = [{ label: 'Hand over', hide: (r: any) => r.status !== 'reserved', onClick: (r: any) => act(r, 'issue', 'Handed over.') },
    { label: 'Returned', hide: (r: any) => r.status !== 'out', onClick: (r: any) => act(r, 'return', 'Returned.') },
    { label: 'Cancel', hide: (r: any) => !['waitlisted', 'reserved'].includes(r.status), onClick: (r: any) => act(r, 'cancel', 'Cancelled.') }];
  return <div>{flashRegion}<DataGrid gridId="library:loans" columns={cols} rows={rows} error={problem} actions={actions} empty="No item has been asked for yet. Residents ask in the app; staff can ask for them at the desk." /></div>;
}

function LibraryItems({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null); const [open, setOpen] = useState<any | null>(null);
  const form = useDialogForm();
  const load = () => bk43Api.libraryItems().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const save = () => bk43Api.saveLibraryItem(open).then(() => { setOpen(null); load(); }).catch((e) => form.fail(err(e)));
  const cols: GridCol[] = [{ key: 'name', label: 'Item' }, { key: 'kind', label: 'Kind' }, { key: 'branch', label: 'Branch' }, { key: 'quantity', label: 'How many', align: 'right' }, { key: 'inUse', label: 'Out or held', align: 'right' }, { key: 'waiting', label: 'Waiting', align: 'right' }, { key: 'loanDays', label: 'Loan days', align: 'right' }, { key: 'membersOnly', label: 'Members only', render: (r: any) => (r.membersOnly ? 'Yes' : 'No') }];
  return (
    <div>
      <DataGrid gridId="library:items" columns={cols} rows={rows} error={problem} onRowClick={canConfig ? (r) => setOpen({ ...r }) : undefined} actions={[{ label: 'Open', onClick: (r: any) => setOpen({ ...r }), hide: () => !canConfig }]}
        createLabel={canConfig ? 'Add an item' : undefined} onCreate={canConfig ? () => setOpen({ kind: 'laptop', quantity: 1, loanDays: 14, holdDays: 3, membersOnly: true }) : undefined}
        empty="Nothing is set up to lend. Add laptops, kits and other equipment the library lends." />
      {open && <Drawer title={open.id ? open.name : 'Add an item'} onClose={() => setOpen(null)} width={600} guided={false} footer={<><button type="button" className="lg-btn--ghost" onClick={() => setOpen(null)}>Close</button><button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
        {form.banner}
        <div className="lg-itsm__form">
          <div><label className="lg-label" htmlFor={form.id('n')}>Item<RequiredMark /></label><input {...form.require('n', 'A name', open.name)} className="lg-input" value={open.name || ''} onChange={(e) => setOpen({ ...open, name: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('k')}>Kind</label><select id={form.id('k')} className="lg-input" value={open.kind} onChange={(e) => setOpen({ ...open, kind: e.target.value })}><option value="laptop">Laptop</option><option value="kit">Kit</option><option value="equipment">Equipment</option><option value="other">Other</option></select></div>
          <div><label className="lg-label" htmlFor={form.id('q')}>How many</label><input id={form.id('q')} type="number" className="lg-input" value={open.quantity} onChange={(e) => setOpen({ ...open, quantity: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('l')}>Loan days</label><input id={form.id('l')} type="number" className="lg-input" value={open.loanDays} onChange={(e) => setOpen({ ...open, loanDays: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('h')}>Held for collection (days)</label><input id={form.id('h')} type="number" className="lg-input" value={open.holdDays} onChange={(e) => setOpen({ ...open, holdDays: e.target.value })} /></div>
          <label className="lg-fs-md"><input type="checkbox" checked={open.membersOnly !== false} onChange={(e) => setOpen({ ...open, membersOnly: e.target.checked })} /> Lent to library members only</label>
          <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('d')}>Description</label><textarea id={form.id('d')} className="lg-input" rows={2} value={open.description || ''} onChange={(e) => setOpen({ ...open, description: e.target.value })} /></div>
        </div>
      </Drawer>}
    </div>
  );
}

function LibraryConnection({ canConfig }: { canConfig: boolean }) {
  const form = useDialogForm();
  const [s, setS] = useState<any>(null); const [secret, setSecret] = useState(''); const [cats, setCats] = useState<any[]>([]); const [trial, setTrial] = useState(''); const [result, setResult] = useState<string | null>(null);
  const [checks, setChecks] = useState<any[]>([]);
  const { setFlash, flashRegion } = useFlash();
  useEffect(() => { bk43Api.librarySettings().then(setS).catch((e) => form.fail(err(e))); bk43Api.sgLookups().then((x) => setCats(x.feeCategories || [])).catch(() => setCats([])); bk43Api.libraryChecks().then(setChecks).catch(() => setChecks([])); }, []);
  if (!s) return <p className="lg-text-muted">Loading.</p>;
  const set = (k: string, v: any) => setS((x: any) => ({ ...x, [k]: v }));
  const save = () => bk43Api.saveLibrarySettings({ ...s, secret: secret || undefined }).then((x) => { setS(x); setSecret(''); setFlash('Saved.'); }).catch((e) => form.fail(err(e)));
  const cols: GridCol[] = [{ key: 'checkedAt', label: 'When', render: (r: any) => fmtDateTime(r.checkedAt) }, { key: 'memberMask', label: 'Member' }, { key: 'valid', label: 'Current', render: (r: any) => (r.valid ? 'Yes' : 'No') }, { key: 'engine', label: 'By' }, { key: 'message', label: 'Answer' }];
  return (
    <div>{flashRegion}{form.banner}
      <p className="lg-itsm__note">{s.mode}</p>
      <div className="lg-itsm__form">
        <label className="lg-fs-md lg-itsm__wide"><input type="checkbox" disabled={!canConfig} checked={s.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Check member numbers with the library management system</label>
        <div><label className="lg-label" htmlFor={form.id('p')}>Connection</label><select id={form.id('p')} disabled={!canConfig} className="lg-input" value={s.protocol} onChange={(e) => set('protocol', e.target.value)}><option value="sip2">SIP2</option><option value="rest">REST lookup</option></select></div>
        <div><label className="lg-label" htmlFor={form.id('v')}>System</label><input id={form.id('v')} readOnly={!canConfig} className="lg-input" value={s.vendor} onChange={(e) => set('vendor', e.target.value)} placeholder="Spydus, Sierra" /></div>
        {s.protocol === 'sip2' ? <>
          <div><label className="lg-label" htmlFor={form.id('h')}>SIP2 host</label><input id={form.id('h')} readOnly={!canConfig} className="lg-input" value={s.sipHost} onChange={(e) => set('sipHost', e.target.value)} /></div>
          <div><label className="lg-label" htmlFor={form.id('po')}>SIP2 port</label><input id={form.id('po')} type="number" readOnly={!canConfig} className="lg-input" value={s.sipPort || ''} onChange={(e) => set('sipPort', e.target.value)} /></div>
          <div><label className="lg-label" htmlFor={form.id('i')}>Institution</label><input id={form.id('i')} readOnly={!canConfig} className="lg-input" value={s.sipInstitution} onChange={(e) => set('sipInstitution', e.target.value)} /></div>
          <div><label className="lg-label" htmlFor={form.id('u')}>SIP2 user (if the system needs a sign in)</label><input id={form.id('u')} readOnly={!canConfig} className="lg-input" value={s.sipLoginUser} onChange={(e) => set('sipLoginUser', e.target.value)} /></div>
        </> : <div className="lg-itsm__wide"><label className="lg-label" htmlFor={form.id('r')}>REST address</label><input id={form.id('r')} readOnly={!canConfig} className="lg-input" value={s.restBaseUrl} onChange={(e) => set('restBaseUrl', e.target.value)} placeholder="https://library.council.nsw.gov.au/api" /></div>}
        <div><label className="lg-label" htmlFor={form.id('s')}>{s.protocol === 'sip2' ? 'SIP2 password' : 'API key'}</label><PasswordInput className="lg-input" id={form.id('s')} value={secret} onChange={(e: any) => setSecret(e.target.value)} placeholder={s.secretSet ? 'Set; type to replace' : ''} /></div>
        <div><label className="lg-label" htmlFor={form.id('m')}>Member rate (fee category)</label><select id={form.id('m')} disabled={!canConfig} className="lg-input" value={s.memberFeeCategoryId || ''} onChange={(e) => set('memberFeeCategoryId', e.target.value || null)}><option value="">None</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div><label className="lg-label" htmlFor={form.id('g')}>Guest rate (fee category)</label><select id={form.id('g')} disabled={!canConfig} className="lg-input" value={s.guestFeeCategoryId || ''} onChange={(e) => set('guestFeeCategoryId', e.target.value || null)}><option value="">None</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      </div>
      <p className="lg-fs-sm lg-text-muted lg-mt-2">Only the last four characters of a member number are kept.</p>
      <LibraryVenues canConfig={canConfig} />
      {canConfig && <div className="lg-itsm__row lg-mt-2"><button {...form.saveButton(save)} className="lg-btn">Save</button></div>}
      <div className="lg-itsm__card lg-mt-3"><h3>Check a member number</h3><div className="lg-itsm__row"><input aria-label="Member number" className="lg-input" value={trial} onChange={(e) => setTrial(e.target.value)} />
        <button type="button" className="lg-btn--ghost" onClick={() => bk43Api.libraryCheck(trial).then((r) => { setResult(r.message); bk43Api.libraryChecks().then(setChecks).catch(() => undefined); }).catch((e) => setResult(err(e)))}>Check</button>{result && <span className="lg-fs-md">{result}</span>}</div></div>
      <h3 className="lg-fs-md lg-mt-3">Recent checks</h3>
      <DataGrid gridId="library:checks" columns={cols} rows={checks} error={null} actions={[{ label: 'Open', onClick: () => undefined, hide: () => true }]} empty="No member number has been checked yet." />
    </div>
  );
}

function LibraryVenues({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { bk43Api.libraryVenues().then(setRows).catch((e) => setProblem(err(e))); }, []);
  const toggle = (id: string, on: boolean) => bk43Api.setLibraryVenues(rows.filter((r) => (r.id === id ? on : r.libraryRates)).map((r) => r.id)).then(setRows).catch((e) => setProblem(err(e)));
  return (
    <div className="lg-itsm__section"><h3>Library venues (priced at the member or guest rate)</h3>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <div className="lg-itsm__row">{rows.map((r) => <label key={r.id} className="lg-fs-md"><input type="checkbox" disabled={!canConfig} checked={!!r.libraryRates} onChange={(e) => toggle(r.id, e.target.checked)} /> {r.name}</label>)}</div>
    </div>
  );
}
