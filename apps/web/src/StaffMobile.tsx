import { useEffect, useState } from 'react';
import { api } from './api';
import './styles/screens/staffmobile53.css';

/* =============================================================================
 * THE STAFF MOBILE VIEW (build 53, Changes v16)
 *
 * The staff app on a phone: a home screen of what an officer does in the field,
 * each opening the staff app's own screen full width, with a bar to come back.
 * Which tiles appear is the server's answer (api/staff-mobile/me): the council's
 * Staff mobile view switches on Administration, Modules, the staff app's module
 * switches, and the officer's role. Opened at /mobile, or from the account menu.
 * ========================================================================== */
const KEY = 'lgerp:staffMobile';
export function staffMobileWanted(): boolean {
  try {
    const p = window.location.pathname.replace(/\/+$/, '');
    if (/\/mobile$/i.test(p) || new URLSearchParams(window.location.search).get('view') === 'mobile') { sessionStorage.setItem(KEY, '1'); return true; }
    return sessionStorage.getItem(KEY) === '1';
  } catch { return false; }
}
export function setStaffMobile(on: boolean) {
  try { if (on) sessionStorage.setItem(KEY, '1'); else sessionStorage.removeItem(KEY); } catch { /* private mode */ }
  try { if (!on && /\/mobile\/?$/i.test(window.location.pathname)) window.history.replaceState(null, '', window.location.pathname.replace(/\/mobile\/?$/i, '/') + window.location.search.replace(/[?&]view=mobile/, '')); } catch { /* fine */ }
}

export type MobileTile = { key: string; label: string; detail: string; icon: string; nav: string; tab: string | null };

export function StaffMobileBar({ councilName, atHome, onHome, onFullApp, onSignOut, who }: { councilName: string; atHome: boolean; onHome: () => void; onFullApp: () => void; onSignOut: () => void; who?: string | null }) {
  return (
    <header className="lg-staffm__bar" role="banner">
      {!atHome ? <button type="button" className="lg-staffm__back" onClick={onHome} aria-label="Back to the mobile home screen">‹ Home</button> : <span className="lg-staffm__who" translate="no">{who || ''}</span>}
      <span className="lg-staffm__name" translate="no">{councilName}</span>
      <details className="lg-staffm__more">
        <summary aria-label="More">⋯</summary>
        <div className="lg-staffm__menu" role="menu">
          <button type="button" role="menuitem" onClick={onFullApp}>Open the full staff app</button>
          <button type="button" role="menuitem" onClick={onSignOut}>Sign out</button>
        </div>
      </details>
    </header>
  );
}

export function StaffMobileHome({ name, onOpen }: { name?: string | null; onOpen: (t: MobileTile) => void }) {
  const [tiles, setTiles] = useState<MobileTile[] | null>(null);
  const [arranged, setArranged] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  /* Build 54 (Changes v17): each officer arranges their own tiles. Arrange,
     then drag a tile onto another's place (mouse or finger), or use the
     arrows; Done keeps the order for this officer on every device. */
  const [arranging, setArranging] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const load = () => api.staffMobileMe().then((r) => { setTiles(r.features || []); setArranged(!!r.arranged); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, []);
  const move = (from: number, to: number) => setTiles((cur) => {
    if (!cur || to < 0 || to >= cur.length || from === to) return cur;
    const next = [...cur]; const [t] = next.splice(from, 1); next.splice(to, 0, t); return next;
  });
  const overTile = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('[data-tile]')?.getAttribute('data-tile') || null;
  const done = async () => {
    setErr(null);
    try { await api.staffMobileSaveOrder((tiles || []).map((t) => t.key)); setArranging(false); setArranged(true); setMsg('Your order is kept, on this and every other device you sign in on.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  };
  const reset = async () => {
    setErr(null);
    try { await api.staffMobileResetOrder(); setArranging(false); setMsg('Back to the council\'s order.'); load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  };
  return (
    <div className="lg-staffm__home">
      <h1 className="lg-staffm__hello">{name ? `Hi ${name.split(' ')[0]}` : 'Hello'}</h1>
      <p className="lg-staffm__lead">{arranging ? 'Drag a tile to where you want it, or use the arrows. Press Done to keep the order.' : 'What would you like to do?'}</p>
      {msg && <div className="lg-ok lg-mb-2" role="status">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!tiles && !err && <p className="lg-text-muted">Loading…</p>}
      {tiles && !tiles.length && <p className="lg-staffm__none">Nothing is set up for the mobile view for your role yet. An administrator chooses what it offers on Administration, Modules, Staff mobile view.</p>}
      {tiles && tiles.length > 1 && (
        <div className="lg-staffm__arrange">
          {!arranging && <button type="button" className="lg-btn--ghost" onClick={() => { setMsg(null); setArranging(true); }}>Arrange tiles</button>}
          {arranging && <button type="button" className="lg-btn" onClick={done}>Done</button>}
          {arranging && <button type="button" className="lg-btn--ghost" onClick={() => { setArranging(false); load(); }}>Cancel</button>}
          {(arranged || arranging) && <button type="button" className="lg-btn--ghost" onClick={reset}>Use the council's order</button>}
        </div>
      )}
      <div className="lg-staffm__grid">
        {(tiles || []).map((t, i) => (
          <div key={t.key} data-tile={t.key} role={arranging ? 'group' : 'button'} aria-label={arranging ? `${t.label}, position ${i + 1}` : undefined}
            className={`lg-staffm__tile${arranging ? ' lg-staffm__tile--arranging' : ''}${dragKey === t.key ? ' lg-staffm__tile--dragging' : ''}`}
            tabIndex={arranging ? -1 : 0}
            onClick={() => { if (!arranging) onOpen(t); }}
            onKeyDown={(e) => { if (!arranging && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(t); } }}
            onPointerDown={(e) => { if (!arranging || (e.target as HTMLElement).closest('button')) return; setDragKey(t.key); try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* fine */ } }}
            onPointerMove={(e) => {
              if (!arranging || !dragKey) return;
              const over = overTile(e.clientX, e.clientY);
              if (over && over !== dragKey && tiles) move(tiles.findIndex((x) => x.key === dragKey), tiles.findIndex((x) => x.key === over));
            }}
            onPointerUp={() => setDragKey(null)} onPointerCancel={() => setDragKey(null)}>
            <span className="lg-staffm__icon" aria-hidden="true">{t.icon}</span>
            <span className="lg-staffm__label">{t.label}</span>
            {!arranging && <span className="lg-staffm__detail">{t.detail}</span>}
            {arranging && (
              <span className="lg-staffm__move">
                <button type="button" aria-label={`Move ${t.label} earlier`} disabled={i === 0} title={i === 0 ? 'Already first.' : undefined} onClick={() => move(i, i - 1)}>‹</button>
                <button type="button" aria-label={`Move ${t.label} later`} disabled={i === (tiles || []).length - 1} title={i === (tiles || []).length - 1 ? 'Already last.' : undefined} onClick={() => move(i, i + 1)}>›</button>
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Administration, Modules: which tiles the staff mobile view offers. */
export function StaffMobileModules() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [msg, setMsg] = useState<{ t: string; bad?: boolean } | null>(null);
  useEffect(() => { api.staffMobileModules().then(setRows).catch((e: any) => setMsg({ t: e?.message || String(e), bad: true })); }, []);
  /* Build 54 (Changes v17): the council's order of the tiles, here; each officer can rearrange their own. */
  const reorder = async (from: number, to: number) => {
    if (!rows || to < 0 || to >= rows.length) return;
    const next = [...rows]; const [x] = next.splice(from, 1); next.splice(to, 0, x);
    setRows(next); setMsg(null);
    try { setRows(await api.staffMobileSaveCouncil({ order: next.map((r) => r.key) })); setMsg({ t: `${x.label} moved. New officers, and officers who have not arranged their own, see this order.` }); }
    catch (e: any) { setMsg({ t: e?.message || String(e), bad: true }); }
  };
  const [drag, setDrag] = useState<number | null>(null);
  const toggle = async (key: string, on: boolean) => {
    setMsg(null);
    try { setRows(await api.staffMobileSave({ [key]: on })); setMsg({ t: on ? 'Now offered in the staff mobile view.' : 'No longer offered in the staff mobile view.' }); }
    catch (e: any) { setMsg({ t: e?.message || String(e), bad: true }); }
  };
  return (
    <section className="lg-card lg-mt-4" aria-labelledby="staffm-h">
      <h2 id="staffm-h" className="lg-fs-lg lg-text-brand lg-mt-0">Staff mobile view</h2>
      <p className="lg-fs-md lg-mt-0">The staff app laid out for a phone, for staff working in the field, at <b>/mobile</b> on the staff app's address (or from the account menu, Mobile view). Choose what its home screen offers and in which order (drag a row, or use the arrows). Each officer can also arrange their own tiles on their phone. An officer sees a tile only when it is switched on here, its module is on for the staff app above, and their role allows the screen.</p>
      {msg && <div className={msg.bad ? 'lg-err' : 'lg-banner lg-mb-3'} role={msg.bad ? 'alert' : 'status'}>{msg.t}</div>}
      {rows && (
        <table className="lg-table lg-table--plain">
          <thead><tr><th>Order</th><th>On the phone</th><th>What it is</th><th>Needs</th><th>Offered</th></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={r.key} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag != null) reorder(drag, i); setDrag(null); }} className={drag === i ? 'lg-staffm__row--drag' : undefined}>
              <td className="lg-nowrap"><span className="lg-staffm__grip" aria-hidden="true">⠿</span> {i + 1}
                <button type="button" className="lg-btn--ghost lg-btn--sm lg-ml-2" aria-label={`Move ${r.label} up`} disabled={i === 0} title={i === 0 ? 'Already first.' : undefined} onClick={() => reorder(i, i - 1)}>↑</button>
                <button type="button" className="lg-btn--ghost lg-btn--sm" aria-label={`Move ${r.label} down`} disabled={i === rows.length - 1} title={i === rows.length - 1 ? 'Already last.' : undefined} onClick={() => reorder(i, i + 1)}>↓</button></td>
              <td className="lg-fw-600">{r.label}</td>
              <td className="lg-fs-sm">{r.detail}</td>
              <td className="lg-fs-sm lg-text-muted">{[r.staffModule ? `${r.staffModule} module${r.staffModuleOn ? '' : ' (switched off)'}` : null, r.permission ? `${r.permission} permission` : 'any signed-in officer'].filter(Boolean).join(', ')}</td>
              <td><input type="checkbox" aria-label={`Offer ${r.label} in the staff mobile view`} checked={!!r.enabled} onChange={(e) => toggle(r.key, e.target.checked)} /></td>
            </tr>))}</tbody>
        </table>
      )}
    </section>
  );
}

/* =============================================================================
 * WASTE COLLECTIONS IN THE FIELD (build 54, Changes v17)
 *
 * The crew's day on a phone: the bookings to collect on a date, in route order
 * from the depot or by booking number, each with its address, what is to be
 * collected and whether it is oversized. A crew member marks one collected,
 * photographs what was (or was not) out, notes why something could not be
 * collected, and opens directions. Everything goes through the Waste Bookings
 * API, so the booking, its history and its photos are the same ones the office
 * sees; marking collected and adding notes need waste.edit, as in the office.
 * ========================================================================== */
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayLabel = (iso: string) => { const d = new Date(`${iso}T00:00:00`); return d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' }); };
export function MobileWasteRun({ canEdit }: { canEdit: boolean }) {
  const [date, setDate] = useState(() => isoDay(new Date()));
  const [route, setRoute] = useState(true);
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => {
    setRows(null); setErr(null);
    const p = route ? api.wasteNavigationPlan(date).then((r: any) => {
      /* The route holds the stops still to do; collected ones follow it. */
      return api.wasteCollections(date).then((all: any) => [...(r.stops || []), ...((all.rows || []).filter((x: any) => x.status === 'collected'))]);
    }) : api.wasteCollections(date).then((r: any) => r.rows || []);
    p.then(setRows).catch((e: any) => setErr(e?.message || String(e)));
  };
  useEffect(load, [date, route]);  // eslint-disable-line react-hooks/exhaustive-deps
  const shift = (n: number) => { const d = new Date(`${date}T00:00:00`); d.setDate(d.getDate() + n); setDate(isoDay(d)); };
  const act = async (id: string, fn: () => Promise<any>, done: string) => {
    setBusy(id); setMsg(null); setErr(null);
    try { await fn(); setMsg(done); load(); } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(null); }
  };
  const photo = (id: string, file: File | undefined) => {
    if (!file) return;
    const rd = new FileReader();
    rd.onload = () => act(id, () => api.wasteAddPhoto(id, { filename: file.name || 'photo.jpg', contentType: file.type || 'image/jpeg', dataBase64: String(rd.result), isPublic: false }), 'Photo added to the booking.');
    rd.onerror = () => setErr('That photo could not be read. Try again.');
    rd.readAsDataURL(file);
  };
  const directions = (r: any) => (r.lat != null && r.lng != null ? `https://www.google.com/maps/dir/?api=1&destination=${r.lat},${r.lng}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(r.address || '')}`);
  const todo = (rows || []).filter((r) => r.status !== 'collected').length;
  return (
    <div className="lg-staffm__page">
      <h1 className="lg-staffm__hello">Waste collections</h1>
      <div className="lg-staffm__daybar">
        <button type="button" className="lg-btn--ghost" onClick={() => shift(-1)} aria-label="The day before">‹</button>
        <span className="lg-staffm__day">{dayLabel(date)}</span>
        <button type="button" className="lg-btn--ghost" onClick={() => shift(1)} aria-label="The day after">›</button>
      </div>
      <div className="lg-staffm__seg" role="group" aria-label="Order">
        <button type="button" className={route ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={route} onClick={() => setRoute(true)}>In route order</button>
        <button type="button" className={!route ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={!route} onClick={() => setRoute(false)}>By booking</button>
      </div>
      {msg && <div className="lg-ok lg-mb-2" role="status">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!rows && !err && <p className="lg-text-muted">Loading…</p>}
      {rows && <p className="lg-staffm__lead">{rows.length ? `${todo} to collect, ${rows.length - todo} collected.` : 'No collections booked for this day.'}</p>}
      {(rows || []).map((r, i) => (
        <article key={r.id} className={`lg-staffm__job${r.status === 'collected' ? ' lg-staffm__job--done' : ''}`}>
          <div className="lg-staffm__jobhead">
            <span className="lg-staffm__seq" aria-hidden="true">{r.status === 'collected' ? '✓' : r.seq || i + 1}</span>
            <div>
              <div className="lg-staffm__addr">{r.address}</div>
              <div className="lg-fs-sm lg-text-muted">{[r.referenceNumber, r.type, r.location].filter(Boolean).join(' · ')}</div>
            </div>
          </div>
          {(r.items || r.description) && <p className="lg-staffm__items">{r.items || r.description}</p>}
          {r.oversized && <p className="lg-staffm__flag">Oversized: may need two people or a larger truck.</p>}
          {r.status === 'collected' ? <p className="lg-fs-sm lg-text-muted">Collected.</p> : (
            <div className="lg-staffm__actions">
              {canEdit && <button type="button" className="lg-btn" disabled={busy === r.id} title={busy === r.id ? 'Saving…' : undefined} onClick={() => act(r.id, () => api.wasteCollect(r.id), `${r.referenceNumber || 'The booking'} is marked collected.`)}>Mark collected</button>}
              <a className="lg-btn--ghost" href={directions(r)} target="_blank" rel="noreferrer">Directions</a>
              {canEdit && <label className="lg-btn--ghost lg-staffm__file">Photo<input type="file" accept="image/*" capture="environment" onChange={(e) => photo(r.id, e.target.files?.[0])} /></label>}
              {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setNote({ id: r.id, text: '' })}>Could not collect</button>}
            </div>
          )}
          {note && note.id === r.id && (
            <div className="lg-staffm__note">
              <label className="lg-label" htmlFor={`wn-${r.id}`}>Why it could not be collected</label>
              <textarea id={`wn-${r.id}`} className="lg-input" rows={3} value={note.text} placeholder="For example: nothing out at the kerb, or items not as booked" onChange={(e) => setNote({ id: r.id, text: e.target.value })} />
              <div className="lg-staffm__actions">
                <button type="button" className="lg-btn" disabled={note.text.trim().length < 3} title={note.text.trim().length < 3 ? 'Say why first.' : undefined}
                  onClick={() => { const t = note.text.trim(); setNote(null); act(r.id, () => api.wasteBookingComment(r.id, { body: `Could not collect: ${t}`, showCustomer: false }), 'The note is on the booking, for the office to follow up.'); }}>Save the note</button>
                <button type="button" className="lg-btn--ghost" onClick={() => setNote(null)}>Cancel</button>
              </div>
            </div>
          )}
        </article>
      ))}
    </div>
  );
}
