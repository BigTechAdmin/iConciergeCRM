import { useEffect, useMemo, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { MUT, PURPLE, chipColors, fmtDate, fmtDateTime, cssVars, cssPx } from './ui';
import { Drawer } from './Drawer';
import { useDialogForm, RequiredMark, useConfirm } from './Dialog';
import { CappedRegisterNotice, countUnavailable, type CountState, type RegisterSize } from './CappedRegisterNotice';
import './styles/screens/batch1.css';

/* =============================================================================
 * Event attendees, invitations and RSVPs.
 *
 * Its own file rather than more of CommunityWorkspace, which is already the
 * contact register, the campaigns, the calendar and the whole consultation hub.
 *
 * Everything on these screens is gated by what the SERVER says this officer can
 * do (`api.commMyAccess()`), not by a copy of the permission rules kept over
 * here — so a button is only drawn when the API would actually honour it. The
 * API refuses regardless; this is only so nobody is shown a control that always
 * answers 403.
 * ===========================================================================*/

export interface CommunityAccess {
  view: boolean; edit: boolean; delete: boolean;
  attendees: boolean; send: boolean; export: boolean;
  /** May redefine the EVENT-TYPE CATALOGUE. Council-wide configuration, so the
   *  server holds it to `admin.config`, not community.edit. */
  config: boolean;
}


/** A light background derived from a type's own colour, so a council that adds
 *  "Awards Night" in maroon gets a calendar chip that matches, rather than the
 *  grey "other" the hard-coded table used to fall back to.
 *
 *  ---- WHY NOTHING BUILDS A CHIP OUT OF THIS ANY MORE -------------------------
 *  This returns a TRANSLUCENT fill, and the chip it filled drew the type's own
 *  colour on top of it at full strength. That makes a chip's readability a
 *  property of one value the council chose, and measured in the browser the
 *  seeded teal "Community Event" chip came out at 4.24:1 against the colour it
 *  actually composited to: the type colour rgb(11,114,133) on itself at 13 %
 *  over the day cell, with the cell's own `opacity: .96` dragging the pair the
 *  last of the way under 4.5:1 (WCAG 1.4.3, AA). A council picking a paler
 *  colour would have been worse, and neither value is anywhere in this codebase
 *  to be checked.
 *
 *  `chipColors()` in ui.ts already solves exactly this for every other status
 *  chip in the product: it keeps the hue the administrator chose and darkens it
 *  only as far as it must to clear 4.5:1 against its own tint, and it returns an
 *  OPAQUE background, so the result no longer depends on what happens to be
 *  painted underneath. `tint()` stays for the places that want a wash rather
 *  than a label on a chip. */
export function tint(hex?: string | null, alpha = 0.13): string {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(h)) return 'var(--lg-page)';
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** The label and colours for an event, resolved from the council's own
 *  catalogue. Falls back to the stored category code so an event whose type was
 *  switched off still renders as something a person can read.
 *
 *  `color` / `bg` are a readable PAIR from `chipColors()`, not the raw colour on
 *  a wash of itself, so a chip drawn with them clears 4.5:1 whatever colour the
 *  council configured. `dot` is the colour at full strength for the little
 *  status disc beside the label, which is decoration next to text it repeats. */
export function typeStyle(types: any[], ev: any): { label: string; color: string; bg: string; dot: string } {
  const t = types.find((x) => x.id === ev?.eventTypeId) || types.find((x) => String(x.code) === String(ev?.category));
  const colour = t?.colour || 'var(--lg-grey-700)';
  const pair = chipColors(colour);
  return {
    label: t?.name || String(ev?.category || 'Event').replace(/_/g, ' '),
    color: pair.color, bg: pair.background, dot: pair.color,
  };
}

export const RSVP_TONE: Record<string, { label: string; bg: string; color: string }> = {
  accepted:    { label: 'Accepted',     bg: 'var(--lg-grey-50-5)', color: 'var(--lg-green-750-6)' },
  declined:    { label: 'Declined',     bg: 'var(--lg-danger-wash)', color: 'var(--lg-danger)' },
  tentative:   { label: 'Tentative',    bg: 'var(--lg-amber-50)', color: 'var(--lg-amber-700-3)' },
  invited:     { label: 'Awaiting',     bg: 'var(--lg-grey-50-21)', color: 'var(--lg-blue-600-3)' },
  not_invited: { label: 'Not invited',  bg: 'var(--lg-page)', color: MUT },
};

const KIND_LABEL: Record<string, string> = {
  contact: 'Stakeholder', resident: 'Resident', adhoc: 'Guest',
};

function csv(rows: string[][]) {
  return rows.map((r) => r.map((v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n');
}
function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click();
  document.body.removeChild(a); setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ============================================================================
//  The panel that lives inside the event drawer
// ============================================================================
export function AttendeePanel({ eventId, access, onFlash }:
  { eventId: string; access: CommunityAccess; onFlash: (m: string) => void }) {
  const [data, setData] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [sending, setSending] = useState<null | 'invitation' | 'notification'>(null);
  const [showLog, setShowLog] = useState(false);
  const [logCount, setLogCount] = useState<CountState<{ problems: number }>>(null);
  const [log, setLog] = useState<any[]>([]);
  const [filter, setFilter] = useState<string>('');
  /* Every failure here went out through `onFlash`, which is the GREEN banner on
     the workspace BEHIND the event drawer this panel lives in, so a refused
     RSVP, a refused removal or a failed export was drawn as success, in a place
     the overlay covers. This panel keeps its own red region instead, and
     `onFlash` is left carrying only what actually happened. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    setBusy(true);
    api.commAttendees(eventId).then((d) => { setData(d); setErr(null); })
      .catch((e) => setErr(`The attendee list could not be loaded, so nobody is listed below. ${e?.message || String(e)}`.trim()))
      .finally(() => setBusy(false));
  };
  useEffect(() => { if (access.attendees) load(); /* eslint-disable-next-line */ }, [eventId, access.attendees]);

  const attendees: any[] = data?.attendees || [];
  const shown = useMemo(() => filter ? attendees.filter((a) => a.rsvpStatus === filter) : attendees, [attendees, filter]);
  const s = data?.summary;

  // Somebody with no attendee permission is told what they are missing rather
  // than shown an empty box that looks like an event nobody is coming to.
  if (!access.attendees) {
    return (
      <div className="lg-mt-4 lg-p-4 lg-mb-4 lg-event-attendees__box-bg-grey-25-bordered">
        <div className="lg-fs-base lg-fw-700 lg-text-brand lg-mb-1">Attendees</div>
        <Lead tone="plain" className="lg-event-attendees__lead-i1">
          You don’t have permission to see who is attending. An attendee list holds people’s names, the
          organisations they represent and their contact details, so it needs the
          “View &amp; manage event attendee lists” permission — ask an administrator to add it to your role.
        </Lead>
      </div>
    );
  }

  async function setRsvp(a: any, status: string) {
    try {
      const r = await api.commRecordRsvp(eventId, a.id, { status });
      setErr(null);
      onFlash(`${a.name || 'Attendee'} recorded as ${RSVP_TONE[status]?.label.toLowerCase() || status}.`);
      setData((d: any) => d ? { ...d, summary: r.summary } : d);
      load();
    } catch (e: any) { setErr(`${a.name || 'That attendee'}'s RSVP was not recorded, it is still ${RSVP_TONE[a.rsvpStatus]?.label.toLowerCase() || a.rsvpStatus}. ${e?.message || String(e)}`.trim()); }
  }
  async function remove(a: any) {
    if (await ask({
      title: `Remove ${a.name || 'this person'} from the list?`,
      consequence: 'They come off the attendee list for this event along with the RSVP they have given, so they stop counting towards the expected numbers and they will not receive any further invitation or notification about it.\n\n'
        + 'Any RSVP link already sent to them stops working. Adding them again puts them back as not yet invited, so their reply would have to be asked for afresh.',
      confirmLabel: 'Remove the attendee',
      danger: true,
    }) === null) return;
    try { await api.commRemoveAttendee(eventId, a.id); setErr(null); onFlash(`${a.name || 'Attendee'} removed — their RSVP link no longer works.`); load(); }
    catch (e: any) { setErr(`${a.name || 'That person'} was not removed, they are still on the list. ${e?.message || String(e)}`.trim()); }
  }
  async function doExport() {
    try {
      const r = await api.commExportAttendees(eventId);
      const head = ['Name', 'Organisation', 'Position', 'Role', 'Email', 'Phone', 'RSVP', 'Responded', 'Guests', 'Attended'];
      const body = r.rows.map((x: any) => r.columns.map((c) => String(x[c] ?? '')));
      download(`attendees-${(r.event?.title || 'event').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.csv`, csv([head, ...body]));
      setErr(null);
      onFlash(`${r.rows.length} attendee(s) exported. The export has been recorded against this event.`);
    } catch (e: any) { setErr(`Nothing was exported. ${e?.message || String(e)}`.trim()); }
  }
  function openLog() {
    setShowLog(true);
    /* An empty log used to mean both "nothing has been sent" and "the log could
       not be read", which are opposite answers on a screen about who was told. */
    api.commEventMessages(eventId).then((r) => { setLog(r); setErr(null); }).catch((e: any) => { setLog([]); setErr(`The message log could not be read, so what is shown is not what has been sent. ${e?.message || String(e)}`.trim()); });
    /* HOW LONG THE LOG REALLY IS. It returns at most 1,000 rows, failed and
       skipped first — which is the right order and the reason the cap went
       unnoticed, because the rows somebody opens this drawer for are at the top.
       What the cap costs is the successful sends behind them: a public meeting with
       three thousand invitations and two reminder batches is nine thousand rows, and
       "was this person definitely emailed?" about somebody in the far half of the
       list could not be answered at all. `countUnavailable()` in the catch, because
       null would take the notice off a drawer that is short. */
    api.commEventMessagesCount(eventId).then(setLogCount).catch(() => setLogCount(countUnavailable()));
  }

  /* NOT A CHIP, and deliberately outside StatusChip: this is a clickable FILTER
     TOGGLE. It carries a count, it takes Enter and Space, and its border changes
     to show which one the register is currently filtered by — none of which a
     status chip does or should. See the note above CHIP_BUDGET in
     db/staffnavtest.js. */
  const pill = (key: string, label: string, n: number, tone: any) => (
    <span key={key} onClick={() => setFilter(filter === key ? '' : key)} role="button" tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFilter(filter === key ? '' : key); } }}
      className="lg-pointer lg-inline-flex lg-gap-2 lg-items-baseline lg-fs-md lg-fw-600 lg-mr-2 lg-mb-2 lg-event-attendees__text-rounded-padded lg-event-attendees__span-i2" style={cssVars({ '--lg-event-attendees-i2-border': cssPx(`1px solid ${filter === key ? tone.color : 'var(--lg-line)'}`), '--lg-event-attendees-i2-background': cssPx(tone.bg), '--lg-event-attendees-i2-color': cssPx(tone.color) })}>
      <b className="lg-fs-base">{n}</b> {label}
    </span>
  );

  return (
    <div className="lg-mt-4">
      {confirmNode}
      <div className="lg-flex lg-items-center lg-justify-between lg-wrap lg-gap-2">
        <div className="lg-fs-base lg-fw-700 lg-text-brand">Attendees</div>
        <div className="lg-flex lg-gap-2 lg-wrap">
          <button className="lg-btn--sm" onClick={() => setAdding(true)}>+ Add people…</button>
          {access.send && <button className="lg-btn--sm" onClick={() => setSending('invitation')}>Invite &amp; request RSVP…</button>}
          {access.send && <button className="lg-btn--sm" onClick={() => setSending('notification')}>Notify attendees…</button>}
          {access.export && <button className="lg-btn--sm" onClick={doExport}>Export list</button>}
          <button className="lg-btn--sm" onClick={openLog}>Message log</button>
        </div>
      </div>

      {err && <div className="lg-err lg-mt-2" role="alert">{err}</div>}

      {/* The four RSVP states as four separate numbers. "Not invited" is a
          different thing from "invited and never answered", and an event with
          forty people on a list nobody has written to looks identical to one
          where forty people ignored the invitation unless the screen says so. */}
      {s && (
        <div className="lg-mt-2">
          {pill('accepted', 'accepted', s.accepted, RSVP_TONE.accepted)}
          {pill('declined', 'declined', s.declined, RSVP_TONE.declined)}
          {pill('tentative', 'tentative', s.tentative, RSVP_TONE.tentative)}
          {pill('invited', 'awaiting a reply', s.awaiting, RSVP_TONE.invited)}
          {pill('not_invited', 'not yet invited', s.notInvited, RSVP_TONE.not_invited)}
          <div className="lg-fs-md lg-text-muted lg-mt-1">
            {s.expected} expected{s.guests ? ` (including ${s.guests} guest${s.guests === 1 ? '' : 's'})` : ''}
            {s.capacity != null ? ` of ${s.capacity} places` : ''}
            {s.overCapacity && <b className="lg-text-danger"> — over capacity</b>}
            {s.noContactDetails > 0 && <span> · {s.noContactDetails} with no email or phone on file</span>}
            {filter && <> · <a href="#" onClick={(e) => { e.preventDefault(); setFilter(''); }}>show everyone</a></>}
          </div>
        </div>
      )}

      <div className="lg-mt-2 lg-event-attendees__box-bordered-rounded">
        {busy && !attendees.length && <div className="lg-p-4 lg-empty">Loading…</div>}
        {!busy && !attendees.length && !err && <div className="lg-p-4 lg-empty">Nobody on the list yet. Add stakeholders, residents or a guest speaker.</div>}
        {shown.map((a) => {
          const tone = RSVP_TONE[a.rsvpStatus] || RSVP_TONE.not_invited;
          return (
            <div key={a.id} className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-event-attendees__box-rule-top-padded">
              <div className="lg-flex-1 lg-event-attendees__div-i3">
                <div className="lg-fw-600">
                  {a.name || <span className="lg-empty">(unnamed)</span>}
                  <span className="lg-ml-2 lg-text-muted lg-inline-block lg-fs-xs lg-mr-1 lg-mb-1 lg-fw-600 lg-event-attendees__text-bg-grey-50-3-rounded">{KIND_LABEL[a.kind] || a.kind}</span>
                  {a.role !== 'attendee' && <span className="lg-inline-block lg-fs-xs lg-mr-1 lg-mb-1 lg-fw-600 lg-event-attendees__text-bg-grey-50-22-rounded">{a.role}</span>}
                </div>
                <div className="lg-fs-md lg-text-muted">
                  {a.organisation || '—'}{a.position ? ` · ${a.position}` : ''}
                </div>
                <div className="lg-fs-sm lg-text-muted">
                  {a.email || 'no email'}{a.phone ? ` · ${a.phone}` : ''}
                  {a.unsubscribed && <b className="lg-text-danger"> · unsubscribed</b>}
                  {a.recordErased && <span> · resident record erased</span>}
                </div>
                {a.rsvpNote && <div className="lg-fs-sm lg-text-muted lg-italic">“{a.rsvpNote}”</div>}
              </div>
              <div className="lg-text-right lg-event-attendees__div-i4">
                <span className="lg-inline-block lg-fs-xs lg-text-brand lg-mr-1 lg-mb-1 lg-fw-600 lg-event-attendees__text-bg-page-rounded lg-event-attendees__span-i5" style={cssVars({ '--lg-event-attendees-i5-background': cssPx(tone.bg), '--lg-event-attendees-i5-color': cssPx(tone.color) })}>{tone.label}</span>
                {a.rsvpGuests > 0 && <span className="lg-inline-block lg-fs-xs lg-text-brand lg-mr-1 lg-mb-1 lg-fw-600 lg-event-attendees__text-bg-page-rounded">+{a.rsvpGuests} guest{a.rsvpGuests === 1 ? '' : 's'}</span>}
                <div className="lg-fs-sm lg-text-muted">
                  {a.rsvpAt ? `${a.rsvpSource === 'link' ? 'by link' : 'recorded by staff'} ${fmtDate(a.rsvpAt)}` : (a.invitedAt ? `invited ${fmtDate(a.invitedAt)}` : '')}
                </div>
              </div>
              {/* Somebody always phones. Staff can record any response by hand. */}
              <div className="lg-flex lg-gap-1">
                <button className="lg-btn--sm" aria-label={`Record that ${a.name} accepted`} title="Record that they accepted" onClick={() => setRsvp(a, 'accepted')}><span aria-hidden="true">✓</span></button>
                <button className="lg-btn--sm" aria-label={`Record that ${a.name} declined`} title="Record that they declined" onClick={() => setRsvp(a, 'declined')}><span aria-hidden="true">✗</span></button>
                <button className="lg-btn--sm lg-text-danger" title="Remove from the list" onClick={() => remove(a)}>Remove</button>
              </div>
            </div>
          );
        })}
      </div>

      {adding && <AddAttendeeDialog eventId={eventId} onClose={() => setAdding(false)}
        onAdded={(m) => { setAdding(false); onFlash(m); load(); }} />}
      {sending && <SendDialog eventId={eventId} kind={sending} attendees={attendees}
        onClose={() => setSending(null)} onSent={(m) => { setSending(null); onFlash(m); load(); }} />}
      {showLog && <MessageLog rows={log} count={logCount} onClose={() => setShowLog(false)} />}
    </div>
  );
}

// ============================================================================
//  Add people — the three kinds, in one dialog
// ============================================================================
function AddAttendeeDialog({ eventId, onClose, onAdded }:
  { eventId: string; onClose: () => void; onAdded: (msg: string) => void }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<any>({ contacts: [], residents: [], organisations: [] });
  const [picked, setPicked] = useState<{ contacts: string[]; residents: string[]; organisations: string[] }>({ contacts: [], residents: [], organisations: [] });
  const [guest, setGuest] = useState<any>({ name: '', email: '', phone: '', organisation: '', role: 'guest' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) { setRes({ contacts: [], residents: [], organisations: [] }); return; }
    // DELIBERATE: a debounced typeahead over people to invite.
    const t = setTimeout(() => { api.commAttendeeSearch(q.trim(), eventId).then(setRes).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [q, eventId]);

  const toggle = (bucket: 'contacts' | 'residents' | 'organisations', id: string) =>
    setPicked((p) => ({ ...p, [bucket]: p[bucket].includes(id) ? p[bucket].filter((x) => x !== id) : [...p[bucket], id] }));

  const total = picked.contacts.length + picked.residents.length + picked.organisations.length + (guest.name.trim() ? 1 : 0);

  async function save() {
    setBusy(true); setErr(null);
    try {
      const r = await api.commAddAttendees(eventId, {
        contactIds: picked.contacts, customerIds: picked.residents, organisationIds: picked.organisations,
        people: guest.name.trim() ? [guest] : [],
      });
      const viaOrgs = (r.fromOrganisations || []).filter((x: any) => x.people > 0)
        .map((x: any) => `${x.people} from ${x.organisation}`).join(', ');
      onAdded(`${r.added} added${r.alreadyThere ? `, ${r.alreadyThere} already on the list` : ''}${viaOrgs ? ` (${viaOrgs})` : ''}.`);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  const row = (bucket: 'contacts' | 'residents' | 'organisations', id: string, title: string, sub: string, disabled?: boolean) => (
    <label key={`${bucket}:${id}`} htmlFor={`att-${bucket}-${id}`}
      className={`lg-flex lg-gap-2 lg-items-start lg-event-attendees__label-rule-top-padded ${(disabled) ? 'lg-event-attendees__label-i6--v1a' : 'lg-event-attendees__label-i6--v1b'}`}>
      <input id={`att-${bucket}-${id}`} type="checkbox" disabled={disabled}
        checked={picked[bucket].includes(id)} onChange={() => toggle(bucket, id)} className="lg-mt-1" />
      <span>
        <span className="lg-fw-600 lg-fs-md">{title}</span>
        <span className="lg-block lg-fs-sm lg-text-muted">{sub}{disabled ? ' · already on the list' : ''}</span>
      </span>
    </label>
  );

  return (
    <Drawer title="Add people to this event" width={560} onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {/* LEFT DEAD DELIBERATELY: its own label is the reason. With nobody
            ticked it reads plain "Add", and with people ticked it counts them —
            so the word and the number say together what it is waiting for. What
            is missing is a TICK in the list below, not a field to type in. */}
        <button className="lg-btn" title="Tick at least one person below, or type a guest name." disabled={busy || !total} onClick={save}>{busy ? 'Adding…' : `Add ${total || ''}`.trim()}</button>
      </>}>
      {err && <div className="lg-banner lg-text-danger lg-event-attendees__box-bg-danger-wash" role="alert">{err}</div>}

      <label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor="att-search">Search stakeholders, residents and organisations</label>
      <input id="att-search" className="lg-input" value={q} onChange={(e) => setQ(e.target.value)}
        placeholder="Name, email, or organisation…" />

      {!!res.contacts?.length && <>
        <div className="lg-mb-0 lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced">Community register</div>
        {res.contacts.map((c: any) => row('contacts', c.id, c.name, [c.organisation, c.email].filter(Boolean).join(' · ') || '—', c.onList))}
      </>}
      {!!res.residents?.length && <>
        <div className="lg-mb-0 lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced">Residents</div>
        {res.residents.map((c: any) => row('residents', c.id, c.name, [c.organisation, c.email].filter(Boolean).join(' · ') || '—', c.onList))}
      </>}
      {!!res.organisations?.length && <>
        <div className="lg-mb-0 lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced">Organisations <span className="lg-fw-400 lg-text-muted">(adds their people)</span></div>
        {res.organisations.map((o: any) => row('organisations', o.id, o.name,
          o.contactCount ? `${o.contactCount} contact(s) will be added` : (o.email ? 'no named contacts — the office will be invited' : 'no contacts and no email address')))}
      </>}
      {q.trim().length >= 2 && !res.contacts?.length && !res.residents?.length && !res.organisations?.length &&
        <div className="lg-p-3 lg-empty">Nothing found. Add them as a guest below.</div>}

      {/* The third kind. A guest speaker or a visiting MP is never on the
          register, and an attendee list that cannot hold them is a list the
          person running the event keeps somewhere else instead. */}
      <div className="lg-mt-4 lg-p-4 lg-mb-4 lg-event-attendees__box-bg-grey-25-bordered">
        <div className="lg-fs-md lg-fw-700 lg-event-attendees__box-blue-750">Or add a guest who isn’t in the system</div>
        <div className="lg-fs-sm lg-text-muted lg-mb-1">Kept on this event only — it does not create a record in the community register.</div>
        <label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor="guest-name">Name</label>
        <input id="guest-name" className="lg-input" value={guest.name} onChange={(e) => setGuest({ ...guest, name: e.target.value })} placeholder="e.g. Dr Helena Marsh" />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor="guest-email">Email</label>
            <input id="guest-email" className="lg-input" value={guest.email} onChange={(e) => setGuest({ ...guest, email: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor="guest-phone">Phone</label>
            <input id="guest-phone" className="lg-input" value={guest.phone} onChange={(e) => setGuest({ ...guest, phone: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-2"><label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor="guest-org">Organisation</label>
            <input id="guest-org" className="lg-input" value={guest.organisation} onChange={(e) => setGuest({ ...guest, organisation: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor="guest-role">Attending as</label>
            <select id="guest-role" className="lg-input" value={guest.role} onChange={(e) => setGuest({ ...guest, role: e.target.value })}>
              {['attendee', 'speaker', 'guest', 'staff', 'observer'].map((r) => <option key={r} value={r}>{r}</option>)}
            </select></div>
        </div>
      </div>
    </Drawer>
  );
}

// ============================================================================
//  Send — one dialog for invitations and for attendee notifications
// ============================================================================
function SendDialog({ eventId, kind, attendees, onClose, onSent }:
  { eventId: string; kind: 'invitation' | 'notification'; attendees: any[]; onClose: () => void; onSent: (m: string) => void }) {
  const isInvite = kind === 'invitation';
  const [subject, setSubject] = useState('');
  const form = useDialogForm();
  const [message, setMessage] = useState('');
  const [channel, setChannel] = useState('email');
  const [scope, setScope] = useState<'all' | 'status' | 'picked'>('all');
  const [statuses, setStatuses] = useState<string[]>(isInvite ? ['not_invited'] : ['accepted']);
  const [picked, setPicked] = useState<string[]>([]);
  const [includeLink, setIncludeLink] = useState(isInvite);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const target = scope === 'picked' ? attendees.filter((a) => picked.includes(a.id))
    : scope === 'status' ? attendees.filter((a) => statuses.includes(a.rsvpStatus))
      : attendees;
  // Shown BEFORE the send, in the same terms the result will report them —
  // there is no un-send, and "it went to four people" when you meant forty is
  // always a mis-set audience.
  const reachable = target.filter((a) => a.kind === 'resident'
    || (channel === 'email' ? a.email && !a.unsubscribed && a.consentEmail !== false
      : a.phone && !a.unsubscribed && a.consentSms !== false));

  async function send() {
    setBusy(true); setErr(null);
    const dto: any = {
      subject: subject.trim() || undefined, message, channel,
      attendeeIds: scope === 'picked' ? picked : undefined,
      rsvpStatuses: scope === 'status' ? statuses : undefined,
    };
    try {
      const r = isInvite
        ? await api.commInvite(eventId, { ...dto, requestRsvp: includeLink })
        : await api.commNotifyAttendees(eventId, { ...dto, includeRsvpLink: includeLink });
      onSent(`${r.queued} message(s) queued${r.skipped ? `, ${r.skipped} skipped (no address, no consent, or unsubscribed) — see the message log` : ''}.`);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  /* NOT A CHIP either, for the same reason: a multi-select toggle for choosing
     which responses to write to. It fills with the brand colour when it is ON,
     which is a control's pressed state, not a status's meaning. */
  const statusChip = (k: string) => (
    <span key={k} onClick={() => setStatuses((s) => s.includes(k) ? s.filter((x) => x !== k) : [...s, k])}
      className={`lg-pointer lg-mr-2 lg-mb-2 lg-inline-block lg-fs-md lg-fw-600 lg-event-attendees__text-rounded-padded lg-event-attendees__span-i7 ${(statuses.includes(k)) ? 'lg-event-attendees__span-i7--v1a' : 'lg-event-attendees__span-i7--v1b'}`} style={cssVars({ '--lg-event-attendees-i7-border': cssPx(`1px solid ${statuses.includes(k) ? PURPLE : 'var(--lg-line)'}`) })}>
      {RSVP_TONE[k].label}
    </span>
  );

  return (
    <Drawer title={isInvite ? 'Send invitations' : 'Notify attendees'} width={560} onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {/* `!reachable.length` stays and is not a required field: the button's
            own label reads "Send to 0", and what it is waiting for is somebody
            with an address to send to — chosen above, or on the people
            themselves. Subject and Message are the form's job now. */}
        {form.whyDisabled}
        <button {...form.saveButton(send, { busy: busy || !reachable.length })} className="lg-btn">
          {busy ? 'Sending…' : `Send to ${reachable.length}`}
        </button>
      </>}>
      {err && <div className="lg-banner lg-text-danger lg-event-attendees__box-bg-danger-wash" role="alert">{err}</div>}
      {form.banner}

      <label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor="send-who">Who</label>
      <select id="send-who" className="lg-input" value={scope} onChange={(e) => setScope(e.target.value as any)}>
        <option value="all">Everyone on the list ({attendees.length})</option>
        <option value="status">By response…</option>
        <option value="picked">Choose individually…</option>
      </select>
      {scope === 'status' && <div>{Object.keys(RSVP_TONE).map(statusChip)}</div>}
      {scope === 'picked' && (
        <div className="lg-event-attendees__box-max-h190-bordered">
          {attendees.map((a) => (
            <label key={a.id} htmlFor={`pick-${a.id}`} className="lg-flex lg-gap-2 lg-items-center lg-event-attendees__label-rule-bottom-padded">
              <input id={`pick-${a.id}`} type="checkbox" checked={picked.includes(a.id)}
                onChange={() => setPicked((p) => p.includes(a.id) ? p.filter((x) => x !== a.id) : [...p, a.id])} />
              <span className="lg-fs-md">{a.name}<span className="lg-text-muted">{a.organisation ? ` · ${a.organisation}` : ''}</span></span>
            </label>
          ))}
        </div>
      )}

      <label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor="send-channel">How</label>
      <select id="send-channel" className="lg-input" value={channel} onChange={(e) => setChannel(e.target.value)}>
        <option value="email">Email</option>
        <option value="sms">SMS</option>
      </select>

      {/* Subject and Message are required on a NOTIFICATION and optional on an
          INVITATION, because an invitation already carries the event's own
          details. require() is called from inside the branch that needs it, so on
          an invitation the form declares nothing and the labels keep saying
          "(optional)" — the marker and the press agree either way. */}
      <label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor={isInvite ? 'send-subject' : form.id('subject')}>Subject{isInvite ? ' (optional)' : <RequiredMark />}</label>
      <input {...(isInvite ? { id: 'send-subject' } : form.require('subject', 'Subject', subject))} className="lg-input" value={subject} onChange={(e) => setSubject(e.target.value)}
        placeholder={isInvite ? 'Invitation: (the event title)' : 'e.g. Change of venue'} />
      <label className="lg-block lg-fs-md lg-fw-600 lg-event-attendees__label-blue-750-spaced" htmlFor={isInvite ? 'send-message' : form.id('message')}>Message{isInvite ? ' (optional — the event details are always included)' : <RequiredMark />}</label>
      <textarea {...(isInvite ? { id: 'send-message' } : form.require('message', 'Message', message))} className="lg-input lg-event-attendees__textarea-min-h96" value={message} onChange={(e) => setMessage(e.target.value)} />

      <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-event-attendees__label-spaced">
        <input type="checkbox" checked={includeLink} onChange={(e) => setIncludeLink(e.target.checked)} />
        Include each person’s RSVP link
      </label>
      <div className="lg-fs-sm lg-text-muted">
        Each recipient gets their own one-use link that needs no login — an invitee is usually
        somebody with no council app account. Removing them from the list stops their link working.
      </div>

      <div className="lg-mt-4 lg-p-4 lg-mb-4 lg-event-attendees__box-bg-grey-25-bordered">
        <div className="lg-fs-md lg-event-attendees__box-blue-750">
          <b>{reachable.length}</b> of {target.length} selected can be reached by {channel === 'sms' ? 'SMS' : 'email'}.
          {target.length !== reachable.length && <> The other {target.length - reachable.length} will be recorded as
            skipped, with the reason, so you can follow them up.</>}
        </div>
      </div>
    </Drawer>
  );
}

// ============================================================================
//  The send log — who was contacted, where, and what happened
// ============================================================================
function MessageLog({ rows, count, onClose }: { rows: any[]; count: RegisterSize; onClose: () => void }) {
  return (
    <Drawer title="Messages sent about this event" width={620} onClose={onClose}
      footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      {/* `filters="none"`: this log is a list of cards in a drawer, not a grid, so
          the wording about the column filters below would be advice about a control
          that is not on the screen. The numbers and the way out are the same
          sentence as on every other capped list in the product. */}
      <CappedRegisterNotice shown={rows.length} count={count} noun="messages" filters="none"
        advice={<>Anything that failed, or that had nowhere to go, is listed first, so what is missing from this page is the successful sends rather than the work. To confirm one particular person was reached, open them from the attendee list above and read their own communications timeline.</>} />
      {!rows.length && <div className="lg-p-3 lg-empty">Nothing has been sent about this event yet.</div>}
      {rows.map((r) => (
        <div key={r.id} className="lg-event-attendees__box-rule-bottom-padded">
          <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
            <b className="lg-fs-md">{r.attendee || '(removed)'}</b>
            <span className="lg-inline-block lg-fs-xs lg-text-brand lg-mr-1 lg-mb-1 lg-fw-600 lg-event-attendees__text-bg-page-rounded lg-event-attendees__span-i8" style={cssVars({ '--lg-event-attendees-i8-background': cssPx(r.status === 'sent' ? 'var(--lg-grey-50-5)' : r.status === 'skipped' ? 'var(--lg-amber-50)' : r.status === 'failed' ? 'var(--lg-danger-wash)' : 'var(--lg-page)'), '--lg-event-attendees-i8-color': cssPx(r.status === 'sent' ? 'var(--lg-green-750-6)' : r.status === 'skipped' ? 'var(--lg-amber-700-3)' : r.status === 'failed' ? 'var(--lg-danger)' : MUT) })}>{r.status}</span>
            <span className="lg-inline-block lg-fs-xs lg-text-brand lg-mr-1 lg-mb-1 lg-fw-600 lg-event-attendees__text-bg-page-rounded">{r.purpose}</span>
            <span className="lg-fs-sm lg-text-muted">{r.channel}</span>
          </div>
          <div className="lg-fs-md lg-text-muted">{r.subject}</div>
          <div className="lg-fs-sm lg-text-muted">
            {r.toAddress ? `to ${r.toAddress}` : ''}
            {r.skipReason ? ` — ${r.skipReason}` : ''}
            {r.error ? ` — ${r.error}` : ''}
            {r.sentAt ? ` · ${fmtDateTime(r.sentAt)}` : ''}
          </div>
        </div>
      ))}
    </Drawer>
  );
}
