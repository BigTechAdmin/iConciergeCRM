import React, { useEffect, useState } from 'react';
import { lcNav, lowcode, lcQuery, NavItem } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useConfirm } from './Dialog';
import './styles/screens/batch4.css';
/* =============================================================================
 * NavigationDesigner — where a council composes its own menus.
 *
 * It began as a way to place published forms and lists into the STAFF sidebar.
 * Since migration 0294 it also composes the RESIDENT app's menu and home
 * screen, which is what migration 0129 said meta.nav_item was for and what
 * never got wired up. That is most of the point of this screen now, so the
 * shape of it is worth stating.
 *
 * A RESIDENT ENTRY CAN DO TWO DIFFERENT THINGS, and they are not the same job:
 *
 *   ADD something. A form the council published, or a web link. It appears in
 *   the resident's menu, and on their home screen too if the box is ticked.
 *   Before this, a published form could only ever be reached two taps down
 *   inside "Council Forms".
 *
 *   CHANGE something already in the app. "Opens → a part of the resident app"
 *   points the entry at a built-in module ('rates', 'appointments'), and the
 *   label, sub-line, section and order typed here replace the ones compiled
 *   into the app. This is the one that means a council can rename "Concierge"
 *   without a new build of the app — which on the web PWA is an export and a
 *   repackage, and in an App Store build is a resubmission and a review.
 *
 * A LIST CANNOT GO IN THE RESIDENT MENU, and the screen says so where somebody
 * would otherwise try it, rather than leaving them to meet a refusal on Save.
 * A list is a query over the whole council's records and there is no way to
 * narrow one to the resident reading it, so every resident would see everybody
 * else's. The server refuses it too, and so does a CHECK constraint in the
 * database — see the long note on LowcodeNavService.save.
 * ===========================================================================*/


const blank: NavItem = { section: 'Custom Menu', label: '', targetType: 'screen', targetKey: '', sortOrder: 100, isActive: true, audience: 'staff', showOnHome: false, subLabel: '' };

const AUDIENCE_LABEL: Record<string, string> = {
  staff: 'Staff — the office sidebar',
  resident: 'Residents — the app',
  both: 'Staff and residents',
};

/** The sections the resident app already draws, offered so a council's entry
 *  lands beside the tiles it belongs with rather than in a section of one. A
 *  council may still type anything: a new name makes a new heading. */
const RESIDENT_SECTIONS = ['My Services', 'My Bookings', 'My Details'];

export function NavigationDesigner({ canEdit }: { canEdit: boolean }) {
  const [items, setItems] = useState<NavItem[]>([]);
  const [screens, setScreens] = useState<any[]>([]);
  const [queries, setQueries] = useState<any[]>([]);
  const [modules, setModules] = useState<Array<{ key: string; label: string }>>([]);
  const [edit, setEdit] = useState<NavItem | null>(null);
  /* This was one state carrying both outcomes, coloured and given its role by
     a `kind` flag. That is the shape the whole sweep is about, so it is two
     states and two regions now: whatever is set last cannot silently take the
     other one's colour, and the red one is always an alert. */
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  const fail = (e: any) => { setMsg(null); setErr(e?.message || String(e)); };

  const load = () => lcNav.list().then((r) => { setItems(r); setErr(null); }).catch(fail);
  useEffect(() => {
    load();
    // These fill the "which form / which list / which part of the app does this
    // item open" pickers. They were swallowed, so a refused or failed load left
    // the pickers empty and the administrator was told nothing — it simply
    // looked as though the council had published nothing at all.
    lowcode.screens().then((s) => setScreens(s.filter((x: any) => x.publishedVersion))).catch(fail);
    lcQuery.list().then((q) => setQueries(q.filter((x: any) => x.publishedVersion))).catch(fail);
    // From the server's own catalogue rather than a copy typed in here: it is
    // the list the save is validated against, so a second copy could only ever
    // disagree with it.
    lcNav.residentModules().then(setModules).catch(fail);
  }, []);

  const save = async () => {
    if (!edit) return;
    try { await lcNav.save(edit); setEdit(null); setErr(null); setMsg('Saved.'); load(); }
    catch (e: any) { fail(e); }
  };
  /* The delete had no catch: a refused removal reloaded the list, the item came
     straight back and nothing was said, so it read as the button not working.
     It was also a browser confirm, which cannot be described to a screen reader
     and cannot say what the removal costs — and for a 'module' entry it costs
     something worth naming, because the app goes back to its own wording. */
  const del = async (it: NavItem) => {
    if (!it.id) return;
    const yes = await confirm.ask({
      title: `Remove “${it.label}” from the menu?`,
      consequence: (it.audience || 'staff') === 'staff'
        ? 'It disappears from the office sidebar. Whatever it opened is untouched — the form or list itself stays published.'
        : 'It disappears from the residents’ app the next time they open it. Whatever it opened is untouched.'
          + (it.targetType === 'module'
            ? '\n\nThis entry was renaming a part of the app, so that part goes back to the wording and the position the app ships with.'
            : ''),
      confirmLabel: 'Remove the menu item',
      danger: true,
    });
    if (yes === null) return;
    try { await lcNav.remove(it.id); setErr(null); setMsg('Menu item removed.'); }
    catch (e: any) { fail(e); }
    load();
  };

  /* Grouped by WHO SEES IT first and by section second. The two menus are two
     different artefacts and an administrator is always working on one of them;
     a single list ordered by section put a resident home tile between two
     sidebar entries. */
  const groups: Array<{ audience: string; items: NavItem[] }> = ['staff', 'both', 'resident']
    .map((a) => ({ audience: a, items: items.filter((it) => (it.audience || 'staff') === a) }))
    .filter((g) => g.items.length > 0);

  const audience = edit?.audience || 'staff';
  const forResidents = audience !== 'staff';

  /* ---- The screen heading -------------------------------------------------
     The top heading here was an <h2> and there was no <h1> on the screen at
     all. a11y.ts mirrors `main h1` into the document title and returns early
     when there is none, so opening Navigation left the browser tab naming the
     previous screen. WCAG 2.4.2 (Page Titled), Level A. The shared title bar
     now carries the heading, so the row below holds only its button. */
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Navigation')} />
      <div className="lg-fs-md lg-navigation-designer__panel">
        Menu entries for the office sidebar and for the residents’ app. A resident entry can add one of your published
        forms, add a web link, or rename and move a part of the app residents already have — all of it without a new
        version of the app being installed.
      </div>
      <div className="lg-p-6">
      <div className="lg-flex lg-justify-end lg-items-center lg-mb-4">
        {canEdit && <button type="button" className="lg-navigation-designer__button-i2" onClick={() => setEdit({ ...blank })}>+ Add menu item</button>}
      </div>
      {msg && <div className="lg-banner" role="status">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}

      {edit && (
        <div className="lg-p-4 lg-mb-4 lg-navigation-designer__card">
          <div className="lg-grid lg-gap-3 lg-navigation-designer__div-i1">
            <label>Who sees it
              <select className="lg-fs-md lg-w-full lg-navigation-designer__select" value={audience}
                onChange={(e) => {
                  const a = e.target.value as NavItem['audience'];
                  /* A list cannot go to residents and a part of the app cannot
                     go to staff, so changing the audience clears a target that
                     has just become impossible, rather than leaving it to be
                     refused on Save with no sign of which field was at fault. */
                  const impossible = (a !== 'staff' && edit.targetType === 'query')
                    || (a === 'staff' && edit.targetType === 'module');
                  setEdit({
                    ...edit, audience: a,
                    targetType: impossible ? 'screen' : edit.targetType,
                    targetKey: impossible ? '' : edit.targetKey,
                    section: a !== 'staff' && edit.section === blank.section ? 'My Services' : edit.section,
                  });
                }}>
                {Object.entries(AUDIENCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label>Label
              <input className="lg-fs-md lg-w-full lg-navigation-designer__select" value={edit.label} onChange={(e) => setEdit({ ...edit, label: e.target.value })} />
              {edit.targetType === 'module' && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-navigation-designer__text">This replaces the wording the app ships with.</div>}
            </label>

            <label>Opens
              <select className="lg-fs-md lg-w-full lg-navigation-designer__select" value={edit.targetType}
                onChange={(e) => setEdit({ ...edit, targetType: e.target.value as any, targetKey: '' })}>
                <option value="screen">A form</option>
                {/* Offered only for a staff menu, with the reason said below
                    rather than left as a mysteriously missing option. */}
                {!forResidents && <option value="query">A list</option>}
                <option value="url">A web link</option>
                {forResidents && <option value="module">A part of the resident app</option>}
              </select>
              {forResidents && (
                <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-navigation-designer__text">
                  A list is not offered here. A list runs over the whole council’s records and cannot be narrowed to the
                  resident reading it, so every resident would see everybody else’s. A form is fine — it collects rather
                  than discloses — and the app already shows each resident their own requests, bookings, permits and rates.
                </div>
              )}
            </label>

            {edit.targetType === 'screen' && (
              <label>Form
                <select className="lg-fs-md lg-w-full lg-navigation-designer__select" value={edit.targetKey || ''} onChange={(e) => setEdit({ ...edit, targetKey: e.target.value })}>
                  <option value="">Choose…</option>
                  {/* For a resident entry, only the forms a resident is allowed
                      to open. meta.screen.resident_facing exists because the
                      portal once served every published screen, including the
                      dashboards an administrator built for staff (migration
                      0283), and a menu entry is a second door onto the same
                      renderer. The server re-checks; this stops a council
                      choosing one and then wondering why it never appeared. */}
                  {screens.filter((s: any) => !forResidents || s.residentFacing).map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
                </select>
                {forResidents && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-navigation-designer__text">Only forms marked for residents in the Form Builder are listed.</div>}
              </label>
            )}
            {edit.targetType === 'query' && (
              <label>List
                <select className="lg-fs-md lg-w-full lg-navigation-designer__select" value={edit.targetKey || ''} onChange={(e) => setEdit({ ...edit, targetKey: e.target.value })}>
                  <option value="">Choose…</option>
                  {queries.map((q) => <option key={q.key} value={q.key}>{q.name}</option>)}
                </select>
              </label>
            )}
            {edit.targetType === 'url' && (
              <label>URL
                <input className="lg-fs-md lg-w-full lg-navigation-designer__select" value={edit.url || ''} onChange={(e) => setEdit({ ...edit, url: e.target.value })} placeholder="https://" />
                <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-navigation-designer__text">Opens in a new window, so the resident keeps the app behind it.</div>
              </label>
            )}
            {edit.targetType === 'module' && (
              <label>Which part
                <select className="lg-fs-md lg-w-full lg-navigation-designer__select" value={edit.targetKey || ''} onChange={(e) => setEdit({ ...edit, targetKey: e.target.value })}>
                  <option value="">Choose…</option>
                  {modules.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                </select>
                <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-navigation-designer__text">
                  Whether this part is switched on at all, and whether it shows on the home screen or only in the menu,
                  stay on Administration, Modules. An entry here cannot switch a module back on — it changes what an
                  already-available one is called, which heading it sits under and its order.
                </div>
              </label>
            )}

            <label>Section
              <input className="lg-fs-md lg-w-full lg-navigation-designer__select" value={edit.section} list={forResidents ? 'lg-resident-sections' : undefined}
                onChange={(e) => setEdit({ ...edit, section: e.target.value })} />
              <datalist id="lg-resident-sections">
                {RESIDENT_SECTIONS.map((s) => <option key={s} value={s} />)}
              </datalist>
              {forResidents && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-navigation-designer__text">The headings on the resident home screen. A new name makes a new heading.</div>}
            </label>
            <label>Order
              <input type="number" className="lg-fs-md lg-w-full lg-navigation-designer__select" value={edit.sortOrder ?? 100} onChange={(e) => setEdit({ ...edit, sortOrder: Number(e.target.value) })} />
              {forResidents && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-navigation-designer__text">Lower numbers come first within the section.</div>}
            </label>

            {forResidents && (
              <label>Line underneath (optional)
                <input className="lg-fs-md lg-w-full lg-navigation-designer__select" value={edit.subLabel || ''} onChange={(e) => setEdit({ ...edit, subLabel: e.target.value })}
                  placeholder={edit.targetType === 'module' ? 'Leave blank to keep the app’s own wording' : 'What this is for'} />
                <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-navigation-designer__text">Every tile on the resident home screen has a line under its label saying what it is for.</div>
              </label>
            )}
            {/* NOT offered for a renaming. Where a built-in part of the app
                shows — home screen, menu or both — is the placement setting on
                Administration, Modules, and that stays the only answer to the
                question. A tick here as well would be two settings that can
                disagree, with the one somebody edited last winning by accident. */}
            {forResidents && edit.targetType !== 'module' && (
              <label className="lg-flex lg-gap-2 lg-items-start lg-mt-5">
                <input type="checkbox" checked={edit.showOnHome === true} onChange={(e) => setEdit({ ...edit, showOnHome: e.target.checked })} />
                <span>
                  Also a tile on the home screen
                  <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-navigation-designer__text">The menu always carries it. The home screen is the front page, so it is a choice.</div>
                </span>
              </label>
            )}
            <label className="lg-flex lg-gap-2 lg-items-center lg-mt-5">
              <input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active (shown in the menu)
            </label>
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-3">
            <button type="button" className="lg-navigation-designer__button-i2" onClick={save}>Save</button>
            <button type="button" className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-navigation-designer__button" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </div>
      )}

      {groups.map((g) => (
        <div key={g.audience} className="lg-mb-7">
          <h2 className="lg-group-head lg-mt-0" >{AUDIENCE_LABEL[g.audience]}</h2>
          {Object.entries(g.items.reduce((acc: Record<string, NavItem[]>, it) => { (acc[it.section] ||= []).push(it); return acc; }, {})).map(([section, list]) => (
            <div key={section} className="lg-mb-4">
              <div className="lg-fw-700 lg-text-brand lg-uppercase lg-fs-sm lg-mb-2 lg-navigation-designer__text-2">{section}</div>
              <div className="lg-grid lg-gap-2 lg-navigation-designer__box">
                {list.map((it) => (
                  <div key={it.id} className="lg-flex lg-justify-between lg-items-center lg-gap-3 lg-navigation-designer__card-2">
                    <div>
                      <b>{it.label}</b> <span className="lg-text-muted lg-fs-sm">· {describe(it)}</span>
                      {it.subLabel ? <div className="lg-text-muted lg-fs-sm">{it.subLabel}</div> : null}
                    </div>
                    {canEdit && (
                      <div className="lg-flex lg-gap-2 lg-shrink-0">
                        <button type="button" className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-navigation-designer__button" onClick={() => setEdit({ ...blank, ...it })}>Edit</button>
                        <button type="button" className="lg-text-danger lg-pointer lg-fs-md lg-fw-600 lg-navigation-designer__button-2" onClick={() => del(it)}>Delete</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ))}
      {items.length === 0 && <div className="lg-text-muted">No menu items yet.</div>}
      </div>
      {confirm.node}
    </div>
  );
}

/** What this entry does, in a phrase, so the list reads rather than being
 *  decoded. "· opens screen resident_complaint" was the whole of it before. */
function describe(it: NavItem): string {
  const where = (it.audience || 'staff') === 'staff' ? '' : it.showOnHome ? ' · menu and home screen' : ' · menu only';
  const hidden = it.isActive === false ? ' · hidden' : '';
  // No "where" on a renaming: that is the placement setting on Modules.
  if (it.targetType === 'module') return `renames the app’s “${it.targetKey}”${hidden}`;
  if (it.targetType === 'url') return `opens ${it.url}${where}${hidden}`;
  if (it.targetType === 'query') return `opens the list “${it.targetKey}”${hidden}`;
  return `opens the form “${it.targetKey}”${where}${hidden}`;
}
