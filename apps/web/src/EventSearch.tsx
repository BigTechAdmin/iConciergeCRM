import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { fmtDate, fmtDateTime, tokenHex, cssVars, cssPx } from './ui';
import { DataGrid, GridCol, GridAction, emptyState, EmptyStateLink } from './DataGrid';
import { Drawer } from './Drawer';
import { CommunityAccess, typeStyle, RSVP_TONE } from './EventAttendees';
import { useDialogForm, RequiredMark, useConfirm } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

/* =============================================================================
 * Event Search, and the Event Type catalogue.
 *
 * The calendar can only show a month somebody already knows to look at. This is
 * how you find "that grants briefing we ran in March", or every event still
 * waiting on RSVPs, or everything of one type across a year.
 *
 * Both screens read the council's own event-type catalogue rather than a list
 * hard-coded here. The categories used to be seven values in a CHECK
 * constraint, mirrored by a colour table in the web app — so adding an "Awards
 * Night" meant a database migration AND a front-end release. The colours now
 * come from the catalogue too.
 * ===========================================================================*/

/* The filter-cell controls are the lg-cell-ctl classes in components.css,
   where the reasons for their widths are written down. A <select> is capped
   with maxWidth so its column is sized by its heading, not its longest option. */
/** An all-day event has no time to show, so it is a plain date; anything else
 *  carries its start time. Both go through the shared formatters, which always
 *  print the year. */
const fmtWhen = (v: any, allDay?: boolean) => !v ? '—' : allDay ? fmtDate(v) : fmtDateTime(v);

const EVENT_STATUSES = ['planned', 'published', 'cancelled', 'completed'];

// ============================================================================
//  Event search
// ============================================================================
/** How many matches the server will hand back at most. Named, because the number
 *  is said out loud in the UI when a search reaches it — see the toolbar. */
const SEARCH_LIMIT = 500;

/**
 * THE COLUMN FILTER ROW IS THE SEARCH — AND HERE IT RUNS IN THE DATABASE
 * -----------------------------------------------------------------------------
 * Every register in the product is searched the same way: you type into the row
 * of boxes under the column labels. This screen is not an exception to that, and
 * two earlier attempts to make it one were both wrong.
 *
 * The first stacked TWO searches: a card with its own free-text box and a Search
 * button, and beneath it the grid's per-column filter row. Two places to type,
 * disagreeing about what they searched.
 *
 * The second deleted the filter row (`filters={false}`) and kept a band of
 * controls above the grid — a text box, a status select, a date range and a row
 * of type chips. That was defensible on the technical merits and still wrong on
 * the screen: this register looked and worked unlike every other one, which is
 * the thing staff actually notice and the thing the product owner rejected.
 *
 * What was true in that argument, and is still true, is WHY the searching cannot
 * happen in the browser:
 *
 *   - The free text runs in the DATABASE, over title, location, DESCRIPTION and
 *     the host organisation's name. Description is not a column and is not going
 *     to be one; "that grants briefing we ran in March" is found by a word in
 *     the write-up, which is this screen's entire reason to exist next to the
 *     calendar.
 *   - The result set is CAPPED at SEARCH_LIMIT. A filter cell that narrows the
 *     rows already on screen would narrow that cap — quietly searching a slice
 *     and reporting "no events match" about events that do.
 *
 * So the resolution is neither of the first two: the filter cells ARE the server
 * query. Each cell below is a `filterCell` the screen owns, wired to the search
 * request (DataGrid's `serverFiltered`), so typing in the Event cell searches
 * every event the council has ever held — description included — and the cap
 * applies to MATCHES rather than to a page that is filtered afterwards. When a
 * search does reach the cap the toolbar says so in words, because a truncated
 * list that looks complete is the one failure this design could still have.
 *
 * Everything applies as you change it — no Search button — with the text
 * debounced so a 5,000-event history is not queried once per letter.
 *
 * "Upcoming only" is the one control NOT in the header. It is not a predicate on
 * a column: it is a scope over the whole query, it moves with the clock rather
 * than with anything you typed, and the cell it would belong to (When) already
 * holds an explicit from/to pair that it would silently contradict. It sits in
 * the toolbar row as a single labelled checkbox — the same place and the same
 * shape as Property's "Show retired" — not in a second band above the grid.
 */
export function EventSearchScreen({ types, access, onOpen, onGoCalendar }:
  { types: any[]; access: CommunityAccess; onOpen: (id: string) => void; onGoCalendar?: (() => void) | null }) {
  const [q, setQ] = useState('');
  const [typeCode, setTypeCode] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [upcomingOnly, setUpcomingOnly] = useState(false);
  const [awaitingRsvp, setAwaitingRsvp] = useState(false);
  const [res, setRes] = useState<{ total: number; rows: any[] }>({ total: 0, rows: [] });
  const [busy, setBusy] = useState(false);
  /* The catch below used to empty the result set and say nothing, so a refused
     or failed search drew "No events match this search." over an event history
     that had never been read — a register telling an officer the council has
     never run the thing they are searching for. */
  const [err, setErr] = useState<string | null>(null);

  const run = () => {
    setBusy(true);
    api.commSearchEvents({
      q: q.trim() || undefined, typeCodes: typeCode ? [typeCode] : [], status: status || undefined,
      from: from || undefined, to: to || undefined,
      upcomingOnly: upcomingOnly || undefined, awaitingRsvp: awaitingRsvp || undefined,
      limit: SEARCH_LIMIT,
    }).then((r) => { setRes(r); setErr(null); })
      .catch((e: any) => { setRes({ total: 0, rows: [] }); setErr(`The event search could not be run, so nothing below is a result. ${e?.message || String(e)}`.trim()); })
      .finally(() => setBusy(false));
  };
  // Every cell applies as you change it, including the text — the whole point of
  // there being no Search button. The 300ms debounce is what makes that
  // affordable against a long event history: it is one query when you stop
  // typing, not one per letter, and it is the same shape EntityGrid already uses
  // for the metadata registers. `busy` is set immediately so the toolbar says
  // "Searching…" during the wait rather than showing a stale total as though it
  // were the answer.
  useEffect(() => {
    setBusy(true);
    const h = setTimeout(run, 300);
    return () => clearTimeout(h);
    /* eslint-disable-next-line */
  }, [q, typeCode, status, from, to, upcomingOnly, awaitingRsvp]);

  const columns: GridCol[] = [
    {
      key: 'title', label: 'Event', value: (r) => r.title,
      render: (r) => (
        <div>
          <b className={`${(r.status === 'cancelled') ? 'lg-event-search__b-i1--v1a' : ''}`}>{r.title}</b>
          <div className="lg-fs-sm lg-text-muted">{r.location || ''}{r.organisationName ? ` · ${r.organisationName}` : ''}</div>
        </div>
      ),
      // The cell that replaced the free-text card. Its placeholder names all four
      // things the SQL actually looks at, because two of them (description, the
      // host organisation) are not columns — nothing else on the screen could
      // tell you they are searched.
      filterCell: (
        <input aria-label="Search events by title, location, description or host organisation"
          placeholder="Title, location, description, host…" className="lg-filter-input lg-fs-md lg-event-search__screen-input" value={q}
          onChange={(e) => setQ(e.target.value)} />
      ),
    },
    {
      key: 'type', label: 'Type', width: 150, value: (r) => typeStyle(types, r).label,
      render: (r) => { const t = typeStyle(types, r); return <span className="lg-inline-block lg-fs-xs lg-mr-1 lg-mb-1 lg-fw-600 lg-event-search__screen-text lg-event-search__span-i2" style={cssVars({ '--lg-event-search-i2-background': cssPx(t.bg), '--lg-event-search-i2-color': cssPx(t.color) })}>{t.label}</span>; },
      // The row of type chips, collapsed into the cell under the column they were
      // always filtering. A switched-off type still appears while it is the one
      // selected, so a search you already ran does not lose its own filter.
      filterCell: (
        <select aria-label="Filter by event type" className="lg-filter-input lg-cell-ctl lg-cell-ctl--w150" value={typeCode} onChange={(e) => setTypeCode(e.target.value)}>
          <option value="">Any type</option>
          {types.filter((t) => t.isActive || String(t.code) === typeCode)
            .map((t) => <option key={t.id} value={String(t.code)}>{t.name}</option>)}
        </select>
      ),
    },
    {
      key: 'startAt', label: 'When', width: 272, value: (r) => r.startAt || '', render: (r) => fmtWhen(r.startAt, r.allDay),
      // Both ends of the range live in the one cell, separated by an en dash so
      // the pair reads as a range rather than as two unrelated dates — which is
      // what tells you which box is which without a visible label there is no
      // room for. Each still carries its own accessible name.
      filterCell: (
        <div className="lg-flex lg-items-center lg-gap-1 lg-event-search__screen-col">
          <DateInput type="date" aria-label="Events on or after this date" className="lg-filter-input lg-cell-ctl lg-cell-ctl--date" wrapClassName="lg-date-input--fill lg-event-search__dateinput-wrap-i8" value={from} onChange={(e) => setFrom(e.target.value)} />
          <span aria-hidden="true" className="lg-text-muted">–</span>
          <DateInput type="date" aria-label="Events on or before this date" className="lg-filter-input lg-cell-ctl lg-cell-ctl--date" wrapClassName="lg-date-input--fill lg-event-search__dateinput-wrap-i9" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      ),
    },
    {
      key: 'status', label: 'Status', width: 140, value: (r) => r.status, render: (r) => <span className="lg-capitalize lg-inline-block lg-fs-xs lg-text-brand lg-mr-1 lg-mb-1 lg-fw-600 lg-event-search__screen-text-2">{r.status}</span>,
      filterCell: (
        <select aria-label="Filter by event status" className="lg-filter-input lg-cell-ctl lg-cell-ctl--w150" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option>
          {EVENT_STATUSES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
        </select>
      ),
    },
    {
      key: 'rsvp', label: 'RSVPs', width: 190, value: (r) => `${r.acceptedCount} of ${r.attendeeCount}`,
      render: (r) => r.attendeeCount === 0 ? <span className="lg-empty">—</span> : (
        <span>
          <span className="lg-inline-block lg-fs-xs lg-mr-1 lg-mb-1 lg-fw-600 lg-event-search__screen-text lg-event-search__span-i3" style={cssVars({ '--lg-event-search-i3-background': cssPx(RSVP_TONE.accepted.bg), '--lg-event-search-i3-color': cssPx(RSVP_TONE.accepted.color) })}>{r.acceptedCount} yes</span>
          {r.declinedCount > 0 && <span className="lg-inline-block lg-fs-xs lg-mr-1 lg-mb-1 lg-fw-600 lg-event-search__screen-text lg-event-search__span-i4" style={cssVars({ '--lg-event-search-i4-background': cssPx(RSVP_TONE.declined.bg), '--lg-event-search-i4-color': cssPx(RSVP_TONE.declined.color) })}>{r.declinedCount} no</span>}
          {r.awaitingCount > 0 && <span className="lg-inline-block lg-fs-xs lg-mr-1 lg-mb-1 lg-fw-600 lg-event-search__screen-text lg-event-search__span-i5" style={cssVars({ '--lg-event-search-i5-background': cssPx(RSVP_TONE.invited.bg), '--lg-event-search-i5-color': cssPx(RSVP_TONE.invited.color) })}>{r.awaitingCount} awaiting</span>}
        </span>
      ),
      // Only for someone who may see the attendee list at all — without that
      // permission the server will not answer the question, so the cell is empty
      // rather than offering a filter that cannot work.
      filterCell: access.attendees ? (
        <select aria-label="Filter by RSVP progress" className="lg-filter-input lg-cell-ctl lg-cell-ctl--w190" value={awaitingRsvp ? 'awaiting' : ''}
          onChange={(e) => setAwaitingRsvp(e.target.value === 'awaiting')}>
          <option value="">Any</option>
          <option value="awaiting">Still awaiting RSVPs</option>
        </select>
      ) : undefined,
    },
    // The optional columns have no filter cell: the search endpoint cannot
    // constrain a head count, a capacity or an RSVP due date, and a box that
    // narrowed only the rows already fetched is exactly the lie this screen was
    // rebuilt to stop telling.
    { key: 'attendeeCount', label: 'On the list', defaultHidden: true, value: (r) => String(r.attendeeCount) },
    { key: 'capacity', label: 'Capacity', defaultHidden: true, value: (r) => r.capacity == null ? '' : String(r.capacity) },
    { key: 'rsvpDueDate', label: 'RSVP by', defaultHidden: true, value: (r) => r.rsvpDueDate || '', render: (r) => fmtDate(r.rsvpDueDate) },
  ];
  const actions: GridAction[] = [{ label: 'Open', onClick: (r) => onOpen(r.id) }];
  const capped = !busy && res.rows.length < res.total;

  return (
    <DataGrid gridId="community:eventsearch" columns={columns} rows={res.rows} error={err} actions={actions} serverFiltered
      onRowClick={(r) => onOpen(r.id)} empty={emptyState('No events match this search.', <>An event is something the council runs that residents attend. Clear the search to see them all, or create one with New event on the <EmptyStateLink onGo={onGoCalendar || null} label="Open the Events Calendar">Events Calendar</EmptyStateLink>.</>)}
      toolbarExtra={<>
        {/* A scope control, not a search — the same shape as Property's "Show
            retired", and in the toolbar rather than in a band of its own. */}
        <label className="lg-inline-flex lg-items-center lg-gap-2 lg-fs-md lg-text-muted lg-fw-600 lg-pointer lg-nowrap">
          <input type="checkbox" checked={upcomingOnly} onChange={(e) => setUpcomingOnly(e.target.checked)} /> Upcoming only
        </label>
        {/* The count, and — when a search reaches the cap — the fact that it did.
            The server counts every match but returns at most SEARCH_LIMIT of
            them, so without this sentence the list would look like the whole
            answer while quietly being the first 500 of it. */}
        <span role="status" className="lg-fs-md lg-text-muted">
          {busy ? 'Searching…' : `${res.total} event${res.total === 1 ? '' : 's'} found`}
          {capped ? ` — showing the first ${res.rows.length} matches. Narrow your search to see the rest.` : ''}
        </span>
      </>} />
  );
}

// ============================================================================
//  Event types — the catalogue
// ============================================================================
/* `typesError` is the catalogue's OWN load failure, handed down from the module
   shell that fetches it. Everywhere else in the module an empty catalogue only
   costs the calendar its colours, which is why that fetch swallows — but on THIS
   screen the catalogue is the register, and "No event types yet." over a refused
   read invites an officer to create types the council already has. */
export function EventTypesScreen({ types, typesError, canEdit, canDelete, onChanged, onFlash, onFail }:
  { types: any[]; typesError?: string | null; canEdit: boolean; canDelete: boolean; onChanged: () => void; onFlash: (m: string) => void; onFail: (m: string) => void }) {
  const [edit, setEdit] = useState<any | null>(null);
  const { ask, node: confirmNode } = useConfirm();

  /* A refused delete went to onFlash, which is the GREEN banner, so an event
     type still sitting in the catalogue read as deleted. */
  async function del(t: any) {
    if (await ask({
      title: `Delete the “${t.name}” event type?`,
      consequence: `The type comes out of the catalogue, so it can no longer be chosen for a new event, and its code “${t.code}” is free again. No event uses it, which is why deleting it is offered at all, so nothing on the calendar changes.\n\n`
        + 'The type cannot be recovered. It would have to be set up again with its name, colour and description if the council wants it back.',
      confirmLabel: 'Delete the event type',
      danger: true,
    }) === null) return;
    try { await api.commDeleteEventType(t.id); onFlash(`“${t.name}” deleted.`); onChanged(); }
    catch (e: any) { onFail(`“${t.name}” was not deleted. ${e?.message || String(e)}`.trim()); }
  }

  const columns: GridCol[] = [
    {
      key: 'name', label: 'Type', value: (r) => r.name,
      render: (r) => (
        <span className="lg-inline-flex lg-items-center lg-gap-2">
          <span className="lg-event-search__event-types-screen-text lg-event-search__span-i6" style={cssVars({ '--lg-event-search-i6-background': cssPx(r.colour || 'var(--lg-grey-700)') })} />
          <b>{r.name}</b>
        </span>
      ),
    },
    { key: 'code', label: 'Code', value: (r) => String(r.code) },
    { key: 'description', label: 'Description' },
    { key: 'eventCount', label: 'Events', value: (r) => String(r.eventCount) },
    { key: 'sortOrder', label: 'Order', defaultHidden: true, value: (r) => String(r.sortOrder) },
    {
      key: 'isActive', label: 'In use', value: (r) => (r.isActive ? 'Yes' : 'Switched off'),
      render: (r) => r.isActive
        ? <span className="lg-fs-sm lg-event-search__event-types-screen-text-2">in use</span>
        : <span className="lg-text-danger lg-inline-block lg-fs-xs lg-mr-1 lg-mb-1 lg-fw-600 lg-event-search__event-types-screen-text-3">switched off</span>,
    },
  ];
  const actions: GridAction[] = [
    { label: 'Open', onClick: (r) => setEdit(r) },
    { label: 'Delete', onClick: del, hide: (r: any) => !canDelete || r.eventCount > 0 },
  ];

  return (
    <div>
      {confirmNode}
      <div className="lg-p-4 lg-mb-4 lg-event-search__event-types-screen-card">
        <Lead tone="plain" className="lg-event-search__lead-i7">
          The event types your council uses. They are yours to change — a type’s <b>name</b>, colour and
          description can be edited at any time, and past events follow the change. Its <b>code</b> cannot,
          because that is what every event stores; a type already used by an event is switched off rather
          than deleted, so nothing on the calendar is left without a type.
        </Lead>
      </div>
      <DataGrid gridId="community:eventtypes" columns={columns} rows={types} error={typesError ?? null} actions={actions}
        onRowClick={(r) => setEdit(r)}
        createLabel={canEdit ? 'New event type' : undefined}
        onCreate={canEdit ? () => setEdit({ colour: tokenHex('--lg-blue-450'), sortOrder: 100, isActive: true }) : undefined}
        empty={emptyState('No event types yet.', 'A type decides what an event asks of the people attending: whether they register, whether there is a cost, what details you collect. Add the types before the first event.')} />
      {edit && <EventTypeDrawer type={edit} canEdit={canEdit} onClose={() => setEdit(null)}
        onSaved={(m) => { setEdit(null); onFlash(m); onChanged(); }} />}
    </div>
  );
}

function EventTypeDrawer({ type, canEdit, onClose, onSaved }:
  { type: any; canEdit: boolean; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>(type);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const isNew = !f.id;

  async function save() {
    setBusy(true); setErr(null);
    try {
      await api.commSaveEventType({
        id: f.id, code: f.code, name: f.name, description: f.description,
        colour: f.colour, sortOrder: f.sortOrder, isActive: f.isActive !== false,
      });
      onSaved(isNew ? `“${f.name}” added.` : `“${f.name}” saved.`);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <Drawer title={isNew ? 'New event type' : 'Event type'} width={480} onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canEdit && form.whyDisabled}
        {canEdit && <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button>}
      </>}>
      {err && <div className="lg-banner lg-text-danger lg-event-search__event-type-drawer-panel" role="alert">{err}</div>}
      <label className="lg-block lg-fs-md lg-fw-600 lg-event-search__event-type-drawer-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} disabled={!canEdit}
        onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Awards Night" />

      <label className="lg-block lg-fs-md lg-fw-600 lg-event-search__event-type-drawer-label" htmlFor="et-code">Code</label>
      <input id="et-code" className="lg-input" value={f.code || ''} disabled={!canEdit || !isNew}
        onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="derived from the name" />
      {!isNew && <div className="lg-fs-sm lg-text-muted">
        The code can’t be changed — every event of this type stores it. Rename the type instead; the new
        name shows everywhere, including on events already in the past.
      </div>}

      <label className="lg-block lg-fs-md lg-fw-600 lg-event-search__event-type-drawer-label" htmlFor="et-desc">Description</label>
      <textarea id="et-desc" className="lg-input lg-event-search__event-type-drawer-textarea" value={f.description || ''} disabled={!canEdit}
        onChange={(e) => setF({ ...f, description: e.target.value })} />

      <div className="lg-flex lg-gap-3">
        <div className="lg-event-search__event-type-drawer-col">
          <label className="lg-block lg-fs-md lg-fw-600 lg-event-search__event-type-drawer-label" htmlFor="et-colour">Calendar colour</label>
          <input id="et-colour" type="color" className="lg-input lg-p-1 lg-event-search__event-type-drawer-input" value={f.colour || tokenHex('--lg-blue-450')}
            disabled={!canEdit} onChange={(e) => setF({ ...f, colour: e.target.value })} />
        </div>
        <div className="lg-event-search__event-type-drawer-col-2">
          <label className="lg-block lg-fs-md lg-fw-600 lg-event-search__event-type-drawer-label" htmlFor="et-order">Sort order</label>
          <input id="et-order" type="number" className="lg-input" value={f.sortOrder ?? 100} disabled={!canEdit}
            onChange={(e) => setF({ ...f, sortOrder: Number(e.target.value) })} />
        </div>
      </div>

      <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-event-search__event-type-drawer-label-2">
        <input type="checkbox" checked={f.isActive !== false} disabled={!canEdit}
          onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Staff can choose this type for a new event
      </label>
      {f.eventCount > 0 && <div className="lg-fs-sm lg-text-muted">
        {f.eventCount} event(s) use this type, so it can’t be deleted. Switching it off keeps them all
        intact and stops anyone choosing it again.
      </div>}
    </Drawer>
  );
}
