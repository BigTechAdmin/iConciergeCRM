import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { fmtDate, fmtDateTime, useFlash, StatusChip, type StatusTone } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm, useConfirm } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * System Configuration → Public Holidays.
 *
 * The register a pay run reads. Seed db/seed/0066_award_rules.sql pays 2.5x for
 * work on a public holiday under cl. 22 of the Local Government (State) Award,
 * so this screen's job is to let somebody answer three questions quickly:
 *
 *   • which state are these, and is it OUR state;
 *   • where did each row come from — computed from the statutes, imported,
 *     proclaimed, or typed in here;
 *   • which of them will actually be paid at the public-holiday rate.
 *
 * The last one is why the "Paid at 2.5x" column exists rather than being implied.
 * A bank holiday and a part-day holiday are real days that sit in this register
 * and are NOT paid at that rate, and a suppressed day is not paid either. Making
 * somebody infer that from a "kind" column would be the sort of thing that is
 * discovered in a pay run.
 *
 * Chrome: the standard register — one quiet band, one hairline, nothing above
 * the header row (see the header comment in ui.ts). Colour comes from the brand
 * tokens, never a brand hex; the static check in db/residentmoduletest.js holds
 * that in place.
 * ===========================================================================*/

const fmt = fmtDate;
const dayName = (d: string) => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(d + 'T00:00:00Z').getUTCDay()];

/** A quiet chip. Deliberately not chipColors(): nothing here needs colour
 *  arithmetic, and these are a few fixed meanings rather than a palette. The
 *  amber is a warning colour and not a brand tint, so it stays a literal. */
/* THE SIX TONE NAMES THIS SCREEN USED, IN THE KIT'S VOCABULARY.
 *
 * What was here was a `chip(tone)` builder returning CSS: radius 10, 11px, and
 * its own amber, its own red, its own grey and a 1px border of each — one of ten
 * near-identical copies across the records screens, and between them a third of
 * the nine ambers and nine reds the census counted. The tone NAMES were already
 * the right idea, so they are all that is left: every call site keeps whatever
 * conditional it had and the shared chip decides how it is painted.
 */
const TONE_OF: Record<string, StatusTone> = {
  brand: 'progress', plain: 'neutral', warn: 'warning', bad: 'bad', stop: 'bad',
  off: 'neutral', good: 'good',
};
const toneOf = (t: string | null | undefined): StatusTone => TONE_OF[String(t)] || 'neutral';

const SOURCE_LABEL: Record<string, string> = {
  computed: 'Computed', imported: 'Imported', proclaimed: 'Proclaimed', manual: 'Entered by hand',
};
const KIND_LABEL: Record<string, string> = {
  public: 'Public holiday', bank: 'Bank / restricted', part_day: 'Part day', regional: 'Regional',
};

export function PublicHolidays({ canEdit = true }: { canEdit?: boolean }) {
  const [data, setData] = useState<any | null>(null);
  const [year, setYear] = useState<number>(new Date().getFullYear());
  const [jurisdiction, setJurisdiction] = useState<string>('');
  const [edit, setEdit] = useState<any | null>(null);
  /* One hook per press: the add/edit drawer and the CSV import drawer are two
     forms with two different required fields, and only one is ever open. */
  const editForm = useDialogForm();
  const csvForm = useDialogForm();
  const [busy, setBusy] = useState(false);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 6-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const { ask, node: confirmNode } = useConfirm();
  /* A refused save used to be flashed into `msg`, which is the GREEN banner, so
     a recompute the server would not run read as one that had run. Failure has
     its own state and its own red region now, and the two are never the same
     variable. `loadErr` does the same for the register itself: an empty grid
     after a failed read used to look like a year with no holidays in it. */
  const [err, setErr] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [showSync, setShowSync] = useState(false);
  const [sync, setSync] = useState<any | null>(null);
  const [csv, setCsv] = useState('');

  const load = () => api.publicHolidays({ year, jurisdiction })
    .then((d: any) => { setLoadErr(null); setData(d); if (!jurisdiction) setJurisdiction(d.jurisdiction); })
    .catch((e: any) => { setData(null); setLoadErr(`The public holidays could not be loaded, so nothing below is the register. ${e?.message || ''}`.trim()); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [year, jurisdiction]);

  const flash = (m: string) => { setErr(null); setFlash(m); };
  const run = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true);
    try { const r = await fn(); flash(ok(r)); load(); return r; }
    catch (e: any) { setFlash(null); setErr(e.message || String(e)); return null; }
    finally { setBusy(false); }
  };

  const rows: any[] = data?.rows ?? [];
  const sum: any = data?.summary ?? {};
  const foreign = !!data && data.jurisdiction !== data.councilJurisdiction;
  const paid = (h: any) => h.isObserved && (h.holidayKind === 'public' || h.holidayKind === 'regional');

  const cols: GridCol[] = [
    { key: 'holidayDate', label: 'Date', width: 118,
      render: (h) => <b className={`${(h.isObserved) ? 'lg-public-holidays__b-i1--v1a' : 'lg-public-holidays__b-i1--v1b'}`}>{fmt(h.holidayDate)}</b>,
      value: (h) => h.holidayDate },
    { key: 'day', label: 'Day', width: 96,
      render: (h) => <span className="lg-text-muted">{dayName(h.holidayDate)}</span>, value: (h) => dayName(h.holidayDate) },
    { key: 'name', label: 'Holiday',
      render: (h) => (
        <div>
          <span className={`${(h.isObserved) ? 'lg-public-holidays__span-i2--v1a' : 'lg-public-holidays__span-i2--v1b'}`}>{h.name}</span>
          {h.region && <span className="lg-text-muted lg-fs-sm"> · {h.region}</span>}
          {h.note && <div className="lg-fs-sm lg-text-muted lg-mt-1">{h.note}</div>}
        </div>
      ),
      value: (h) => h.name },
    { key: 'holidayKind', label: 'Kind', width: 132,
      render: (h) => <StatusChip label={<>{KIND_LABEL[h.holidayKind] ?? h.holidayKind}{h.startsAtTime ? ` ${h.startsAtTime}` : ''}</>} tone={toneOf(h.holidayKind === 'public' ? 'plain' : 'off')} />,
      value: (h) => KIND_LABEL[h.holidayKind] ?? h.holidayKind },
    { key: 'source', label: 'Where from', width: 142,
      render: (h) => (
        <StatusChip label={h.manuallyEdited && h.source === 'computed' ? 'Edited by hand' : SOURCE_LABEL[h.source] ?? h.source} tone={toneOf(h.manuallyEdited ? 'warn' : 'brand')} />
      ),
      value: (h) => (h.manuallyEdited && h.source === 'computed' ? 'Edited by hand' : SOURCE_LABEL[h.source] ?? h.source) },
    { key: 'paid', label: 'Paid at 2.5×', width: 116,
      render: (h) => (h.isObserved
        ? <StatusChip label={paid(h) ? 'Yes' : 'No'} tone={toneOf(paid(h) ? 'brand' : 'off')} />
        : <StatusChip label="Suppressed" tone="neutral" />),
      value: (h) => (h.isObserved ? (paid(h) ? 'Yes' : 'No') : 'Suppressed') },
    { key: 'needsConfirmation', label: 'Confirm', width: 116,
      render: (h) => (h.needsConfirmation && !h.manuallyEdited
        ? <StatusChip label="Check gazette" tone="warning" />
        : <span className="lg-text-muted">—</span>),
      value: (h) => (h.needsConfirmation ? 'Check gazette' : '') },
  ];

  const actions = canEdit ? [
    { label: 'Edit', onClick: (h: any) => setEdit({ ...h }) },
    { label: 'Do not observe', hide: (h: any) => !h.isObserved,
      onClick: (h: any) => { void run(() => api.setPublicHolidayObserved(h.id, false), () => `“${h.name}” is no longer observed. The row is kept, and no recompute will bring it back.`); } },
    { label: 'Observe again', hide: (h: any) => h.isObserved,
      onClick: (h: any) => { void run(() => api.setPublicHolidayObserved(h.id, true), () => `“${h.name}” is observed again.`); } },
    { label: 'Delete', danger: true,
      onClick: async (h: any) => {
        if (await ask({
          title: `Delete the public holiday “${h.name}” on ${fmt(h.holidayDate)}?`,
          consequence: h.source === 'computed'
            ? `This one was computed from the ${h.jurisdiction} rules, so the next recompute will simply put it back. To stop observing it for good, use “Do not observe” instead.`
            : 'The day leaves the register, so a pay run stops paying the public holiday rate for it, rostering counts it as an ordinary working day, and every statutory “working days” clock counts it. Getting it back means entering it again by hand.',
          confirmLabel: 'Delete the holiday',
          danger: true,
        }) === null) return;
        void run(() => api.deletePublicHoliday(h.id), () => 'Public holiday deleted.');
      } },
  ] : [];

  const openSync = async () => {
    setShowSync(true);
    try { setSync(await api.holidaySyncSettings()); } catch { setSync(null); }
  };

  const yearOptions = (() => {
    const known = new Set<number>(((data?.years ?? []) as any[]).map((y) => y.year));
    const now = new Date().getFullYear();
    for (let y = now - 2; y <= now + 4; y++) known.add(y);
    known.add(year);
    return [...known].sort((a, b) => a - b);
  })();


  return (
    <div className="lg-app">
      {confirmNode}
      {/* 'Administration', because that is the menu group this screen lives in
          and the crumb is meant to lead back to it. It said 'System
          Configuration' — a group that is not in the sidebar and has no case in
          App.tsx's openModule, so the crumb led nowhere and the header named a
          module none of the other eight Administration screens use. */}
      <ScreenTitleBar {...moduleHeader('Administration', 'Public Holidays')} />
      <div className="lg-p-5">
        {flashRegion}
        {/* Only when no drawer is open. A drawer stays open on a refusal and
            renders the same message inside itself, where the officer is. */}
        {err && !edit && !showSync && <div className="lg-err" role="alert">{err}</div>}

        <Lead>
          Public holidays by state and territory. They are <b>computed from the statutory rules</b>, on this
          machine, with no internet — and refreshed on a schedule, so a council that installs today still has the
          right dates in four years. The payroll engine reads this register to pay the public-holiday rate under
          cl.&nbsp;22 of the Local Government (State) Award, rostering counts these days out, and every statutory
          “working days” clock uses them.
        </Lead>

        {/* Scope bar. Not a search box — the register's own filter row is this
            product's search (see the note at the top of DataGrid.tsx). These
            change what is FETCHED. */}
        <div className="lg-flex lg-wrap lg-items-center lg-gap-3 lg-mb-3">
          <label className="lg-fs-md lg-text-muted lg-fw-600">
            State or territory{' '}
            <select className="lg-input lg-public-holidays__select" value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} aria-label="State or territory">
              {((data?.jurisdictions ?? []) as any[]).map((j) => (
                <option key={j.code} value={j.code}>{j.code} — {j.name}{j.code === data?.councilJurisdiction ? ' (this council)' : ''}</option>
              ))}
            </select>
          </label>
          <label className="lg-fs-md lg-text-muted lg-fw-600">
            Year{' '}
            <select className="lg-input lg-public-holidays__select" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
              {yearOptions.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </label>
          <div className="lg-flex-1" />
          {canEdit && (
            <>
              <button className="lg-btn--ghost" onClick={openSync}>Optional sync…</button>
              <button className="lg-btn" disabled={busy} onClick={() => { void run(
                () => api.recomputePublicHolidays({ jurisdiction }),
                (r) => `${r.jurisdiction} recomputed for ${r.years[0]}–${r.years[r.years.length - 1]}: ${r.inserted} added, ${r.updated} refreshed, ${r.removed} removed, ${r.skipped} left alone because somebody had edited them.`); }}>
                {busy ? 'Working…' : 'Recompute from the rules'}
              </button>
            </>
          )}
        </div>

        {foreign && (
          <div className="lg-fs-md lg-text-ink lg-mb-3 lg-public-holidays__panel" role="status">
            You are looking at <b>{data.jurisdictionName}</b>. This council’s own jurisdiction is{' '}
            <b>{data.councilJurisdictionName}</b>, set on Council Identity, and it is {data.councilJurisdiction}’s
            holidays that a pay run here uses.
          </div>
        )}

        {/* The four numbers somebody actually wants: how many days, how many
            reach a pay run, how many a person owns, and how many are patterns
            rather than statutes. */}
        <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
          <Stat label={`Holidays in ${year}`} value={sum.total ?? 0} />
          <Stat label="Paid at the public-holiday rate" value={sum.paidAtHolidayRate ?? 0} />
          <Stat label="Entered or edited by hand" value={sum.manual ?? 0} />
          <Stat label="Need confirming against the gazette" value={sum.needsConfirmation ?? 0} tone="warn" />
        </div>

        <DataGrid gridId="public_holidays" empty={emptyState('No public holidays loaded.', 'Holidays decide due dates, rostering and whether a bin day moves. Press Recompute from the rules to build the year for the jurisdiction selected above, then add any local show day the council observes.')} columns={cols} rows={rows} actions={actions}
          createLabel={canEdit ? 'Add public holiday' : undefined}
          onCreate={canEdit ? () => setEdit({ jurisdiction, holidayKind: 'public', isObserved: true }) : undefined}
          error={loadErr}
           />

        <Lead tone="plain" className="lg-public-holidays__lead-i3">
          A row you add or edit is <b>never overwritten</b> by a later recompute, and a day you switch off stays
          off. Show days, a grand-final Friday and one-off proclamations are not computed — no rule produces
          them — so those are added here or brought in through the optional import.
        </Lead>
      </div>

      {/* ---- Add / edit ---------------------------------------------------- */}
      {edit && (
        <Drawer width={500} title={edit.id ? 'Edit public holiday' : 'Add public holiday'} onClose={() => setEdit(null)}
          footer={<>
            <button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
            {editForm.whyDisabled}
            <button {...editForm.saveButton(async () => {
              const r = await run(() => api.savePublicHoliday(edit), () => 'Public holiday saved. A recompute will not change it.');
              if (r) setEdit(null);
            }, { busy })} className="lg-btn">
              {busy ? 'Saving…' : edit.id ? 'Save' : 'Create'}
            </button>
          </>}>
          <div className="lg-drawer-body">
            {editForm.banner}
            {err && <div className="lg-err" role="alert">{err}</div>}
            {editForm.requiredLegend}
            {edit.id && edit.source === 'computed' && !edit.manuallyEdited && (
              <div className="lg-banner lg-mb-4 lg-public-holidays__box" role="status">
                This day was computed from the {edit.jurisdiction} rules. Saving a change here takes it out of the
                recompute’s reach for good — the rules will no longer maintain it.
              </div>
            )}
            <div className="lg-field">
              <label className="lg-label" htmlFor={editForm.id('name')}>Holiday name<RequiredMark /></label>
              <input {...editForm.require('name', 'Holiday name', edit.name)} className="lg-input" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Royal Launceston Show" />
            </div>
            <div className="lg-field">
              <label className="lg-label" htmlFor={editForm.id('holidayDate')}>Date<RequiredMark /></label>
              <DateInput {...editForm.require('holidayDate', 'Date', edit.holidayDate)} type="date" className="lg-input" value={(edit.holidayDate || '').slice(0, 10)} onChange={(e) => setEdit({ ...edit, holidayDate: e.target.value })} />
            </div>
            <div className="lg-field">
              <label className="lg-label">State or territory</label>
              <select className="lg-input" value={edit.jurisdiction ?? jurisdiction} onChange={(e) => setEdit({ ...edit, jurisdiction: e.target.value })}>
                {((data?.jurisdictions ?? []) as any[]).map((j) => <option key={j.code} value={j.code}>{j.code} — {j.name}</option>)}
              </select>
            </div>
            <div className="lg-field">
              <label className="lg-label">Kind</label>
              <select className="lg-input" value={edit.holidayKind ?? 'public'} onChange={(e) => setEdit({ ...edit, holidayKind: e.target.value })}>
                <option value="public">Public holiday — paid at the public-holiday rate</option>
                <option value="regional">Regional or district holiday</option>
                <option value="bank">Bank or restricted holiday — not paid at that rate</option>
                <option value="part_day">Part-day holiday — not paid at the whole-day rate</option>
              </select>
              <div className="lg-hint">Only a public holiday, or a regional one this council observes, attracts cl.&nbsp;22’s two and a half times.</div>
            </div>
            {edit.holidayKind === 'part_day' && (
              <div className="lg-field">
                <label className="lg-label">Starts at</label>
                <input type="time" className="lg-input" value={edit.startsAtTime ?? '19:00'} onChange={(e) => setEdit({ ...edit, startsAtTime: e.target.value })} />
              </div>
            )}
            <div className="lg-field">
              <label className="lg-label">Region or district</label>
              <input className="lg-input" value={edit.region ?? ''} onChange={(e) => setEdit({ ...edit, region: e.target.value })} placeholder="Leave blank for the whole state" />
            </div>
            <div className="lg-field">
              <label className="lg-label">Note</label>
              <input className="lg-input" value={edit.note ?? ''} onChange={(e) => setEdit({ ...edit, note: e.target.value })} placeholder="e.g. Gazetted 14 March" />
            </div>
            <div className="lg-field">
              <label className="lg-label lg-flex lg-items-center lg-gap-2" >
                <input type="checkbox" checked={edit.isObserved !== false} onChange={(e) => setEdit({ ...edit, isObserved: e.target.checked })} />
                This council observes this day
              </label>
            </div>
          </div>
        </Drawer>
      )}

      {/* ---- The optional sync -------------------------------------------- */}
      {showSync && (
        <Drawer width={580} title="Optional holiday sync" onClose={() => setShowSync(false)}
          footer={<>
            <button className="lg-btn--ghost" onClick={() => setShowSync(false)}>Close</button>
            {csvForm.whyDisabled}
            <button {...csvForm.saveButton(() => { void run(() => api.importPublicHolidayCsv(csv),
              (r) => `${r.created} proclaimed holiday(s) added, ${r.skipped} already there, ${r.ignored} already covered by the computed rules.`); }, { busy })} className="lg-btn">
              Import the pasted file
            </button>
          </>}>
          <div className="lg-drawer-body">
            {err && <div className="lg-err" role="alert">{err}</div>}
            <Lead>
              Everything in the register is computed from the statutes and needs none of this. What no rule can
              produce is the <b>proclaimed</b> days — show days, a grand-final Friday, a one-off such as the
              National Day of Mourning in September 2022. This brings those in.
              <br /><br />
              It never overwrites a computed or a hand-entered row, and a regional day arrives <b>switched off</b>,
              so somebody decides whether this council observes it before it can reach a pay run.
            </Lead>

            <h2 className="lg-group-head">From a file — works with no internet</h2>
            <div className="lg-fs-sm lg-text-muted lg-mb-2">
              Paste the “Australian Public Holidays Combined Dataset” CSV from data.gov.au. Download it on any
              machine with a browser and carry it across; nothing here needs this server to be online.
            </div>
            {csvForm.banner}
            <textarea {...csvForm.require('csv', 'The pasted CSV', csv)} className="lg-input lg-fs-sm lg-public-holidays__textarea"
              aria-label="The pasted holidays CSV"
              value={csv} onChange={(e) => setCsv(e.target.value)}
              placeholder={'Date,Holiday Name,Information,More Information,Jurisdiction\n20260812,Royal Queensland Show,Brisbane area only,,qld'} />

            <h2 className="lg-group-head">Or fetch it — off by default</h2>
            {sync ? (
              <>
                <div className="lg-field">
                  <label className="lg-label lg-flex lg-items-center lg-gap-2" >
                    <input type="checkbox" checked={!!sync.syncEnabled} onChange={(e) => setSync({ ...sync, syncEnabled: e.target.checked })} />
                    Let this server download the dataset
                  </label>
                  <div className="lg-hint">Leave this off unless the council has internet access and wants it used. A failed download changes nothing.</div>
                </div>
                <div className="lg-field">
                  <label className="lg-label">Address</label>
                  <input className="lg-input" value={sync.sourceUrl ?? ''} onChange={(e) => setSync({ ...sync, sourceUrl: e.target.value })} />
                </div>
                {sync.lastResult && (
                  <div className="lg-fs-sm lg-text-muted lg-mb-3">
                    Last run {fmtDateTime(sync.lastRunAt)}: {sync.lastResult}
                  </div>
                )}
                <div className="lg-flex lg-gap-2">
                  <button className="lg-btn--ghost" disabled={busy}
                    onClick={() => { void run(async () => setSync(await api.saveHolidaySyncSettings(sync)), () => 'Sync settings saved.'); }}>Save</button>
                  {/* LEFT DEAD DELIBERATELY: `!sync.syncEnabled` is the tick box a
                      few lines above this one, switched off, and that box is the
                      visible statement of why nothing can be fetched. It is not a
                      field with a value to supply. */}
                  <button className="lg-btn--ghost" title="Switch the public holiday sync on first." disabled={busy || !sync.syncEnabled}
                    onClick={() => { void run(() => api.runHolidaySync(), (r) => (r.ok ? `${r.created} added, ${r.skipped} already there.` : r.reason)); }}>Fetch now</button>
                </div>
              </>
            ) : <div className="lg-fs-md lg-text-muted">Loading…</div>}
          </div>
        </Drawer>
      )}
    </div>
  );
}

function Stat({ label, value, tone = 'plain' }: { label: string; value: number; tone?: 'plain' | 'warn' }) {
  return (
    <div>
      <div className={`lg-fs-2xl lg-fw-700 ${(tone === 'warn' && value > 0) ? 'lg-public-holidays__div-i4--v1a' : 'lg-public-holidays__div-i4--v1b'}`}>{value}</div>
      <div className="lg-fs-sm lg-text-muted">{label}</div>
    </div>
  );
}
