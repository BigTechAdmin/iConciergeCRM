import { useEffect, useState } from 'react';
import { StaffMobileModules } from './StaffMobile';
import { api, ModulePlacementMap, ModuleSwitchOverview, ModuleSwitchRow } from './api';
import { useFlash, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { refreshEnabledModules } from './ModuleSwitches';
import './styles/screens/batch4.css';

/**
 * ADMINISTRATION, MODULES: what this council runs, in its own app and in its
 * residents' app.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS SCREEN DRAWS NOTHING OF ITS OWN
 *
 * Every label, every description, every "this covers" list and every warning on
 * this page comes from the API. There is no module list in this file. That is
 * deliberate: the resident-app switches were built with a list here and a list
 * in the app and a list in the API, and the project now carries a test suite
 * whose entire job is to catch somebody adding a key to two of the three. This
 * screen cannot drift from the server because it has nothing to drift from.
 *
 * ---------------------------------------------------------------------------
 * WHY THE WARNING IS NOT COMPUTED HERE EITHER
 *
 * Switching a module off switches off everything that cannot work without it,
 * and the honest version of that is a list of names shown BEFORE anything is
 * saved. The list changes as other switches change — what Financials takes with
 * it depends on whether Rates is already off — so it has to be recomputed on
 * every press. It is recomputed by the SERVER, on the pending state, through a
 * preview call that writes nothing. A warning worked out by a different piece
 * of code than the rule it warns about is a warning that will one day be wrong,
 * and the one time it is wrong is the time somebody is relying on it.
 *
 * ---------------------------------------------------------------------------
 * WHAT SWITCHING OFF ACTUALLY DOES
 *
 * Nothing is deleted. The records stay, the module stops being offered, and its
 * routes stop answering — for the staff app in the auth guard, for the resident
 * app in the portal service. Switching it back on returns everything. The page
 * says this, because an administrator who thinks a switch might destroy a
 * register will not touch it, and one who thinks it only hides a menu will
 * switch something off mid-morning and wonder why the counter has stopped.
 */
export function ModulesSettings() {
  const [staff, setStaff] = useState<Record<string, boolean>>({});
  const [resident, setResident] = useState<Record<string, boolean>>({});
  const [placement, setPlacement] = useState<ModulePlacementMap>({});
  const [view, setView] = useState<ModuleSwitchOverview | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** The row whose switch-off is waiting to be confirmed, as "side:key". */
  const [confirming, setConfirming] = useState<string | null>(null);
  /* A refusal about ONE module's placement, shown on that module's row.
     The page-level `err` sits at the top, and the resident list is fourteen
     cards long: an administrator who unticks the second box on the last card
     would be told, several screens above where they are looking, which is the
     same as not being told. */
  const [placeErr, setPlaceErr] = useState<{ key: string; message: string } | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');

  const load = () => api.moduleSwitches()
    .then((v) => {
      setView(v);
      // Seed the pending maps from what is stored, so a save of an untouched
      // screen writes back exactly what it read rather than a map rebuilt from
      // whatever happens to be on.
      const m = (rows: ModuleSwitchRow[]) => Object.fromEntries(rows.filter((r) => !r.alwaysOn).map((r) => [r.key, r.switchedOn]));
      setStaff(m(v.staff)); setResident(m(v.resident));
      setPlacement({
        ...Object.fromEntries(v.resident.filter((r) => !r.alwaysOn).map((r) => [r.key, { ...r.placement }])),
        /* AND THE PLACEMENT-ONLY CARDS, seeded from the same answer. They are
           not modules and carry no switch: all they have is a home-screen
           decision, so they are in this map and not in `resident`. */
        ...Object.fromEntries((v.extras || []).map((x) => [x.key, { ...x.placement }])),
      });
      setDirty(false); setErr(null);
    })
    .catch((e) => setErr(String(e.message || e)));

  useEffect(() => { load(); }, []);

  /** Apply one change and ask the server what the result would look like. */
  async function apply(side: 'staff' | 'resident', key: string, next: boolean) {
    const s = side === 'staff' ? { ...staff, [key]: next } : staff;
    const r = side === 'resident' ? { ...resident, [key]: next } : resident;
    setStaff(s); setResident(r); setDirty(true); setConfirming(null);
    try { setView(await api.previewModuleSwitches(s, r, placement)); setErr(null); } catch (e: any) { setErr(String(e.message || e)); }
  }

  /* ---- WHERE A RESIDENT MODULE APPEARS --------------------------------------
     A council wants the three or four things a resident does every month on the
     home screen, and the ones they do once in the menu where they do not push
     the common ones below the fold. It is presentation and nothing else: a
     module left off the home screen is still fully usable from the menu, its
     notifications still arrive and its deep links still open.

     UNTICKING THE LAST ONE IS REFUSED, in words. A module in neither place
     cannot be reached, which looks exactly like being switched off except that
     the switch still says On — and "off" is a decision with a warning attached
     that says what it costs. Being quietly unreachable is that decision without
     the warning. */
  async function setPlace(key: string, place: 'home' | 'menu', next: boolean) {
    const cur = placement[key] || { home: true, menu: true };
    const other = place === 'home' ? 'menu' : 'home';
    if (!next && !cur[other]) {
      setPlaceErr({
        key,
        message: 'A module shown in neither place cannot be reached at all. Leave it in one of them, or switch the module off, '
          + 'which says what that costs.',
      });
      return;
    }
    const p = { ...placement, [key]: { ...cur, [place]: next } };
    setPlacement(p); setDirty(true); setErr(null); setPlaceErr(null);
    try { setView(await api.previewModuleSwitches(staff, resident, p)); } catch (e: any) { setErr(String(e.message || e)); }
  }

  function press(row: ModuleSwitchRow) {
    if (row.alwaysOn) return;
    if (!row.switchedOn) { apply(row.side, row.key, true); return; }
    // Switching OFF. Confirm first whenever something else goes with it; a
    // confirmation on a switch that costs nothing is a dialog people learn to
    // press through without reading, which is how the ones that matter stop
    // working.
    if (row.alsoOff.length) { setConfirming(`${row.side}:${row.key}`); return; }
    apply(row.side, row.key, false);
  }

  async function save() {
    setBusy(true);
    try {
      const v = await api.updateModuleSwitches(staff, resident, placement);
      setView(v); setDirty(false); setErr(null);
      // The administrator's own menu is drawn from these switches, so it is
      // re-read here rather than waiting for the next sign-in: somebody who has
      // just switched a module off should watch it leave their own menu.
      void refreshEnabledModules();
      const off = [...v.staff, ...v.resident].filter((r) => !r.on).length;
      setFlash(off
        ? `Saved. ${off} module${off === 1 ? ' is' : 's are'} switched off for this council.`
        : 'Saved. Every module is switched on for this council.');
    } catch (e: any) { setFlash(String(e.message || e), 'fail'); } finally { setBusy(false); }
  }

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Modules')} />
      <div className="lg-fs-md lg-modules-settings__panel">
        Choose what this council runs, and where each part of the resident app appears. Switching a module off removes it
        from the menu and stops its screens answering, for everyone. Nothing is deleted, and switching it back on returns
        everything exactly as it was.
      </div>
      {flashRegion}

      <div className="lg-p-4 lg-modules-settings__box">
        {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
        {!view ? <div className="lg-text-muted">{err ? 'Not loaded.' : 'Loading…'}</div> : (
          <>
            <Section
              title="The staff app"
              sub="What officers can open. A module switched off here is also unavailable to residents wherever they rely on it."
              rows={view.staff} confirming={confirming} onPress={press}
              onConfirm={(r) => apply(r.side, r.key, false)} onCancel={() => setConfirming(null)}
            />
            <Section
              title="The resident app"
              sub="What residents are offered, and where. These can be switched off on their own, so a council can run a module at the counter without putting it in front of residents yet."
              rows={view.resident} confirming={confirming} onPress={press} onPlace={setPlace} placing={placement}
              placeErr={placeErr}
              onConfirm={(r) => apply(r.side, r.key, false)} onCancel={() => setConfirming(null)}
            />
            {(view.extras || []).length > 0 && (
              <div className="lg-mt-5">
                <div className="lg-fw-700 lg-text-brand lg-mb-1">
                  On the home screen, but not a module
                </div>
                <div className="lg-fs-md lg-text-muted lg-mb-2 lg-modules-settings__box-2">
                  These are parts of the resident&rsquo;s home screen rather than modules of their own. Hiding one
                  switches nothing off and closes no door: it decides what the home screen leads with.
                </div>
                {(view.extras || []).map((x) => (
                  <div key={x.key} className="lg-mb-2 lg-modules-settings__card">
                    <div className="lg-flex lg-items-baseline lg-justify-between lg-gap-3">
                      <div className="lg-fw-600 lg-fs-base">{x.label}</div>
                      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
                        <input type="checkbox"
                          checked={(placement[x.key] || x.placement).home !== false}
                          onChange={(e) => {
                            setPlacement((p) => ({
                              ...p,
                              [x.key]: { menu: true, home: e.target.checked },
                            }));
                            setDirty(true);
                          }} />
                        On the home screen
                      </label>
                    </div>
                    <div className="lg-fs-md lg-text-muted lg-mt-1 lg-modules-settings__box-2">{x.blurb}</div>
                  </div>
                ))}
              </div>
            )}
            <div className="lg-flex lg-items-center lg-justify-end lg-gap-3 lg-mt-4">
              {dirty && <span className="lg-fs-md lg-text-muted">Not saved yet. Nothing changes for anybody until you save.</span>}
              {dirty && <button type="button" className="lg-btn--ghost" onClick={load}>Discard changes</button>}
              {/* NOT disabled when nothing has changed. A button that goes dead
                  without saying why is the product refusing to explain itself,
                  and saving an unchanged screen costs nothing and confirms what
                  is stored, which is a reasonable thing to want. */}
              <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save modules'}</button>
            </div>
          </>
        )}
      </div>
      {/* Build 53 (Changes v16): the staff mobile view's own switches. */}
      <StaffMobileModules />
    </div>
  );
}

function Section({ title, sub, rows, confirming, onPress, onConfirm, onCancel, onPlace, placing, placeErr }: {
  title: string; sub: string; rows: ModuleSwitchRow[]; confirming: string | null;
  onPress: (r: ModuleSwitchRow) => void; onConfirm: (r: ModuleSwitchRow) => void; onCancel: () => void;
  onPlace?: (key: string, place: 'home' | 'menu', next: boolean) => void;
  placing?: ModulePlacementMap;
  placeErr?: { key: string; message: string } | null;
}) {
  return (
    <div className="lg-mb-6">
      <div className="lg-fw-700 lg-text-brand lg-mb-1">{title}</div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">{sub}</div>
      {rows.map((r) => (
        <Row key={r.key} row={r} confirming={confirming} onPress={onPress} onConfirm={onConfirm}
          onCancel={onCancel} onPlace={onPlace} placing={placing && placing[r.key]}
          placeErr={placeErr && placeErr.key === r.key ? placeErr.message : null} />
      ))}
    </div>
  );
}

function Row({ row, confirming, onPress, onConfirm, onCancel, onPlace, placing, placeErr }: {
  row: ModuleSwitchRow; confirming: string | null;
  onPress: (r: ModuleSwitchRow) => void; onConfirm: (r: ModuleSwitchRow) => void; onCancel: () => void;
  onPlace?: (key: string, place: 'home' | 'menu', next: boolean) => void;
  /* What the administrator has just pressed, which arrives a round trip before
     the server's preview of it. A tick box drawn only from the preview looks
     dead for the length of that round trip, and a control that does not move
     when you press it gets pressed again. */
  placing?: { home: boolean; menu: boolean };
  /** A refusal about THIS row's placement, said where the tick boxes are. */
  placeErr?: string | null;
}) {
  const isConfirming = confirming === `${row.side}:${row.key}`;
  /* THREE STATES, NOT TWO, and the third is the one worth drawing carefully:
     a module whose own switch is on but which is off because something it needs
     is off. Drawn as plain "Off" it would look like somebody switched it off and
     send an administrator hunting for the switch that did it. It says which
     module is holding it, by name. */
  const heldOff = row.switchedOn && !row.on;
  const bg = row.on ? 'var(--lg-white)' : 'var(--lg-grey-50-3)';
  return (
    <div className="lg-mb-2 lg-modules-settings__row-card lg-modules-settings__div-i1" style={cssVars({ '--lg-modules-settings-i1-background': cssPx(bg) })}>
      <div className="lg-flex lg-items-start lg-justify-between lg-gap-4 lg-modules-settings__row-box">
        <div className="lg-modules-settings__div-i2">
          <div className="lg-fw-600 lg-text-ink">
            {row.label}
            {/* The name on the resident's own phone, when it is not this one.
                Without it an administrator switching off "Have Your Say" cannot
                tell which of fourteen tiles is about to go. */}
            {!!row.shownAs && (
              <span className="lg-fw-400 lg-fs-md lg-text-muted lg-ml-2">
                residents see “{row.shownAs}”
              </span>
            )}
          </div>
          <div className="lg-fs-md lg-text-muted lg-mt-1">{row.blurb}</div>
          {!!row.covers.length && (
            <div className="lg-fs-sm lg-text-muted lg-mt-1">
              Covers: {row.covers.join(', ')}
            </div>
          )}
          {heldOff && (
            <div className="lg-fs-md lg-mt-2 lg-modules-settings__row-box-2">
              Off, because {row.offBecause.join(' and ')} {row.offBecause.length === 1 ? 'is' : 'are'} off.
              Switch {row.offBecause.length === 1 ? 'that' : 'those'} back on first.
            </div>
          )}
          {row.alwaysOn && (
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              Always on. Everything else is attached to it.
            </div>
          )}
          {/* ---- WHERE IT APPEARS -----------------------------------------
              Only on the resident side, and only when the module is actually
              on: offering a layout choice for something nobody can reach would
              be two controls arguing about the same screen. */}
          {!!onPlace && !row.alwaysOn && row.on && (
            <div className="lg-flex lg-items-center lg-gap-4 lg-wrap lg-mt-2">
              <span className="lg-fs-sm lg-text-muted">Show it:</span>
              {(['home', 'menu'] as const).map((place) => (
                <label key={place} className="lg-inline-flex lg-items-center lg-gap-2 lg-fs-md lg-text-ink lg-pointer lg-modules-settings__row-label">
                  <input
                    type="checkbox"
                    checked={(placing || row.placement)[place]}
                    onChange={(e) => onPlace(row.key, place, e.target.checked)}
                  />
                  {place === 'home' ? 'On the home screen' : 'In the menu'}
                </label>
              ))}
            </div>
          )}
          {!!placeErr && (
            <div role="alert" className="lg-fs-md lg-mt-2 lg-modules-settings__row-box-3">
              {placeErr}
            </div>
          )}
          {row.unreachable && (
            <div className="lg-fs-md lg-mt-2 lg-modules-settings__row-box-2">
              On, but in neither place, so no resident can reach it. Put it back on the home screen or in the menu,
              or switch it off.
            </div>
          )}
        </div>
        <button type="button" onClick={() => onPress(row)} disabled={row.alwaysOn || heldOff}
          title={row.alwaysOn ? 'This one cannot be switched off'
            : heldOff ? 'Switch on what it needs first'
              : row.switchedOn ? 'On — press to switch off' : 'Off — press to switch on'}
          className={`lg-fw-700 lg-fs-md lg-modules-settings__row-button lg-modules-settings__button-i3 ${((row.alwaysOn || heldOff)) ? 'lg-modules-settings__button-i3--v1a' : 'lg-modules-settings__button-i3--v1b'} ${(row.on) ? 'lg-modules-settings__button-i3--v2a' : 'lg-modules-settings__button-i3--v2b'}`}>
          {row.alwaysOn ? 'Always on' : row.on ? 'On' : 'Off'}
        </button>
      </div>

      {/* ---- THE WARNING ---------------------------------------------------
          Named, counted, and shown before anything is saved. The list is the
          server's, computed on the switches as they stand right now, so it
          already accounts for anything else switched off on this screen but not
          yet saved. */}
      {isConfirming && (
        <div role="alert" className="lg-modules-settings__row-panel">
          <div className="lg-fw-700 lg-fs-md lg-modules-settings__row-box-4">
            {row.alsoOff.length === 1
              ? `Switching ${row.label} off also switches off 1 other module`
              : `Switching ${row.label} off also switches off ${row.alsoOff.length} other modules`}
          </div>
          <div className="lg-fs-md lg-mt-2 lg-modules-settings__row-box-4">
            {row.alsoOff.join(', ')}.
          </div>
          <div className="lg-fs-md lg-mt-2 lg-modules-settings__row-box-4">
            They cannot work without it. Nothing is deleted, and switching {row.label} back on returns all of them.
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-3">
            <button type="button" className="lg-btn lg-fs-md lg-modules-settings__row-button-2" onClick={() => onConfirm(row)}>
              Switch off {row.label} and those {row.alsoOff.length}
            </button>
            <button type="button" className="lg-btn--ghost lg-fs-md lg-modules-settings__row-button-2" onClick={onCancel}>
              Leave it on
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
