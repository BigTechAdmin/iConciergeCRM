import { useEffect, useMemo, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { fmtDateTime, useFlash, StatusChip } from './ui';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
import { RequiredMark, useConfirm, useDialogForm } from './Dialog';
import './styles/screens/batch1.css';

/* =============================================================================
 * Service Requests → Other Authorities.
 *
 * =============================================================================
 * THE GAP THIS SCREEN CLOSES
 * =============================================================================
 * A resident whose water main is leaking opens the app, looks for "water main
 * leak", and finds nothing — because the council does not take water mains, so
 * the type is not public. The honest reading of an empty search is "this council
 * does not deal with water mains and this app is no use to me", and they are
 * half right: the council does not deal with it. But there IS an answer, the
 * council knows it, and until now the app was the one place that knowledge was
 * not. Today it lives in officers' heads and on a laminated sheet behind the
 * counter, and the resident is told to "phone the council" — the one response
 * that cannot help them, because the council is going to tell them to phone
 * Sydney Water.
 *
 * So this screen is where a council writes down what its own counter staff
 * already know. Two halves, and the division is the whole design:
 *
 *   THE REGISTER is a list of organisations that exist, with the numbers that
 *   reach them. Seeded with the fifteen a NSW council actually deals with,
 *   because a council opening an empty screen has to type them out of a
 *   laminated sheet and will not.
 *
 *   THE MAPPINGS are this council saying "a water main leak HERE is Sydney
 *   Water". That is a statement only somebody who knows the area can make, so
 *   nothing is mapped on install and NOTHING REACHES A RESIDENT until somebody
 *   maps it. The register is a list of possibilities; the mapping is a decision.
 *
 * =============================================================================
 * WHAT IT IS CAREFUL NOT TO BE
 * =============================================================================
 * This is not a routing engine and there is no integration with any of these
 * organisations. Nothing is ever transmitted. A referral recorded against a
 * request is a note about something a PERSON DID — the resident was given the
 * details, an officer rang them, emailed them, or lodged it on their portal —
 * and there is deliberately no option meaning "forwarded". A button that implied
 * a report had been handed over while nothing left the building would leave the
 * council believing a job was dealt with, the authority never hearing about it,
 * and the burst main still running in the morning.
 * ===========================================================================*/

/** The condition column exists instead of a rules engine. See the note on it. */
const METHOD_LABEL: Record<string, string> = {
  told_resident: 'The resident was given their details',
  phoned: 'An officer rang them',
  emailed: 'An officer emailed them',
  their_portal: 'An officer lodged it on their portal',
};

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: 'warn' }) {
  return (
    <div>
      <div className={`lg-fs-2xl lg-fw-800 ${(tone === 'warn' && Number(value) > 0) ? 'lg-other-authorities__div-i1--v1a' : 'lg-other-authorities__div-i1--v1b'}`}>{value}</div>
      <div className="lg-fs-sm lg-text-muted lg-fw-600">{label}</div>
    </div>
  );
}

export function OtherAuthorities({ canAdmin = true }: { canAdmin?: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [activeOnly, setActiveOnly] = useState(false);
  const [edit, setEdit] = useState<any | null>(null);
  /* The request types this council could point at an authority: the ones it does
     NOT take online. A public type is excluded because a type cannot be both — a
     resident would meet two entries for the same thing, one opening a form and
     one saying the council does not take it. */
  const [types, setTypes] = useState<any[] | null>(null);
  const [mapping, setMapping] = useState<any | null>(null);
  const [silenced, setSilenced] = useState<any[]>([]);
  const [summary, setSummary] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const editForm = useDialogForm();
  const confirm = useConfirm();

  const load = () => Promise.all([
    api.srAuthorities({ activeOnly }),
    api.srTypes(undefined, { kind: 'service' }),
    api.srSilencedReferrals(),
    api.srAuthoritySummary(),
  ])
    .then(([a, t, s, sum]) => {
      setLoadErr(null);
      setRows(a);
      /* Non-public only, and ACTIVE only. An expired or inactive type cannot be
         shown to a resident at all, so offering to map one would be offering a
         decision with no effect — which is the shape of configuration bug this
         product keeps a whole document about. */
      setTypes((t as any[]).filter((x) => x.isPublic !== true && x.isActive !== false));
      setSilenced(s as any[]);
      setSummary(sum as any[]);
    })
    .catch((e: any) => {
      setRows(null);
      setLoadErr(`The authority register could not be read, so nothing below is the register. ${String(e?.message || e)}`.trim());
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [activeOnly]);

  const run = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null);
    try { const r = await fn(); setFlash(ok(r)); await load(); return r; }
    catch (e: any) { setFlash(null); setErr(e?.message || String(e)); return null; }
    finally { setBusy(false); }
  };

  const referralTypes = useMemo(() => (types || []).filter((t) => t.showAsReferral === true), [types]);
  const totalReferrals = summary.reduce((n, r) => n + Number(r.referrals || 0), 0);

  const cols: GridCol[] = [
    {
      key: 'name', label: 'Authority', width: 220,
      render: (a) => (
        <div>
          <b className={`${(a.isActive) ? 'lg-other-authorities__b-i2--v1a' : 'lg-other-authorities__b-i2--v1b'}`}>{a.name}</b>
          <div className="lg-fs-xs lg-text-muted">{a.code}</div>
        </div>
      ),
      value: (a) => `${a.name} ${a.code}`,
    },
    {
      key: 'responsibility', label: 'What they look after',
      render: (a) => <span className="lg-text-muted lg-fs-md lg-other-authorities__text-lh1_5">{a.responsibility || '—'}</span>,
    },
    {
      /* BOTH NUMBERS IN ONE COLUMN, with the after-hours one named rather than
         left to be guessed at. The whole point of the second column in the
         database is that a resident standing in front of a burst main at two in
         the morning needs the line that is answered now, so an officer checking
         this register against the current bills needs to see which is which. */
      key: 'phone', label: 'How a resident reaches them', width: 210,
      render: (a) => (
        <div className="lg-fs-md">
          {a.phone ? <div>{a.phone}</div> : null}
          {a.afterHoursPhone && a.afterHoursPhone !== a.phone
            ? <div className="lg-fw-700 lg-other-authorities__box-orange-700">{a.afterHoursPhone} <span className="lg-fw-400">· any hour</span></div>
            : null}
          {a.reportUrl ? <div className="lg-text-muted">Has its own reporting page</div> : null}
          {!a.phone && !a.afterHoursPhone && !a.reportUrl && !a.website
            ? <span className="lg-other-authorities__text-red-600-4">No way to reach them</span> : null}
        </div>
      ),
      value: (a) => `${a.phone || ''} ${a.afterHoursPhone || ''}`,
    },
    {
      key: 'isActive', label: 'Serves this council', width: 128,
      render: (a) => <StatusChip tone={a.isActive ? 'good' : 'neutral'} label={a.isActive ? 'Yes' : 'Switched off'} />,
      value: (a) => (a.isActive ? 'Yes' : 'Switched off'),
    },
    {
      key: 'mappedTypes', label: 'Request types', align: 'right', width: 108,
      render: (a) => (Number(a.mappedTypes) > 0
        ? <b className="lg-text-brand">{a.mappedTypes}</b>
        : <span className="lg-text-muted" title="Nothing points at this authority, so no resident will ever be sent to it.">0</span>),
      value: (a) => Number(a.mappedTypes || 0),
    },
    {
      key: 'referrals', label: 'Referred', align: 'right', width: 92,
      render: (a) => <span className={`${(Number(a.referrals)) ? 'lg-other-authorities__span-i3--v1a' : 'lg-other-authorities__span-i3--v1b'}`}>{a.referrals}</span>,
      value: (a) => Number(a.referrals || 0),
    },
  ];

  const actions: GridAction[] = canAdmin ? [
    { label: 'Edit', onClick: (a) => setEdit({ ...a }) },
    {
      label: 'Switch off', hide: (a) => a.isActive === false,
      onClick: (a) => { void run(() => api.srSaveAuthority({ ...a, isActive: false }), () => `${a.name} switched off. It is no longer offered to residents or in the refer list, and the history keeps its meaning.`); },
    },
    {
      label: 'Switch on', hide: (a) => a.isActive !== false,
      onClick: (a) => { void run(() => api.srSaveAuthority({ ...a, isActive: true }), () => `${a.name} switched on.`); },
    },
    {
      label: 'Delete', danger: true,
      onClick: async (a) => {
        const ok = await confirm.ask({
          title: `Remove ${a.name} from the register?`,
          consequence: Number(a.referrals) > 0
            ? `${a.referrals} request${Number(a.referrals) === 1 ? '' : 's'} record${Number(a.referrals) === 1 ? 's' : ''} having been referred there, so this will be refused. Switch it off instead — deleting the record would erase the answer to "where did this go".`
            : 'Reference data the council may want back after a boundary change. Switching it off is usually the better answer.',
          confirmLabel: 'Remove it',
          danger: true,
        });
        if (ok === null) return;
        void run(() => api.srDeleteAuthority(a.id), () => `${a.name} removed from the register.`);
      },
    },
  ] : [];


  return (
    <div>
      {flashRegion}
      {err && !edit && !mapping && <div className="lg-err" role="alert">{err}</div>}

      <Lead>
        The other organisations that own things inside this council's area, as <b>this council</b> records them —
        water and sewer, the electricity distributor, State roads, telecommunications pits, rail corridors.
        Nothing here reaches a resident until one of the council's <b>own request types</b> is pointed at an
        authority below, which is a decision only somebody who knows the area can make. There is <b>no
        integration</b> with any of these organisations: a referral is something a person did, written down
        afterwards, and nothing is ever sent.
      </Lead>

      {/* THE NUMBERS WORTH SEEING FIRST. "Which organisation are we sending our
          residents to most" is the conversation a council should be having with
          that organisation, and an authority with two hundred referrals and no
          service agreement is a gap worth naming. */}
      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-4">
        <Stat label="Authorities in the register" value={(rows || []).length} />
        <Stat label="Serving this council" value={(rows || []).filter((a) => a.isActive !== false).length} />
        <Stat label="Request types pointed at one" value={(rows || []).reduce((n, a) => n + Number(a.mappedTypes || 0), 0)} />
        <Stat label="Requests referred so far" value={totalReferrals} />
        <Stat label="Shown in the resident app" value={referralTypes.length} />
      </div>

      {/* ---- THE ONE WARNING THIS SCREEN MUST GIVE ------------------------------
          Switching Sydney Water off is what a council outside greater Sydney
          SHOULD do. If "Water main leak" was pointed only at Sydney Water, that
          correct action has just silently removed the answer a resident gets —
          which is the original complaint, back again, caused by doing the right
          thing. So it is reported rather than discovered from a complaint. */}
      {silenced.length > 0 && (
        <div className="lg-fs-md lg-mb-4 lg-other-authorities__box-max-w980-bg-orange-50" role="status">
          <b>{silenced.length} request type{silenced.length === 1 ? '' : 's'} shown to residents can no longer answer.</b>{' '}
          {silenced.map((t) => t.name).join(', ')} {silenced.length === 1 ? 'is' : 'are'} in the resident app as something
          another authority looks after, but every authority behind {silenced.length === 1 ? 'it' : 'them'} is switched off —
          so a resident who taps {silenced.length === 1 ? 'it' : 'one'} is told nothing. Either switch the right authority
          back on, point the type at a different one, or stop showing it.
        </div>
      )}

      {/* ---- THE SECOND WARNING, which the send feature made worth giving ------
          A council that has pointed a request type at an authority with no email
          address will find that out at the moment an officer tries to send,
          which is the wrong moment: they are mid-job, with a resident waiting,
          and the fix is an administrator's. Said here instead, where the person
          who can fix it is already looking. A phone number is a perfectly good
          answer for some of these, so this is a note and not an error. */}
      {(rows || []).some((a) => Number(a.mappedTypes) > 0 && !a.email && a.isActive !== false) && (
        <div className="lg-fs-md lg-text-ink lg-mb-4 lg-other-authorities__box-max-w980-bg-brand-tint" role="status">
          <b>Some authorities cannot be emailed a request.</b>{' '}
          {(rows || []).filter((a) => Number(a.mappedTypes) > 0 && !a.email && a.isActive !== false).map((a) => a.name).join(', ')}{' '}
          {(rows || []).filter((a) => Number(a.mappedTypes) > 0 && !a.email && a.isActive !== false).length === 1 ? 'has' : 'have'} request
          types pointed at {(rows || []).filter((a) => Number(a.mappedTypes) > 0 && !a.email && a.isActive !== false).length === 1 ? 'it' : 'them'} but no
          email address, so "Send this request to them" is not available and an officer has to ring instead. Add an
          address if the council has one, which most of these publish for faults.
        </div>
      )}

      {/* Scope bar. Changes what is FETCHED; the grid's own filter row is the
          search, per the note at the top of DataGrid.tsx. */}
      <div className="lg-flex lg-wrap lg-items-center lg-gap-3 lg-mb-3">
        <label className="lg-fs-md lg-text-muted lg-fw-600">
          Show{' '}
          <select className="lg-input lg-other-authorities__select-w-auto-fs-md" value={activeOnly ? 'active' : 'all'} onChange={(e) => setActiveOnly(e.target.value === 'active')} aria-label="Which authorities to show">
            <option value="all">All authorities in the register</option>
            <option value="active">Only the ones serving this council</option>
          </select>
        </label>
        <div className="lg-flex-1" />
        {canAdmin && <button type="button" className="lg-btn--ghost" onClick={() => setMapping({ open: true })}>Who residents are sent to…</button>}
      </div>

      <DataGrid
        gridId="sr_other_authorities"
        columns={cols}
        rows={rows || []}
        actions={actions}
        error={loadErr}
        createLabel={canAdmin ? 'Add an authority' : undefined}
        onCreate={canAdmin ? () => setEdit({ isActive: true, seq: 100 }) : undefined}
        empty={emptyState('No authorities in the register.',
          'This is where a council writes down the organisations that own things in its area — the water utility, the electricity distributor, Transport for NSW, NBN Co — with the numbers that reach them. Add them here, then point the council\'s own request types at them under "Who residents are sent to".')}
      />

      <Lead tone="plain" className="lg-other-authorities__lead-i4">
        <b>Check the numbers against the current bills before pointing a request type at an authority.</b> These
        arrive as published fault and after-hours lines and they change. A wrong number on a burst main at two in
        the morning is the worst thing this register can do, which is why it is said here rather than assumed.
        Switching an authority off is how a council says "this one does not serve us" without deleting reference
        data it may want back after a boundary change.
      </Lead>

      {confirm.node}

      {/* ---- Add / edit an authority -------------------------------------- */}
      {edit && (
        <Drawer
          width={560}
          title={edit.id ? `Edit ${edit.name || 'authority'}` : 'Add an authority'}
          subtitle="An organisation that owns something inside this council's area"
          onClose={() => { setEdit(null); setErr(null); }}
          footer={<>
            <button className="lg-btn--ghost" onClick={() => { setEdit(null); setErr(null); }}>Cancel</button>
            {editForm.whyDisabled}
            <button {...editForm.saveButton(async () => {
              const r = await run(() => api.srSaveAuthority(edit), () => `${edit.name} saved.`);
              if (r) { setEdit(null); setErr(null); }
            }, { busy })} className="lg-btn">
              {busy ? 'Saving…' : edit.id ? 'Save' : 'Add it'}
            </button>
          </>}
        >
          <div className="lg-drawer-body">
            {editForm.banner}
            {err && <div className="lg-err" role="alert">{err}</div>}
            {editForm.requiredLegend}

            <div className="lg-field">
              <label className="lg-label" htmlFor={editForm.id('name')}>Name<RequiredMark /></label>
              <input {...editForm.require('name', 'Name', edit.name)} className="lg-input" value={edit.name ?? ''}
                onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Hunter Water" />
            </div>

            <div className="lg-field">
              <label className="lg-label">What they look after</label>
              <textarea className="lg-input lg-other-authorities__textarea-min-h68" value={edit.responsibility ?? ''}
                onChange={(e) => setEdit({ ...edit, responsibility: e.target.value })}
                placeholder="Water mains, sewer mains and water meters across the lower Hunter." />
              {/* The reason this field matters, said where it is filled in. */}
              <div className="lg-fs-sm lg-text-muted lg-mt-1">
                Shown to residents, so write what they would recognise. "Water mains, sewer mains and water meters"
                tells somebody they have come to the right place; "water authority" does not.
              </div>
            </div>

            <div className="lg-field">
              <label className="lg-label">Phone</label>
              <input className="lg-input" value={edit.phone ?? ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} placeholder="13 20 92" />
            </div>

            <div className="lg-field">
              <label className="lg-label">After-hours or emergency phone</label>
              <input className="lg-input" value={edit.afterHoursPhone ?? ''} onChange={(e) => setEdit({ ...edit, afterHoursPhone: e.target.value })} placeholder="13 20 90" />
              <Lead tone="plain" className="lg-other-authorities__lead-i5">
                <b>The one that matters.</b> A resident standing in front of a burst main at two in the morning
                needs the line that is answered now, and an app that prints a business-hours number then has
                failed at the only moment it was needed. The resident app shows this one first.
              </Lead>
            </div>

            <div className="lg-field">
              <label className="lg-label">Their own reporting page</label>
              <input className="lg-input" value={edit.reportUrl ?? ''} onChange={(e) => setEdit({ ...edit, reportUrl: e.target.value })} placeholder="https://…/report-a-problem" />
              <div className="lg-fs-sm lg-text-muted lg-mt-1">
                Better than a phone number for everything that is not urgent, and worse for everything that is,
                which is why both are here and the resident app shows both.
              </div>
            </div>

            <div className="lg-field">
              <label className="lg-label">Website</label>
              <input className="lg-input" value={edit.website ?? ''} onChange={(e) => setEdit({ ...edit, website: e.target.value })} placeholder="https://www.hunterwater.com.au" />
            </div>

            <div className="lg-field">
              <label className="lg-label">Email for officers to refer through</label>
              <input className="lg-input" value={edit.email ?? ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} placeholder="faults@…" />
              <Lead tone="plain" className="lg-other-authorities__lead-i5">
                <b>Not shown to residents.</b> A mailbox a council uses for correspondence between authorities is
                monitored on that assumption, and putting it in front of a hundred thousand residents is a
                different thing. If the council does want an address in front of residents, put it in the
                reporting page field as a mailto: link, so it is a decision somebody made.
              </Lead>
            </div>

            <div className="lg-field">
              <label className="lg-label">Notes for officers</label>
              <textarea className="lg-input lg-other-authorities__textarea-min-h56" value={edit.notes ?? ''}
                onChange={(e) => setEdit({ ...edit, notes: e.target.value })}
                placeholder="Serves the lower Hunter only. Their after-hours number changed in March." />
              <div className="lg-fs-sm lg-text-muted lg-mt-1">Internal. Never shown to a resident.</div>
            </div>

            <div className="lg-field">
              <label className="lg-flex lg-gap-2 lg-items-center lg-fw-600 lg-fs-base">
                <input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} />
                This authority serves our area
              </label>
              <div className="lg-fs-sm lg-text-muted lg-mt-1">
                The seeded register covers the whole state. A council in the New England has no dealings with
                Sydney Water, and a council is in exactly one of the three electricity distributors — so two of
                those three should be switched off on every install.
              </div>
            </div>

            <div className="lg-field">
              <label className="lg-label">Order in the list</label>
              <input className="lg-input lg-other-authorities__input-max-w120" type="number" min="0" value={edit.seq ?? 100}
                onChange={(e) => setEdit({ ...edit, seq: e.target.value === '' ? 100 : Number(e.target.value) })} />
            </div>
          </div>
        </Drawer>
      )}

      {/* ---- Who residents are sent to ------------------------------------ */}
      {mapping && (
        <ReferralMapping
          types={types || []}
          authorities={(rows || []).filter((a) => a.isActive !== false)}
          onClose={() => { setMapping(null); setErr(null); void load(); }}
        />
      )}
    </div>
  );
}

/* =============================================================================
 * THE MAPPING EDITOR — the council's own request types, pointed at an authority.
 *
 * This is the half that makes the whole feature work with no boundary data at
 * all. The council has ALREADY classified "Water main leak" as something it does
 * not take; all that is added here is who does.
 *
 * ---- WHY SEVERAL AUTHORITIES PER TYPE, EACH WITH A SENTENCE -----------------
 * A streetlight is the council's on a local road and Transport for NSW's on a
 * State road. A rules engine for that would need the road hierarchy, the
 * resident's exact position, and a correct answer at every edge, and it would
 * confidently send somebody to the wrong organisation about a live hazard.
 *
 * So the condition is a sentence the council writes itself — "if the light is on
 * a State road or a motorway" — and the resident is shown the choices and picks.
 * That is exactly what the customer service officer does on the phone today, and
 * it is honest about the fact that this system cannot tell.
 * ===========================================================================*/
function ReferralMapping({ types, authorities, onClose }: {
  types: any[]; authorities: any[]; onClose: () => void;
}) {
  const [typeId, setTypeId] = useState<string>('');
  const [list, setList] = useState<Array<{ authorityId: string; appliesWhen: string }>>([]);
  const [show, setShow] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');

  const chosen = types.find((t) => t.id === typeId) || null;

  useEffect(() => {
    if (!typeId) { setList([]); setShow(false); setLoaded(false); return; }
    let alive = true;
    setLoaded(false); setErr(null);
    api.srTypeReferrals(typeId)
      .then((r) => { if (!alive) return; setList((r as any[]).map((x) => ({ authorityId: x.authorityId, appliesWhen: x.appliesWhen || '' }))); setLoaded(true); })
      .catch((e: any) => { if (!alive) return; setErr(`This type's authorities could not be read, so do not save. ${String(e?.message || e)}`); });
    setShow(types.find((t) => t.id === typeId)?.showAsReferral === true);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeId]);

  const save = async () => {
    setBusy(true); setErr(null); setFlash(null);
    try {
      /* The authorities FIRST, then the switch, and the order is load-bearing:
         the server refuses to show a type as a referral while it has no
         authority to name, which is right — a referral type with nothing behind
         it tells a resident the council does not handle this and not who does,
         which is the complaint rather than the fix. Saving the switch first
         would therefore fail on the very first configuration of every type. */
      await api.srSaveTypeReferrals(typeId, list.filter((r) => r.authorityId).map((r) => ({
        authorityId: r.authorityId, appliesWhen: r.appliesWhen.trim() || null,
      })));
      await api.srSetShowAsReferral(typeId, show);
      setFlash(show
        ? `Saved. A resident looking for ${chosen?.name} will now find it and be told who looks after it.`
        : `Saved. ${chosen?.name} is not shown in the resident app, but the AI will still name the authority when somebody describes one.`);
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  const used = new Set(list.map((r) => r.authorityId).filter(Boolean));

  return (
    <Drawer
      width={720}
      title="Who residents are sent to"
      subtitle="The council's own request types, pointed at the authority that looks after them"
      onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {typeId && loaded && <button className="lg-btn" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>}
      </>}
    >
      <div className="lg-drawer-body">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}

        <Lead>
          Only types this council does <b>not</b> take online are listed, because a type cannot be both: a
          resident would meet two entries for the same thing, one opening a form and one saying the council does
          not take it. Make a type non-public first if it belongs here.
        </Lead>

        <div className="lg-field">
          <label className="lg-label">Request type</label>
          <select className="lg-input" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">Choose a request type…</option>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}{t.category ? ` — ${t.category}` : ''}{t.showAsReferral ? ' (shown to residents)' : ''}
              </option>
            ))}
          </select>
          {types.length === 0 && (
            <div className="lg-fs-sm lg-text-muted lg-mt-2">
              Every active request type in this council's catalogue is public, so there is nothing to refer on.
            </div>
          )}
        </div>

        {typeId && loaded && (
          <>
            <div className="lg-mt-2 lg-pt-4 lg-other-authorities__box-rule-top">
              <div className="lg-fw-700 lg-text-ink lg-fs-base lg-mb-2">Authorities for {chosen?.name}</div>

              {list.length === 0 && (
                <div className="lg-fs-md lg-text-muted lg-mb-3">
                  None yet. Add the organisation that looks after this in the council's area.
                </div>
              )}

              {list.map((r, i) => (
                <div key={i} className="lg-p-3 lg-mb-3 lg-other-authorities__box-bg-brand-tint-bordered">
                  <div className="lg-flex lg-gap-3 lg-items-start">
                    <div className="lg-flex-1">
                      <label className="lg-label">Authority</label>
                      <select className="lg-input" value={r.authorityId}
                        onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, authorityId: e.target.value } : x)))}>
                        <option value="">Choose an authority…</option>
                        {authorities.filter((a) => a.id === r.authorityId || !used.has(a.id)).map((a) => (
                          <option key={a.id} value={a.id}>{a.name}</option>
                        ))}
                      </select>
                    </div>
                    <button type="button" className="lg-btn--ghost lg-mt-6" onClick={() => setList(list.filter((_, j) => j !== i))}>Remove</button>
                  </div>
                  <div className="lg-mt-2">
                    <label className="lg-label">When this one applies</label>
                    <input className="lg-input" value={r.appliesWhen}
                      onChange={(e) => setList(list.map((x, j) => (j === i ? { ...x, appliesWhen: e.target.value } : x)))}
                      placeholder="if the light is on a State road or a motorway" />
                    <Lead tone="plain" className="lg-other-authorities__lead-i5">
                      Shown to the resident so <b>they</b> can tell which it is. Leave blank when this authority
                      always looks after this type. This sentence is deliberately in place of a rule: deciding
                      "local road or State road" from a typed description would need the road hierarchy and would
                      still be confidently wrong at the edges.
                    </Lead>
                  </div>
                </div>
              ))}

              {list.length < 6 && (
                <button type="button" className="lg-btn--ghost" onClick={() => setList([...list, { authorityId: '', appliesWhen: '' }])}>
                  Add an authority
                </button>
              )}
              {list.length >= 6 && (
                <div className="lg-fs-sm lg-text-muted">
                  Six is the limit. A resident shown nine organisations and asked to work out which is theirs has
                  been handed the council's problem — past this, the type is too broad and splitting it is the
                  honest fix.
                </div>
              )}
            </div>

            <div className="lg-mt-4 lg-pt-4 lg-other-authorities__box-rule-top">
              <label className="lg-flex lg-gap-2 lg-items-start lg-fw-600 lg-fs-base">
                <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} className="lg-mt-1" />
                <span>Show {chosen?.name} in the resident app, so people can find it and be told who looks after it</span>
              </label>
              <Lead tone="plain" className="lg-other-authorities__lead-i8">
                It does not become lodgeable: choosing it shows the authority's details instead of a form. This is
                opted in <b>one type at a time</b> on purpose. The non-public half of a catalogue also holds the
                council's confidential complaint types — asbestos, illegal building work, a dog attack — and
                publishing the whole list would tell anybody with the app what those categories are.
              </Lead>
              <div className="lg-fs-sm lg-text-muted lg-mt-2 lg-other-authorities__box-lh1_55">
                Leaving this off still helps: the AI intake names the authority whenever a resident <i>describes</i>
                one of these, because the mapping is the knowledge and this switch is only presentation.
              </div>
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}

/* =============================================================================
 * RECORDING A REFERRAL against one request.
 *
 * Deliberately NOT a status change. Whether a referred request is finished is
 * the COUNCIL'S decision and it differs by authority and by type: a pit lid
 * referred to NBN Co is often done, a burst main the council also has to
 * barricade is not. The council's own workflow owns closure, with its SLA clock,
 * its finalisation reasons and its resident notification, and a second route to
 * closed that skipped all of that is how a request ends up finalised with no
 * reason and no clock stopped.
 * ===========================================================================*/
export function ReferDialog({ requestId, reference, current, onClose, onDone }: {
  requestId: string;
  reference?: string | null;
  /** The referral already recorded, when there is one. */
  current?: any | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [authorities, setAuthorities] = useState<any[] | null>(null);
  const [authorityId, setAuthorityId] = useState<string>(current?.authorityId || '');
  const [method, setMethod] = useState<string>(current?.method || 'told_resident');
  const [note, setNote] = useState<string>(current?.note || '');
  const [share, setShare] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();

  useEffect(() => {
    api.srAuthorities({ activeOnly: true })
      .then((a) => setAuthorities(a as any[]))
      .catch((e: any) => { setAuthorities([]); setErr(`The authority register could not be read. ${String(e?.message || e)}`); });
  }, []);

  const chosen = (authorities || []).find((a) => a.id === authorityId) || null;

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.srRefer(requestId, { authorityId, method, note: note.trim() || null, shareWithResident: share });
      onDone();
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer
      width={560}
      title={current ? 'Change the referral' : 'Refer to another authority'}
      subtitle={reference ? `Request ${reference}` : undefined}
      onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Record the referral'}</button>
      </>}
    >
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {form.requiredLegend}

        {/* SAID BEFORE THE FORM, NOT AFTER IT. An officer who fills this in
            believing the system has sent the report is the failure this whole
            feature is built to avoid, and a disclaimer under the save button is
            read by nobody. */}
        <Lead>
          <b>This sends nothing.</b> iConciergeCRM has no connection to any of these organisations. What you are recording
          is what a <b>person</b> did, so that the council's own file says where this went — and the request stays
          open, because whether a referred job is finished is the council's call.
        </Lead>

        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('authorityId')}>Authority<RequiredMark /></label>
          <select {...form.require('authorityId', 'Authority', authorityId)} className="lg-input" value={authorityId}
            onChange={(e) => setAuthorityId(e.target.value)}>
            <option value="">Choose an authority…</option>
            {(authorities || []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {chosen && (
            <div className="lg-fs-sm lg-text-muted lg-mt-2 lg-other-authorities__box-lh1_55">
              {chosen.responsibility ? <div>{chosen.responsibility}</div> : null}
              {chosen.phone ? <div><b>Phone</b> {chosen.phone}</div> : null}
              {chosen.afterHoursPhone && chosen.afterHoursPhone !== chosen.phone ? <div><b>Any hour</b> {chosen.afterHoursPhone}</div> : null}
              {chosen.email ? <div><b>Email</b> {chosen.email}</div> : null}
              {chosen.reportUrl ? <div><b>Their reporting page</b> {chosen.reportUrl}</div> : null}
              {chosen.notes ? <div className="lg-mt-1 lg-italic">{chosen.notes}</div> : null}
            </div>
          )}
        </div>

        <div className="lg-field">
          <label className="lg-label">How did they come to know?</label>
          <select className="lg-input" value={method} onChange={(e) => setMethod(e.target.value)}>
            {Object.entries(METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {/* The omission, named. An officer looking for "forwarded" needs to be
              told it does not exist and why, or they will pick the nearest thing
              and the record will say something untrue. */}
          <Lead tone="plain" className="lg-other-authorities__lead-i9">
            Every option is something a person did. There is no "forwarded", because nothing is forwarded — a
            status meaning "handed over" on a system that handed nothing over would leave the council believing
            this was dealt with and the burst main still running in the morning.
          </Lead>
        </div>

        <div className="lg-field">
          <label className="lg-label">Note</label>
          <textarea className="lg-input lg-other-authorities__textarea-min-h72" value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="Sydney Water job 4471, they are attending Thursday." />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            A reference number and a date are the most useful thing the council can give somebody whose problem it
            cannot fix.
          </div>
        </div>

        <div className="lg-field">
          <label className="lg-flex lg-gap-2 lg-items-start lg-fw-600 lg-fs-base">
            <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} className="lg-mt-1" />
            <span>Tell the resident, and show this note to them</span>
          </label>
          {/* ON by default, which is the opposite of a comment's default and
              deliberately so. */}
          <Lead tone="plain" className="lg-other-authorities__lead-i8">
            On by default, unlike an ordinary note. The resident reported this and is waiting; a referral they are
            never told about is a request that looks ignored. It appears on their request as well as in a
            notification, so what they were told survives after the notification is swiped away.
          </Lead>
        </div>
      </div>
    </Drawer>
  );
}

/* =============================================================================
 * SENDING THE REQUEST ON — the dialog, and the one decision it exists to make
 * visible.
 *
 * Everything in ReferDialog above records a referral somebody made out of band.
 * This one actually sends the request to the authority, by email, through the
 * council's own mail server. There is still no integration with any of these
 * organisations and there is not going to be one: what this does is the thing a
 * council already does every day, done from inside the system so the record of
 * it is kept.
 *
 * ---- WHY THE PREVIEW IS SERVER-COMPOSED ------------------------------------
 * A send is a DISCLOSURE OF PERSONAL INFORMATION TO A THIRD PARTY, and the only
 * moment it is visible before it becomes irreversible is this screen. So the
 * email is composed by the server and shown here verbatim: the thing the officer
 * reads and the thing that is sent are one string, rather than two renderings of
 * the same intention that can one day disagree. Every tick re-asks the server,
 * which is a round trip per tick and worth it.
 *
 * ---- WHAT IS OFF BY DEFAULT, AND WHAT IS ON --------------------------------
 * The reporter's name, their contact details and their answers to the council's
 * own questions are each OFF until an officer turns them on. The photographs are
 * ON, listed individually, with the warning said rather than the risk hidden.
 * The reasoning for both defaults is in migration 0311; the short version is
 * that the authority needs the problem and not the person, and the picture of
 * the problem is usually the point of sending at all.
 * ===========================================================================*/
export function SendOnDialog({ requestId, reference, onClose, onDone }: {
  requestId: string;
  reference?: string | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [authorities, setAuthorities] = useState<any[] | null>(null);
  const [authorityId, setAuthorityId] = useState('');
  const [name, setName] = useState(false);
  const [contact, setContact] = useState(false);
  const [intake, setIntake] = useState(false);
  const [tellResident, setTellResident] = useState(true);
  /* null means "every photograph", which is what the first open means. An EMPTY
     ARRAY means the officer has unticked all of them, and the two are not the
     same thing — the server reads them differently and so does this. */
  const [photoIds, setPhotoIds] = useState<string[] | null>(null);
  const [preview, setPreview] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /* THE SEND BUTTON STAYS LIVE, and the four reasons it might refuse are said in
     a sentence rather than expressed as a grey rectangle. The accessibility
     ratchet in db/staffnavtest.js caught the first version of this screen for
     exactly that: a disabled button is an officer looking at something dead with
     no way to find out what it is waiting for, and on THIS screen the thing it
     is waiting for is usually a problem the server has already named. */
  const form = useDialogForm();

  useEffect(() => {
    api.srSendableAuthorities()
      .then((a) => setAuthorities((a as any[]).filter((x) => x.canEmail)))
      .catch((e: any) => { setAuthorities([]); setErr(`The authority register could not be read. ${String(e?.message || e)}`); });
  }, []);

  /* RE-COMPOSED ON EVERY CHANGE, including every tick. A preview that lagged
     one tick behind would be the screen showing an officer an email that is not
     the one about to go, on the one screen where that matters most. */
  useEffect(() => {
    if (!authorityId) { setPreview(null); return; }
    let alive = true;
    setComposing(true); setErr(null);
    api.srReferralPreview(requestId, {
      authorityId, includeReporterName: name, includeReporterContact: contact,
      includeIntakeAnswers: intake, ...(photoIds ? { photoIds } : {}),
    })
      .then((p) => { if (alive) { setPreview(p); setComposing(false); } })
      .catch((e: any) => { if (alive) { setPreview(null); setComposing(false); setErr(e?.message || String(e)); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authorityId, name, contact, intake, photoIds]);

  const selected = (p: any) => (photoIds ? photoIds.includes(p.id) : true);
  const togglePhoto = (p: any) => {
    const current: string[] = photoIds ?? (preview?.photos || []).map((x: any) => x.id);
    setPhotoIds(current.includes(p.id) ? current.filter((x) => x !== p.id) : [...current, p.id]);
  };

  const send = async (resend = false) => {
    setBusy(true); setErr(null);
    try {
      const r: any = await api.srReferralSend(requestId, {
        authorityId, includeReporterName: name, includeReporterContact: contact,
        includeIntakeAnswers: intake, ...(photoIds ? { photoIds } : {}),
        tellResident, resend,
      });
      /* A WITHHELD OR FAILED SEND IS NOT AN ERROR TO SWALLOW. The server returns
         the same shape either way and says which, because an officer who thinks
         a report reached Hunter Water when it did not is the exact failure this
         feature exists to avoid. So a refusal stays on screen, in red, and the
         dialog stays open. */
      if (r?.sent) { onDone(r.message || 'Sent.'); return; }
      setErr(r?.message || 'This could not be sent.');
    } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const blocked = !!preview?.problems?.length;
  const already = Number(preview?.previousSends || 0) > 0;

  return (
    <Drawer
      width={780}
      title="Send this request to them"
      subtitle={reference ? `Request ${reference}` : undefined}
      onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(() => {
          /* Each refusal names the thing to do about it. "The preview is still
             being composed" and "there is a problem above" are different
             sentences and an officer can act on both; a dead button is neither. */
          if (composing) { form.fail('The email is still being composed. Give it a moment and press send again.'); return; }
          if (!preview) { form.fail('There is nothing to send yet: choose the authority above.', 'authorityId'); return; }
          if (blocked) { form.fail(`This cannot be sent yet. ${preview.problems.join(' ')}`); return; }
          void send(already);
        }, { busy })} className="lg-btn">
          {busy ? 'Sending…' : already ? 'Send it again' : 'Send it'}
        </button>
      </>}
    >
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}

        <Lead>
          This emails the request to the authority's own lodgement mailbox, from the council's mail server, and
          keeps a copy on the request. It is <b>not</b> an integration: there is no connection into their systems,
          and no job number comes back unless somebody replies with one.
        </Lead>

        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('authorityId')}>Send it to<RequiredMark /></label>
          <select {...form.require('authorityId', 'An authority to send it to', authorityId)}
            className="lg-input" value={authorityId} onChange={(e) => setAuthorityId(e.target.value)}>
            <option value="">Choose an authority…</option>
            {(authorities || []).map((a) => (
              <option key={a.authorityId} value={a.authorityId}>{a.name}{a.isActive === false ? ' (switched off)' : ''}</option>
            ))}
          </select>
          {authorities && authorities.length === 0 && (
            <div className="lg-fs-sm lg-mt-2 lg-other-authorities__box-orange-700-lh1_55">
              No authority in the register has an email address, so there is nowhere to send this. Add one under
              Other Authorities, or ring them and record the referral instead.
            </div>
          )}
        </div>

        {!!preview && (
          <>
            {(preview.problems || []).map((p: string, i: number) => (
              <div key={i} className="lg-err" role="alert">{p}</div>
            ))}
            {(preview.notices || []).map((n: string, i: number) => (
              <div key={i} className="lg-fs-md lg-mb-3 lg-other-authorities__box-bg-orange-50-bordered" role="status">{n}</div>
            ))}
            {already && (
              <div className="lg-fs-md lg-text-ink lg-mb-3 lg-other-authorities__box-bg-brand-tint-bordered-2" role="status">
                This was already sent to {preview.authority} on {fmtDateTime(preview.lastSentAt)}. Sending again is
                recorded as a second send, which is what a chase-up is.
              </div>
            )}

            {/* ---- THE DISCLOSURE DECISION ------------------------------
                Each one its own tick, each off by default, each explained
                where it is made rather than in a policy document. The
                authority needs the problem; it does not need the person. */}
            <div className="lg-mt-2 lg-pt-4 lg-other-authorities__box-rule-top">
              <div className="lg-fw-700 lg-text-ink lg-fs-base">What to tell them about the person who reported it</div>
              <div className="lg-fs-sm lg-text-muted lg-other-authorities__box-lh1_55-spaced">
                All off by default. Sending somebody's details to another organisation is a disclosure, so it is a
                decision rather than something a template does for you. The council already refuses to tell one
                resident another's name on a duplicate report.
              </div>
              {!preview.reporterKnown ? (
                <div className="lg-fs-md lg-text-muted">
                  This report was made anonymously, so there is nothing to disclose. The email says so, which is
                  itself useful to them: it means nobody will be answering if they ring.
                </div>
              ) : (
                <>
                  <label className="lg-flex lg-gap-2 lg-items-start lg-fs-base lg-mb-2">
                    <input type="checkbox" checked={name} onChange={(e) => setName(e.target.checked)} className="lg-mt-1" />
                    <span>Their name</span>
                  </label>
                  <label className="lg-flex lg-gap-2 lg-items-start lg-fs-base lg-mb-2">
                    <input type="checkbox" checked={contact} onChange={(e) => setContact(e.target.checked)} className="lg-mt-1" />
                    <span>Their phone number and email address, so the authority can contact them directly</span>
                  </label>
                  <label className="lg-flex lg-gap-2 lg-items-start lg-fs-base">
                    <input type="checkbox" checked={intake} onChange={(e) => setIntake(e.target.checked)} className="lg-mt-1" />
                    <span>Their answers to the council's own questions about this request</span>
                  </label>
                  <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-ml-6 lg-other-authorities__box-lh1_55">
                    Only the questions the council already shows the resident are ever sent, even when this is
                    ticked. A question kept off their own screen is not one to send to an outside organisation.
                  </div>
                </>
              )}
            </div>

            {/* ---- THE PHOTOGRAPHS, on by default ----------------------- */}
            {(preview.photos || []).length > 0 && (
              <div className="lg-mt-4 lg-pt-4 lg-other-authorities__box-rule-top">
                <div className="lg-fw-700 lg-text-ink lg-fs-base">
                  Photographs ({(preview.photos || []).filter(selected).length} of {(preview.photos || []).length}, {mb(preview.attachBytes)})
                </div>
                <div className="lg-fs-sm lg-text-muted lg-other-authorities__box-lh1_55-spaced">
                  Attached by default, because a picture of the problem is usually the point of sending. Look at
                  each one first: a photograph can show a person, a house or a number plate.
                </div>
                {(preview.photos || []).map((p: any) => (
                  <label key={p.id} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-2">
                    <input type="checkbox" checked={selected(p)} onChange={() => togglePhoto(p)} />
                    <span>{p.filename}</span>
                    <span className="lg-text-muted lg-fs-sm">{mb(p.byteSize)}</span>
                  </label>
                ))}
              </div>
            )}

            {/* ---- THE EMAIL ITSELF, verbatim --------------------------- */}
            <div className="lg-mt-4 lg-pt-4 lg-other-authorities__box-rule-top">
              <div className="lg-fw-700 lg-text-ink lg-fs-base lg-mb-2">
                What {preview.authority} will receive{composing ? ' (updating…)' : ''}
              </div>
              <div className="lg-fs-md lg-text-muted lg-mb-2">
                <div><b>To</b> {preview.to || '(no address)'}</div>
                <div><b>Subject</b> {preview.subject}</div>
              </div>
              {/* The exact string the server will send, not a rendering of it. */}
              <pre className="lg-p-3 lg-fs-sm lg-pre-wrap lg-text-ink lg-m-0 lg-other-authorities__pre-max-h360-bg-grey-25">{preview.text}</pre>
            </div>

            <div className="lg-mt-4 lg-pt-4 lg-other-authorities__box-rule-top">
              <label className="lg-flex lg-gap-2 lg-items-start lg-fw-600 lg-fs-base">
                <input type="checkbox" checked={tellResident} onChange={(e) => setTellResident(e.target.checked)} className="lg-mt-1" />
                <span>Tell the resident it has been sent on, and what was shared</span>
              </label>
              <div className="lg-fs-sm lg-text-muted lg-mt-2 lg-other-authorities__box-lh1_55">
                On by default. "We referred it" leaves them wondering what the other organisation now knows about
                them, and the answer is a fact the council holds and they do not. It goes on their own request as
                well as in a notification.
              </div>
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}

/**
 * Every time this request was sent on, including the attempts that did not go.
 *
 * The refused and failed attempts are the ones an officer most needs to see. A
 * list that showed only successes would let a council believe the authority was
 * told when the mail server had refused the message, which is the one outcome
 * this whole feature is built to make impossible.
 */
export function ReferralSendList({ sends }: { sends: any[] }) {
  if (!sends?.length) return null;
  const tone = (o: string) => (o === 'sent' ? 'good' : o === 'withheld' ? 'warning' : 'bad');
  const word = (o: string) => (o === 'sent' ? 'Sent' : o === 'withheld' ? 'Deliberately not sent' : 'Failed to send');
  return (
    <div className="lg-mt-3 lg-pt-3 lg-other-authorities__box-rule-top-2">
      <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-2 lg-other-authorities__box-tracked">
        Sent to another authority
      </div>
      {sends.map((s) => {
        const disclosed = [
          s.includedReporterName ? 'name' : null,
          s.includedReporterContact ? 'contact details' : null,
          s.includedIntakeAnswers ? 'their answers' : null,
        ].filter(Boolean) as string[];
        return (
          <div key={s.id} className="lg-p-3 lg-mb-2 lg-other-authorities__box-bordered-rounded">
            <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap">
              <b className="lg-text-ink lg-fs-base">{s.authority}</b>
              <StatusChip tone={tone(s.outcome) as any} label={word(s.outcome)} />
              <span className="lg-text-muted lg-fs-sm">
                {fmtDateTime(s.sentAt)}{s.sentBy ? ` · ${s.sentBy}` : ''}
              </span>
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-1">
              {s.toEmail} · {s.photoCount} photograph{Number(s.photoCount) === 1 ? '' : 's'}
            </div>
            {/* WHAT WAS DISCLOSED, said on the row rather than left in the email
                body. It is the question somebody asks a year later, and reading
                four hundred email bodies is not an answer. */}
            <div className={`lg-fs-md lg-mt-1 ${(disclosed.length) ? 'lg-other-authorities__div-i11--v1a' : 'lg-other-authorities__div-i11--v1b'}`}>
              {disclosed.length
                ? `The reporter's ${disclosed.join(', ')} ${disclosed.length === 1 ? 'was' : 'were'} disclosed.`
                : 'No reporter details were disclosed.'}
            </div>
            {s.outcomeReason && <div className="lg-fs-md lg-mt-1 lg-other-authorities__text-red-600-4">{s.outcomeReason}</div>}
            <details className="lg-mt-2">
              <summary className="lg-fs-md lg-text-brand lg-pointer">The email as it was sent</summary>
              <div className="lg-fs-sm lg-text-muted lg-mt-2"><b>Subject</b> {s.subject}</div>
              <pre className="lg-p-3 lg-fs-sm lg-pre-wrap lg-text-ink lg-mt-2 lg-other-authorities__pre-max-h300-bg-grey-25">{s.bodyText}</pre>
            </details>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The referral as it reads on a request an officer has open.
 *
 * Shows the authority that was recorded even if it has since been switched off,
 * because the question this answers is "where did this go" and the answer does
 * not stop being true when somebody tidies the register.
 */
export function ReferralPanel({ referral, canEdit, onChange, onClear }: {
  referral: any; canEdit?: boolean; onChange?: () => void; onClear?: () => void;
}) {
  if (!referral) return null;
  return (
    <div className="lg-p-4 lg-mb-4 lg-other-authorities__box-bg-brand-tint-bordered">
      <div className="lg-flex lg-items-baseline lg-gap-3 lg-wrap">
        <div className="lg-fw-800 lg-text-ink lg-fs-base">Referred to {referral.authority}</div>
        {referral.authorityActive === false && <StatusChip tone="neutral" label="No longer in use here" />}
        <div className="lg-flex-1" />
        {canEdit && onChange && <button type="button" className="lg-btn--ghost lg-fs-sm lg-other-authorities__btn-padded" onClick={onChange}>Change</button>}
        {canEdit && onClear && <button type="button" className="lg-btn--ghost lg-fs-sm lg-other-authorities__btn-padded" onClick={onClear}>Withdraw</button>}
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        {METHOD_LABEL[String(referral.method)] || 'Recorded'}
        {referral.referredAt ? ` · ${fmtDateTime(referral.referredAt)}` : ''}
        {referral.by ? ` · ${referral.by}` : ''}
      </div>
      {referral.note && <div className="lg-fs-md lg-text-ink lg-mt-2 lg-other-authorities__box-lh1_55">{referral.note}</div>}
      <div className="lg-fs-md lg-text-muted lg-mt-2 lg-other-authorities__box-lh1_55">
        {referral.responsibility ? <div>{referral.responsibility}</div> : null}
        {referral.phone ? <div><b>Phone</b> {referral.phone}</div> : null}
        {referral.afterHoursPhone && referral.afterHoursPhone !== referral.phone ? <div><b>Any hour</b> {referral.afterHoursPhone}</div> : null}
        {referral.email ? <div><b>Email</b> {referral.email}</div> : null}
      </div>
      {/* The request is still the council's. Said here because the panel looks
          like a conclusion and is not one. */}
      <div className="lg-fs-sm lg-text-muted lg-mt-2">
        Nothing was sent by this system. The request stays open until the council finalises it.
      </div>
    </div>
  );
}
