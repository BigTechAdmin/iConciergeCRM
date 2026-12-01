import { useCallback, useEffect, useRef, useState } from 'react';
import { FloatList } from './FloatList';
import { kerbside } from './api';
import { fmtDate, useFlash, tokenHex, cssVars, cssPx } from './ui';
import { KpiTiles } from './DashKit';
import { useSuggestionKeys } from './a11y';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { ScreenTabs, TabBadge, rememberedTab } from './ScreenTabs';
import { DateInput } from './DateInput';
import { PropertyBulkDrawer } from './PropertyBulk';
import './styles/screens/batch6.css';

/* =============================================================================
 * SETTING UP THE KERBSIDE SERVICE.
 *
 * Four things, in the order a council actually does them, which is why they are
 * four sections on one screen rather than four screens: an officer setting this
 * up for the first time needs to see that the bins feed the services, the
 * services and the zones together feed the assignment, and the assignment is
 * what a resident sees. Split across a menu, that relationship is invisible and
 * the first thing anybody does is assign properties to a service with no bins
 * on it.
 *
 * The number at the top is `unassigned`, and it is first on purpose: every one
 * of those is a resident who opens the app and is told nothing.
 * ===========================================================================*/

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const errText = (e: any) => String(e?.message ?? e ?? '').replace(/^\d+\s*/, '') || 'Something went wrong.';

/** How often, in the words a waste officer uses. */
function howOften(freq: number, offset: number): string {
  if (freq === 1) return 'Every week';
  if (freq === 2) return `Fortnightly, week ${offset === 0 ? 'A' : 'B'}`;
  return `Every ${freq} weeks (week ${offset + 1} of ${freq})`;
}

function Lid({ colour, name }: { colour: string; name?: string }) {
  return (
    <span className="lg-inline-flex lg-items-center lg-gap-2">
      <span aria-hidden className="lg-shrink-0 lg-kerbside-setup__lid-text lg-kerbside-setup__span-i1" style={cssVars({ '--lg-kerbside-setup-i1-background': cssPx(colour) })} />
      {name}
    </span>
  );
}

export function KerbsideSetup({ canEdit = true, canAdmin = true, initialSection }: { canEdit?: boolean; canAdmin?: boolean; initialSection?: string }) {
  const [cover, setCover] = useState<any>(null);
  /* The section showing, held here rather than inside the tab strip, so the
     tiles above can open the one they count. `remember` still restores the last
     section on arrival; this only takes over when something sends you. */
  const [section, setSection] = useState<string>(() => initialSection || rememberedTab('kerbside', ['bins', 'services', 'rounds', 'assign', 'changes']));
  const [bins, setBins] = useState<any[]>([]);
  const [services, setServices] = useState<any[]>([]);
  const [zones, setZones] = useState<any[]>([]);
  const [changes, setChanges] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 5-second timer, one of the nine lengths of time the
     product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash();
  const flash = (m: string) => setFlash(m);

  const load = useCallback(async () => {
    try {
      const [c, b, s, z, ch] = await Promise.all([
        kerbside.coverage(), kerbside.binTypes(), kerbside.serviceTypes(), kerbside.zones(), kerbside.changes(),
      ]);
      setCover(c); setBins(b); setServices(s); setZones(z); setChanges(ch); setErr(null);
    } catch (e: any) { setErr(errText(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<any>, msg: string) => {
    setErr(null);
    try { await fn(); await load(); flash(msg); } catch (e: any) { setErr(errText(e)); }
  };

  if (!cover) return <div className="lg-p-4 lg-text-muted">{err ? <span role="alert" className="lg-kerbside-setup__text">{err}</span> : 'Loading…'}</div>;

  return (
    <div className="lg-p-4">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      <p className="lg-fs-md lg-text-muted lg-kerbside-setup__para">
        The rounds: which bins a property has, how often each is emptied, which day it goes out, and what
        happens at Christmas. This is what a resident sees when they open the app and ask which bin goes out.
        It is separate from bulky waste bookings, which are a one-off pickup rather than a round.
      </p>

      {/* EVERY ONE OF THESE OPENS THE SECTION IT COUNTS. They were five figures
          an officer had to read and then find the right tab for by themselves,
          on the one screen in this module whose whole job is setting things up. */}
      <KpiTiles items={[
        {
          label: 'No service recorded', value: (cover.unassigned ?? 0).toLocaleString('en-AU'),
          severity: cover.unassigned > 0 ? 'crit' : 'good',
          context: cover.unassigned > 0 ? 'Each one is told nothing in the app' : 'Every active property is on a round',
          onClick: () => setSection('assign'),
        },
        { label: 'Properties on a round', value: (cover.assigned ?? 0).toLocaleString('en-AU'), onClick: () => setSection('assign') },
        { label: 'Collection zones', value: cover.zones ?? 0, onClick: () => setSection('rounds') },
        { label: 'Service types', value: cover.serviceTypes ?? 0, onClick: () => setSection('services') },
        { label: 'Bin types', value: cover.binTypes ?? 0, onClick: () => setSection('bins') },
      ]} />

      {(cover.servicesWithNoBins || []).length > 0 && (
        <div role="alert" className="lg-p-3 lg-mb-4 lg-kerbside-setup__card">
          <div className="lg-fw-700 lg-fs-base lg-mb-1 lg-kerbside-setup__block">
            {cover.servicesWithNoBins.length} service type{cover.servicesWithNoBins.length > 1 ? 's have' : ' has'} no bins on {cover.servicesWithNoBins.length > 1 ? 'them' : 'it'}
          </div>
          <div className="lg-fs-md lg-kerbside-setup__text-2">
            {cover.servicesWithNoBins.map((s: any) => s.name).join(', ')}. A service with no bins looks set up on
            the list below and produces a completely empty calendar for every property on it.
          </div>
        </div>
      )}

      {/* The structure (bins, services, rounds, who is on what) is
          `admin.config`, the same bar the booking-type catalogue is held to:
          moving a round's day moves the bin day for every property in it at
          once. A published change IS casework and only needs `waste.edit`. A
          reader sees all five, read-only, because being unable to answer "which
          round is Poplar Avenue on" is not a security improvement. */}
      {/* ====================================================================
          FIVE JOBS, FIVE TABS, IN THE ORDER A COUNCIL DOES THEM.

          Measured across all 245 staff screens this was the second longest in
          the product at 3.4 screens. It is five independent configuration
          jobs stacked: the bins, the services, the rounds, who is on what, and
          what happens at Christmas. They are numbered because that IS the
          order a council sets them up in, and the strip keeps the order while
          costing nothing to move between — which the stack did not, because
          "who is on what" opened two and a half screens below the fold and was
          the one an officer comes back to most.

          The counts on the tabs are the thing the stack made somebody scroll
          to find out. The coverage tiles and the "service with no bins"
          warning stay ABOVE the strip: both are about the whole screen, and a
          warning that is only visible on one tab is a warning nobody sees.
          ================================================================= */}
      <ScreenTabs remember="kerbside" value={section} onChange={setSection} tabs={[
        {
          key: 'bins', label: 'Bins', badge: <TabBadge n={bins.length} title={`${bins.length} bin type(s)`} />,
          render: () => <Bins bins={bins} run={run} canEdit={canAdmin} />,
        },
        {
          key: 'services', label: 'Services', badge: <TabBadge n={services.length} title={`${services.length} service type(s)`} />,
          render: () => <Services services={services} bins={bins} run={run} canEdit={canAdmin} />,
        },
        {
          key: 'rounds', label: 'Collection Zones', badge: <TabBadge n={zones.length} title={`${zones.length} collection zone(s)`} />,
          render: () => <Zones zones={zones} run={run} canEdit={canAdmin} />,
        },
        {
          key: 'assign', label: 'Who is on what',
          render: () => <Assign zones={zones} services={services} run={run} canEdit={canAdmin} />,
        },
        {
          key: 'changes', label: 'Changes to a collection', badge: <TabBadge n={changes.length} title={`${changes.length} published change(s)`} />,
          render: () => <Changes changes={changes} zones={zones} bins={bins} run={run} canEdit={canEdit} />,
        },
      ]} />
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * THE BINS
 * ------------------------------------------------------------------------- */
function Bins({ bins, run, canEdit }: { bins: any[]; run: (f: () => Promise<any>, m: string) => void; canEdit: boolean }) {
  const [edit, setEdit] = useState<any | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  return (
    <Section heading={false} title="1. The bins" lead="What the council collects, and what each lid looks like. The colour name is not decoration: a resident who cannot see the colour, or who printed the calendar, has only that.">
      {confirmNode}
      <table className="lg-table">
        <thead><tr>
          <th className="lg-th--last">Bin</th>
          <th className="lg-th--last">Short name</th>
          <th className="lg-th--last">Lid</th>
          <th className="lg-th--last">On services</th>
          <th className="lg-th--last"></th>
        </tr></thead>
        <tbody>
          {bins.map((b) => (
            <tr key={b.id} className={`${(b.isActive) ? 'lg-kerbside-setup__tr-i2--v1a' : 'lg-kerbside-setup__tr-i2--v1b'}`}>
              <td className="lg-td lg-fw-600" >{b.name}{!b.isActive && <span className="lg-text-muted lg-fw-400"> · not in use</span>}</td>
              <td className="lg-td">{b.shortName}</td>
              <td className="lg-td"><Lid colour={b.lidColour} name={b.lidColourName} /></td>
              <td className="lg-td">{b.usedBy}</td>
              <td className="lg-td lg-text-right" >
                {canEdit && <button className="lg-btn--sm" onClick={() => setEdit({ ...b })}>Edit</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && <button className="lg-btn--ghost lg-mt-3" onClick={() => setEdit({ lidColour: 'var(--lg-green-600)', lidColourName: '', isActive: true, sortOrder: 100 })}>Add a bin</button>}

      {edit && (
        <Panel onClose={() => setEdit(null)}>
          <Field label="Name, in full">
            <input className="lg-input" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                   placeholder="Green lid food and garden organics" />
          </Field>
          <Field label="Short name" hint="What fits on a phone: “FOGO”, not the whole sentence.">
            <input className="lg-input" value={edit.shortName ?? ''} onChange={(e) => setEdit({ ...edit, shortName: e.target.value })} placeholder="FOGO" />
          </Field>
          <div className="lg-flex lg-gap-3">
            <Field label="Lid colour">
              <input type="color" className="lg-input lg-p-1 lg-kerbside-setup__bins-input" value={edit.lidColour ?? tokenHex('--lg-green-600')}
                     onChange={(e) => setEdit({ ...edit, lidColour: e.target.value })} />
            </Field>
            <div className="lg-flex-1">
              <Field label="Lid colour in words" hint="Read by a screen reader, and by anyone holding a black and white print of the calendar.">
                <input className="lg-input" value={edit.lidColourName ?? ''} onChange={(e) => setEdit({ ...edit, lidColourName: e.target.value })} placeholder="Green" />
              </Field>
            </div>
          </div>
          <Field label="What goes in it">
            <input className="lg-input" value={edit.goesIn ?? ''} onChange={(e) => setEdit({ ...edit, goesIn: e.target.value })} />
          </Field>
          <Field label="What must not">
            <input className="lg-input" value={edit.keepOut ?? ''} onChange={(e) => setEdit({ ...edit, keepOut: e.target.value })} />
          </Field>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-kerbside-setup__bins-label">
            <input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> In use
          </label>
          <div className="lg-flex lg-gap-2">
            <button className="lg-btn" onClick={() => run(async () => { await kerbside.saveBinType(edit); setEdit(null); }, 'Bin saved.')}>Save</button>
            <button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
            {edit.id && (
              <button className="lg-btn--ghost lg-ml-auto lg-kerbside-setup__text"
                      onClick={async () => {
                        if (await ask({
                          title: `Delete “${edit.name}”?`,
                          consequence: 'The bin is removed from the setup, so it comes off every service that collects it and off the bin calendar residents see. Nothing about it is kept, so it would have to be set up again from scratch. Untick "In use" instead if you only want to stop using it for now.',
                          confirmLabel: 'Delete the bin',
                          danger: true,
                        }) === null) return;
                        run(async () => { await kerbside.removeBinType(edit.id); setEdit(null); }, 'Bin deleted.');
                      }}>
                Delete
              </button>
            )}
          </div>
        </Panel>
      )}
    </Section>
  );
}

/* ---------------------------------------------------------------------------
 * THE SERVICES
 * ------------------------------------------------------------------------- */
function Services({ services, bins, run, canEdit }: { services: any[]; bins: any[]; run: (f: () => Promise<any>, m: string) => void; canEdit: boolean }) {
  const [edit, setEdit] = useState<any | null>(null);
  const [addBin, setAddBin] = useState<any | null>(null);
  const binForm = useDialogForm();
  return (
    <Section heading={false} title="2. The services" lead="Which bins a property has, and how often each is emptied. Most NSW councils run FOGO every week and alternate general waste with recycling, so the truck visits the same street the same number of times.">
      {services.map((s) => (
        <div key={s.id} className={`lg-p-3 lg-mb-3 lg-kerbside-setup__services-box ${(s.isActive) ? 'lg-kerbside-setup__div-i3--v1a' : 'lg-kerbside-setup__div-i3--v1b'}`}>
          <div className="lg-flex lg-justify-between lg-items-start lg-gap-3">
            <div>
              <div className="lg-fw-700">{s.name}{!s.isActive && <span className="lg-text-muted lg-fw-400"> · not in use</span>}</div>
              {s.description && <div className="lg-fs-md lg-text-muted lg-mt-1 lg-kerbside-setup__services-col">{s.description}</div>}
              <div className="lg-fs-sm lg-text-muted lg-mt-1">{Number(s.propertyCount).toLocaleString('en-AU')} propert{s.propertyCount === 1 ? 'y' : 'ies'}</div>
            </div>
            {canEdit && (
              <div className="lg-flex lg-gap-2">
                <button className="lg-btn--sm" onClick={() => setEdit({ ...s })}>Edit</button>
                <button className="lg-btn--sm" onClick={() => setAddBin({ serviceTypeId: s.id, frequencyWeeks: 1, weekOffset: 0 })}>Add a bin</button>
              </div>
            )}
          </div>
          {s.bins.length === 0 ? (
            <div className="lg-fs-md lg-mt-2 lg-kerbside-setup__block">
              No bins on this service, so every property on it has a completely empty calendar.
            </div>
          ) : (
            <table className="lg-table lg-mt-2" >
              <tbody>
                {s.bins.map((b: any) => (
                  <tr key={b.id}>
                    <td className="lg-td lg-kerbside-setup__services-cell"><Lid colour={b.lidColour} name={b.name} /></td>
                    <td className="lg-td">{howOften(b.frequencyWeeks, b.weekOffset)}</td>
                    <td className="lg-td">{b.weekday == null ? <span className="lg-text-muted">The zone’s day</span> : DAYS[b.weekday]}</td>
                    <td className="lg-td lg-text-right lg-kerbside-setup__services-cell-2">
                      {canEdit && <>
                        <button className="lg-btn--sm" onClick={() => setAddBin({ serviceTypeId: s.id, ...b })}>Change</button>
                        <button className="lg-btn--sm lg-ml-2" onClick={() => run(() => kerbside.removeServiceBin(s.id, b.id), 'Bin taken off the service.')}>Remove</button>
                      </>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
      {canEdit && <button className="lg-btn--ghost" onClick={() => setEdit({ isPublic: true, isActive: true, sortOrder: 100 })}>Add a service</button>}

      {edit && (
        <Panel onClose={() => setEdit(null)}>
          <Field label="Name"><input className="lg-input" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="3-bin residential (FOGO)" /></Field>
          <Field label="Description"><input className="lg-input" value={edit.description ?? ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-kerbside-setup__services-label">
            <input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> In use
          </label>
          <div className="lg-flex lg-gap-2">
            <button className="lg-btn" onClick={() => run(async () => { await kerbside.saveServiceType(edit); setEdit(null); }, 'Service saved.')}>Save</button>
            <button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </Panel>
      )}

      {addBin && (
        <Panel onClose={() => setAddBin(null)}>
          {binForm.banner}
          <Field label="Which bin" htmlFor={binForm.id('binTypeId')} required>
            <select {...binForm.require('binTypeId', 'Which bin', addBin.binTypeId)} className="lg-input" value={addBin.binTypeId ?? ''} onChange={(e) => setAddBin({ ...addBin, binTypeId: e.target.value })}>
              <option value="">Choose…</option>
              {bins.filter((b) => b.isActive).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1">
              <Field label="How often">
                <select className="lg-input" value={addBin.frequencyWeeks ?? 1}
                        onChange={(e) => setAddBin({ ...addBin, frequencyWeeks: Number(e.target.value), weekOffset: 0 })}>
                  <option value={1}>Every week</option>
                  <option value={2}>Fortnightly</option>
                  <option value={4}>Every four weeks</option>
                </select>
              </Field>
            </div>
            {Number(addBin.frequencyWeeks) > 1 && (
              <div className="lg-flex-1">
                <Field label="Which week" hint="Counted from the zone’s cycle start date.">
                  <select className="lg-input" value={addBin.weekOffset ?? 0} onChange={(e) => setAddBin({ ...addBin, weekOffset: Number(e.target.value) })}>
                    {Array.from({ length: Number(addBin.frequencyWeeks) }).map((_, i) => (
                      <option key={i} value={i}>
                        {Number(addBin.frequencyWeeks) === 2 ? `Week ${i === 0 ? 'A' : 'B'}` : `Week ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            )}
          </div>
          <Field label="Day" hint="Leave as the zone’s day unless this one bin goes out on a different day, which happens where recycling is a different contractor.">
            <select className="lg-input" value={addBin.weekday ?? ''} onChange={(e) => setAddBin({ ...addBin, weekday: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">The zone’s day</option>
              {DAYS.map((d, i) => <option key={i} value={i}>{d}</option>)}
            </select>
          </Field>
          <div className="lg-flex lg-gap-2">
            <button {...binForm.saveButton(() => run(async () => { await kerbside.saveServiceBin(addBin.serviceTypeId, addBin); setAddBin(null); }, 'Service updated.'))} className="lg-btn">Save</button>
            <button className="lg-btn--ghost" onClick={() => setAddBin(null)}>Cancel</button>
            {binForm.whyDisabled}
          </div>
        </Panel>
      )}
    </Section>
  );
}

/* ---------------------------------------------------------------------------
 * THE ZONES
 * ------------------------------------------------------------------------- */
function Zones({ zones, run, canEdit }: { zones: any[]; run: (f: () => Promise<any>, m: string) => void; canEdit: boolean }) {
  const [edit, setEdit] = useState<any | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  return (
    <Section heading={false} title="3. Collection zones" lead="Each collection zone (a round): which day it runs, and where its fortnightly cycle starts. Properties are put in a zone on the property's Waste and Parking section, or many at once with Bulk update.">
      {confirmNode}
      <table className="lg-table">
        <thead><tr>
          <th className="lg-th--last">Collection zone</th>
          <th className="lg-th--last">Day</th>
          <th className="lg-th--last">Cycle starts</th>
          <th className="lg-th--last">Properties</th>
          <th className="lg-th--last"></th>
        </tr></thead>
        <tbody>
          {zones.map((z) => (
            <tr key={z.id} className={`${(z.isActive) ? 'lg-kerbside-setup__tr-i4--v1a' : 'lg-kerbside-setup__tr-i4--v1b'}`}>
              <td className="lg-td lg-fw-600" >{z.name}</td>
              <td className="lg-td">{DAYS[z.weekday]}</td>
              <td className="lg-td">{fmtDate(z.cycleAnchorDate)}</td>
              <td className="lg-td">{Number(z.propertyCount).toLocaleString('en-AU')}</td>
              <td className="lg-td lg-text-right" >{canEdit && <button className="lg-btn--sm" onClick={() => setEdit({ ...z })}>Edit</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && <button className="lg-btn--ghost lg-mt-3" onClick={() => setEdit({ weekday: 2, isActive: true })}>Add a collection zone</button>}

      {edit && (
        <Panel onClose={() => setEdit(null)}>
          <Field label="Name"><input className="lg-input" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Tuesday north" /></Field>
          <Field label="Day">
            <select className="lg-input" value={edit.weekday ?? 2} onChange={(e) => setEdit({ ...edit, weekday: Number(e.target.value) })}>
              {DAYS.map((d, i) => <option key={i} value={i}>{d}</option>)}
            </select>
          </Field>
          <Field label="The week the cycle starts from"
                 hint="This decides who is on week A and who is on week B. Moving it by seven days swaps them for every property in this round at once, which is exactly what you want when a contractor re-phases, and exactly the mistake that puts everyone’s recycling out on the wrong week.">
            <DateInput type="date" className="lg-input" value={String(edit.cycleAnchorDate ?? '').slice(0, 10)}
                   onChange={(e) => setEdit({ ...edit, cycleAnchorDate: e.target.value })} />
          </Field>
          <Field label="Notes"><input className="lg-input" value={edit.notes ?? ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-kerbside-setup__bins-label">
            <input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> In use
          </label>
          <div className="lg-flex lg-gap-2">
            <button className="lg-btn" onClick={() => run(async () => { await kerbside.saveZone(edit); setEdit(null); }, 'Round saved.')}>Save</button>
            <button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
            {edit.id && (
              <button className="lg-btn--ghost lg-ml-auto lg-kerbside-setup__text"
                      onClick={async () => {
                        if (await ask({
                          title: `Delete “${edit.name}”?`,
                          consequence: `The round is removed, along with its collection day and its fortnightly cycle. The ${Number(edit.propertyCount ?? 0).toLocaleString('en-AU')} propert${Number(edit.propertyCount ?? 0) === 1 ? 'y' : 'ies'} in it lose their collection day until they are put in another round, so their residents see no bin calendar. Untick "In use" instead if the round is only paused.`,
                          confirmLabel: 'Delete the round',
                          danger: true,
                        }) === null) return;
                        run(async () => { await kerbside.removeZone(edit.id); setEdit(null); }, 'Round deleted.');
                      }}>
                Delete
              </button>
            )}
          </div>
        </Panel>
      )}
    </Section>
  );
}

/* ---------------------------------------------------------------------------
 * ASSIGNMENT
 * ------------------------------------------------------------------------- */
function Assign({ canEdit }: { zones: any[]; services: any[]; run: (f: () => Promise<any>, m: string) => void; canEdit: boolean }) {
  /* Build 36: properties are put in a zone with the bulk update of property
     data, which also takes a range of house numbers, one side of a street, or an
     area drawn on the map. This section used to carry its own street and suburb
     assignment; one way to do it is kept, not two. */
  const [open, setOpen] = useState(false);
  return (
    <Section heading={false} title="4. Who is on what"
             lead="A collection zone is described as streets, so properties are put in one by street, suburb, a range of house numbers, or an area on the map.">
      {!canEdit ? (
        <div className="lg-text-muted lg-fs-md">Putting properties in a collection zone needs System configuration, because it moves the bin day for a whole street at once and there is no undo.</div>
      ) : (
        <>
          <p className="lg-fs-md">Use Bulk update to choose the properties, count them, and set their collection zone and service. One property can also be changed on its own Waste and Parking section.</p>
          <button className="lg-btn" onClick={() => setOpen(true)}>Bulk update collection zones</button>
          {open && <PropertyBulkDrawer preset="zone" onClose={() => setOpen(false)} />}
        </>
      )}
    </Section>
  );
}

/**
 * FINDING THE STREET BY ITS NAME.
 *
 * The API stores ids and an officer has a contractor's run sheet, so this is
 * what stands between the two. It shows the property count and how many of them
 * already have a service on every suggestion, because "Poplar Avenue, 48
 * properties, all 48 already on a round" and "48 properties, none on a round"
 * are different decisions and the officer should make the right one before
 * pressing anything, not after reading the count on the confirmation.
 *
 * Keyboard handling comes from the shared hook rather than being written again
 * here: a list of `<div onMouseDown>` in a scrolling box is exactly the thing
 * a11y.ts exists to stop (WCAG 2.1.1).
 */
export function PlaceSearch({ kind, value, onPick, search: finder }: { kind: string; value: any | null; onPick: (p: any | null) => void; search?: (kind: any, q: string) => Promise<any[]> }) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const noun = kind === 'suburb' ? 'suburb' : kind === 'property' ? 'property' : 'street';

  const choose = (o: any) => { onPick(o); setOpen(false); };
  const keys = useSuggestionKeys(opts, open, choose, () => setOpen(false));

  const search = (text: string) => {
    setQ(text); clearTimeout(timer.current);
    if (text.trim().length < 2) { setOpts([]); setOpen(false); return; }
    // Debounced. A failed search leaves the previous suggestions alone and the
    // next keystroke asks again, so nothing is claimed about what does or does
    // not exist in the register.
    setBusy(true);
    timer.current = setTimeout(async () => {
      try { setOpts(await (finder || kerbside.places)(kind as any, text)); setOpen(true); } catch {} finally { setBusy(false); }
    }, 220);
  };

  if (value) {
    return (
      <Field label={noun === 'property' ? 'Property' : noun === 'suburb' ? 'Suburb' : 'Street'}>
        <div className="lg-flex lg-items-center lg-justify-between lg-gap-2 lg-kerbside-setup__place-search-card">
          <span className="lg-fs-base">
            <b>{value.label}</b>{value.sub && <span className="lg-text-muted"> · {value.sub}</span>}
            <span className="lg-text-muted"> · {Number(value.properties).toLocaleString('en-AU')} propert{value.properties === 1 ? 'y' : 'ies'}</span>
          </span>
          <button className="lg-btn--sm" onClick={() => { onPick(null); setQ(''); setOpts([]); }}>Change</button>
        </div>
      </Field>
    );
  }

  return (
    <Field label={noun === 'property' ? 'Property' : noun === 'suburb' ? 'Suburb' : 'Street'}
           hint={kind === 'property' ? 'By address or property number.' : 'Start typing the name.'}>
      <div className="lg-kerbside-setup__place-search-layer">
        <input className="lg-input" value={q} {...keys.inputProps} onChange={(e) => search(e.target.value)}
               onFocus={() => opts.length > 0 && setOpen(true)}
               onBlur={() => setTimeout(() => setOpen(false), 160)}
               placeholder={kind === 'suburb' ? 'Elizabeth Hills' : kind === 'property' ? '9 Poplar Avenue' : 'Poplar'} />
        {open && (
          <FloatList className="lg-kerbside-setup__floatlist-i6" maxHeight={260}>
            {opts.length === 0 ? (
              <div className="lg-fs-md lg-text-muted lg-kerbside-setup__place-search-block">
                {busy ? 'Looking…' : `No ${noun} matches that. Check the spelling against the register.`}
              </div>
            ) : (
              <div {...keys.listProps} aria-label={`Matching ${noun}s`}>
                {opts.map((o, i) => (
                  <div key={o.id} {...keys.optionProps(i)}
                       className={`lg-menu-item lg-block lg-kerbside-setup__place-search-block ${((i === keys.active)) ? 'lg-kerbside-setup__div-i12--v1a' : ''}`}
                       onMouseDown={() => choose(o)}>
                    <div className="lg-fs-md"><b>{o.label}</b>{o.sub && <span className="lg-text-muted lg-fw-400"> · {o.sub}</span>}</div>
                    <div className={`lg-fs-sm lg-mt-0 ${(o.assigned > 0) ? 'lg-kerbside-setup__div-i9--v1a' : 'lg-kerbside-setup__div-i9--v1b'}`}>
                      {Number(o.properties).toLocaleString('en-AU')} propert{o.properties === 1 ? 'y' : 'ies'}
                      {o.assigned > 0
                        ? `, ${Number(o.assigned).toLocaleString('en-AU')} already on a round`
                        : ', none on a round yet'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </FloatList>
        )}
      </div>
    </Field>
  );
}

/* ---------------------------------------------------------------------------
 * PUBLISHED CHANGES
 * ------------------------------------------------------------------------- */
function Changes({ changes, zones, bins, run, canEdit }: { changes: any[]; zones: any[]; bins: any[]; run: (f: () => Promise<any>, m: string) => void; canEdit: boolean }) {
  const [edit, setEdit] = useState<any | null>(null);
  const [holiday, setHoliday] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);

  return (
    <Section heading={false} title="5. Christmas, Anzac Day and the flooded rounds"
             lead="When the arithmetic disagrees with what the council published on the fridge magnet, the fridge magnet is right. Anything here overrides the calculated day, and the reason is what a resident reads.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {changes.length === 0 ? (
        <div className="lg-text-muted lg-fs-md">Nothing published. Collections run on their ordinary days.</div>
      ) : (
        <table className="lg-table">
          <thead><tr>
            <th className="lg-th--last">Was due</th>
            <th className="lg-th--last">Now</th>
            <th className="lg-th--last">Collection zone</th>
            <th className="lg-th--last">Bins</th>
            <th className="lg-th--last">Reason</th>
            <th className="lg-th--last"></th>
          </tr></thead>
          <tbody>
            {changes.map((c) => (
              <tr key={c.id}>
                <td className="lg-td">{fmtDate(c.fromDate)}</td>
                <td className={`lg-td lg-fw-600 ${(c.toDate) ? 'lg-kerbside-setup__td-i10--v1a' : 'lg-kerbside-setup__td-i10--v1b'}`}>
                  {c.toDate ? fmtDate(c.toDate) : 'Not collected'}
                </td>
                <td className="lg-td">{c.zoneName || <span className="lg-text-muted">Every round</span>}</td>
                <td className="lg-td">{c.binShortName ? <Lid colour={c.lidColour} name={c.binShortName} /> : <span className="lg-text-muted">Every bin</span>}</td>
                <td className="lg-td">{c.reason}{c.source === 'holiday' && <span className="lg-text-muted lg-fs-sm"> · from the holiday list</span>}</td>
                <td className="lg-td lg-text-right lg-kerbside-setup__changes-cell">
                  {canEdit && <>
                    <button className="lg-btn--sm" onClick={() => setEdit({ ...c })}>Edit</button>
                    <button className="lg-btn--sm lg-ml-2" onClick={() => run(() => kerbside.removeChange(c.id), 'Change removed.')}>Remove</button>
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {canEdit && (
        <div className="lg-flex lg-gap-2 lg-mt-3">
          <button className="lg-btn--ghost" onClick={() => setEdit({})}>Publish a change</button>
          <button className="lg-btn--ghost" onClick={async () => {
            setErr(null);
            try { setHoliday(await kerbside.applyHolidays({ dryRun: true })); } catch (e: any) { setErr(errText(e)); }
          }}>Work out the public holidays</button>
        </div>
      )}

      {holiday && (
        <Panel onClose={() => setHoliday(null)}>
          <div className="lg-fw-700 lg-mb-2">{holiday.proposed.length} change{holiday.proposed.length === 1 ? '' : 's'} from the public holiday list</div>
          <p className="lg-fs-md lg-text-muted lg-mt-0 lg-kerbside-setup__changes-para">
            Written down rather than calculated silently, so you can correct them, publish them and print them.
            Anything you have already changed by hand is left alone.
          </p>
          <div className="lg-p-2 lg-fs-md lg-kerbside-setup__changes-scroll">
            {holiday.proposed.map((p: any, i: number) => (
              <div key={i} className="lg-kerbside-setup__changes-block">{p.zoneName}: {fmtDate(p.fromDate)} → {fmtDate(p.toDate)} <span className="lg-text-muted">({p.reason})</span></div>
            ))}
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-3">
            <button className="lg-btn" onClick={() => run(async () => { await kerbside.applyHolidays({}); setHoliday(null); }, 'Public holiday changes published.')}>Publish these</button>
            <button className="lg-btn--ghost" onClick={() => setHoliday(null)}>Cancel</button>
          </div>
        </Panel>
      )}

      {edit && (
        <Panel onClose={() => setEdit(null)}>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><Field label="The day it was due">
              <DateInput type="date" className="lg-input" value={String(edit.fromDate ?? '').slice(0, 10)} onChange={(e) => setEdit({ ...edit, fromDate: e.target.value })} />
            </Field></div>
            <div className="lg-flex-1"><Field label="The day it moves to" hint="Leave empty if there is no collection at all. That is a different message and a resident needs to be told which.">
              <DateInput type="date" className="lg-input" value={String(edit.toDate ?? '').slice(0, 10)} onChange={(e) => setEdit({ ...edit, toDate: e.target.value || null })} />
            </Field></div>
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><Field label="Round">
              <select className="lg-input" value={edit.zoneId ?? ''} onChange={(e) => setEdit({ ...edit, zoneId: e.target.value || null })}>
                <option value="">Every round</option>
                {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
              </select>
            </Field></div>
            <div className="lg-flex-1"><Field label="Bins">
              <select className="lg-input" value={edit.binTypeId ?? ''} onChange={(e) => setEdit({ ...edit, binTypeId: e.target.value || null })}>
                <option value="">Every bin</option>
                {bins.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field></div>
          </div>
          <Field label="Reason" hint="This is the sentence a resident reads. “Anzac Day”, “Flooding on the northern rounds”.">
            <input className="lg-input" value={edit.reason ?? ''} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} />
          </Field>
          <div className="lg-flex lg-gap-2">
            <button className="lg-btn" onClick={() => run(async () => { await kerbside.saveChange(edit); setEdit(null); }, 'Change published.')}>Publish</button>
            <button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </Panel>
      )}
    </Section>
  );
}

/* ---------------------------------------------------------------------------
 * SHARED BITS
 * ------------------------------------------------------------------------- */
/* `title` is dropped when the five sections are drawn as tabs: the strip above
   already names the one you are on, and a panel that repeats its own tab's name
   is the duplicate heading this pass removed from the documents block. The lead
   stays either way, because it is the sentence that says what the section is
   for and no tab label can carry it. */
function Section({ title, lead, children, heading = true }: { title: string; lead: string; children: any; heading?: boolean }) {
  return (
    <div className="lg-mb-7">
      {heading && <div className="lg-fs-lg lg-fw-700 lg-text-ink">{title}</div>}
      <p className={`lg-fs-md lg-text-muted lg-kerbside-setup__section-para ${(heading) ? 'lg-kerbside-setup__p-i11--v1a' : 'lg-kerbside-setup__p-i11--v1b'}`}>{lead}</p>
      {children}
    </div>
  );
}
/* `htmlFor` and `required` are how a field here takes part in the required-field
   rule in Dialog.tsx: the marker beside the words, the label pointing at the id
   require() minted. */
function Field({ label, hint, children, htmlFor, required }: { label: string; hint?: string; children: any; htmlFor?: string; required?: boolean }) {
  return (
    <div className="lg-mb-3">
      <label className="lg-label" htmlFor={htmlFor}>{label}{required ? <RequiredMark /> : null}</label>
      {children}
      {hint && <div className="lg-hint">{hint}</div>}
    </div>
  );
}
function Panel({ children, onClose }: { children: any; onClose: () => void }) {
  return (
    <div className="lg-p-4 lg-mt-3 lg-kerbside-setup__panel-card">
      <div className="lg-flex lg-justify-end">
        <button className="lg-btn--sm lg-kerbside-setup__panel-btn" onClick={onClose} aria-label="Close">✕</button>
      </div>
      {children}
    </div>
  );
}
