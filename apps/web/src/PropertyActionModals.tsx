import { useEffect, useState } from 'react';
import { Drawer } from './Drawer';
import { api } from './api';
import { StatusChip, type StatusTone } from './ui';
import { useDialogForm, RequiredMark, useConfirm } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';
import { BookingForm as WasteBookingDrawer } from './WasteWorkspace';

// Shared modal shell for the property action-menu panels.
/* Build 38 (Changes for Claude version 8): one form position across the product. These panels
   opened as a centred box of their own; they now open through the shared Drawer. */
function Panel({ title, subtitle, onClose, wide, children, footer }: { title: string; subtitle?: string; onClose: () => void; wide?: boolean; children: any; footer?: any }) {
  return <Drawer title={title} subtitle={subtitle} width={wide ? 900 : 620} onClose={onClose} footer={footer}>{children}</Drawer>;
}

// =================================================================== DANGEROUS DOG
export function DangerousDogPanel({ propertyId, address, startNew, onClose }: { propertyId: string; address?: string; startNew?: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [edit, setEdit] = useState<any | null>(startNew ? { propertyId, isDangerous: true } : null);
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const load = () => api.dangerousDogs(propertyId).then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [propertyId]);
  async function del(d: any) {
    if (await ask({
      title: `Delete the record for "${d.dogName || 'this dog'}"?`,
      consequence: 'The declaration is removed from this property altogether, including the breed, microchip and registration details and the declaration type. Nothing warns a ranger or an officer about the dog afterwards, and the record cannot be recovered. To end a declaration while keeping the history, open it and revoke it instead.',
      confirmLabel: 'Delete the record',
      danger: true,
    }) === null) return;
    try { await api.deleteDangerousDog(d.id); load(); } catch (e: any) { setErr(e.message || String(e)); }
  }
  /* A DOG DECLARATION is a scale of danger, not a status, so the tone is named:
     dangerous is the red it already was, menacing the amber, restricted the
     waiting tone (it was a fourth brown found nowhere else in the product). */
  const DECL: Record<string, StatusTone> = { dangerous: 'bad', menacing: 'warning', restricted: 'waiting' };
  return (
    <Panel title="Dangerous dogs" subtitle={address} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Close</button><button className="lg-btn" onClick={() => setEdit({ propertyId, isDangerous: true })}>+ Add a dangerous dog</button></>}>
      {confirmNode}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? (
        <div className="lg-text-muted lg-italic lg-property-action-modals__dangerous-dog-panel-box">No dangerous dogs recorded at this property.</div>
      ) : (
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Dog</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Breed</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Microchip</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Reg. tag</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Declaration</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell"></th></tr></thead>
          <tbody>{rows.map((d) => (
            <tr key={d.id} className={`${(d.status === 'revoked') ? 'lg-property-action-modals__tr-i2--v1a' : 'lg-property-action-modals__tr-i2--v1b'}`}>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell"><b>{d.dogName || '—'}</b>{d.colour ? <div className="lg-text-muted lg-fs-xs">{d.colour}</div> : null}{!d.isDangerous && <div className="lg-fs-xs lg-property-action-modals__dangerous-dog-panel-tone">Declared: no dangerous dog</div>}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell">{d.breed || '—'}</td>
              <td className="lg-fs-sm lg-property-action-modals__dangerous-dog-panel-td-cell-2">{d.microchipNumber || '—'}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell">{d.registrationTag || '—'}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell">{d.isDangerous ? <StatusChip label={d.declarationType} tone={DECL[d.declarationType] || DECL.dangerous} /> : <StatusChip label="none" tone="good" />}{d.status === 'revoked' && <StatusChip label="revoked" tone="neutral" className="lg-ml-1" />}</td>
              <td className="lg-text-right lg-nowrap lg-property-action-modals__dangerous-dog-panel-td-cell"><button className="lg-btn--sm" onClick={() => setEdit(d)}>View / edit</button> <button className="lg-btn--sm lg-text-danger" onClick={() => del(d)}>Delete</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {edit && <DogForm dog={edit.id ? edit : { propertyId, isDangerous: true }} address={address} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </Panel>
  );
}
function DogForm({ dog, address, onClose, onSaved }: { dog: any; address?: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ ...dog });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setF((s: any) => ({ ...s, [k]: v }));
  async function save() { setBusy(true); setErr(null); try { await api.saveDangerousDog(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); setBusy(false); } }
  return (
    <Panel title={dog.id ? 'Dangerous dog' : 'Add a dangerous dog'} subtitle={address} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Close</button><button className="lg-btn" disabled={busy} onClick={save}>{dog.id ? 'Save' : 'Create'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-block lg-property-action-modals__dog-form-lbl-label">Is there a dangerous dog at this property?</label>
      <div className="lg-flex lg-gap-0 lg-property-action-modals__dog-form-box">
        <button className={`lg-flex-1 lg-pointer lg-fw-700 lg-property-action-modals__dog-form-btn ${(f.isDangerous !== false) ? 'lg-property-action-modals__button-i3--v1a' : 'lg-property-action-modals__button-i3--v1b'}`} onClick={() => set('isDangerous', true)}>Yes</button>
        <button className={`lg-flex-1 lg-pointer lg-fw-700 lg-property-action-modals__dog-form-btn ${(f.isDangerous === false) ? 'lg-property-action-modals__button-i4--v1a' : 'lg-property-action-modals__button-i4--v1b'}`} onClick={() => set('isDangerous', false)}>No</button>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-property-action-modals__dog-form-lbl-label">Dog name</label><input className="lg-input" value={f.dogName || ''} onChange={(e) => set('dogName', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-block lg-property-action-modals__dog-form-lbl-label">Breed</label><input className="lg-input" value={f.breed || ''} onChange={(e) => set('breed', e.target.value)} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-property-action-modals__dog-form-lbl-label">Colour</label><input className="lg-input" value={f.colour || ''} onChange={(e) => set('colour', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-block lg-property-action-modals__dog-form-lbl-label">Declaration type</label><select className="lg-input" value={f.declarationType || 'dangerous'} onChange={(e) => set('declarationType', e.target.value)}><option value="dangerous">Dangerous</option><option value="menacing">Menacing</option><option value="restricted">Restricted breed</option></select></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-property-action-modals__dog-form-lbl-label">Microchip number</label><input className="lg-input" value={f.microchipNumber || ''} onChange={(e) => set('microchipNumber', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-block lg-property-action-modals__dog-form-lbl-label">Registration tag</label><input className="lg-input" value={f.registrationTag || ''} onChange={(e) => set('registrationTag', e.target.value)} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-property-action-modals__dog-form-w-170"><label className="lg-block lg-property-action-modals__dog-form-lbl-label">Declared date</label><DateInput type="date" className="lg-input" value={(f.declaredDate || '').slice(0, 10)} onChange={(e) => set('declaredDate', e.target.value)} /></div>
        {dog.id && <div className="lg-property-action-modals__dog-form-w-150"><label className="lg-block lg-property-action-modals__dog-form-lbl-label">Status</label><select className="lg-input" value={f.status || 'active'} onChange={(e) => set('status', e.target.value)}><option value="active">Active</option><option value="revoked">Revoked</option></select></div>}
      </div>
      <label className="lg-block lg-property-action-modals__dog-form-lbl-label">Notes</label>
      <textarea className="lg-input lg-property-action-modals__dog-form-textarea" value={f.notes || ''} onChange={(e) => set('notes', e.target.value)} />
    </Panel>
  );
}

// =================================================================== SERVICE REQUESTS
/* All four of these are statusTone's own words, so nothing is named here any
 * more; the four colour pairs this file had chosen are gone. */
export function PropertySRPanel({ propertyId, address, onClose }: { propertyId: string; address?: string; onClose: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.srList({ propertyId }).then(setRows).catch((e) => setErr(String(e.message || e))); }, [propertyId]);
  return (
    <Panel title="Service requests" subtitle={address} onClose={onClose} wide footer={<button className="lg-btn" onClick={onClose}>Close</button>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? (
        <div className="lg-text-muted lg-italic lg-property-action-modals__dangerous-dog-panel-box">No service requests recorded against this property.</div>
      ) : (
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Ref</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Type</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Logged</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Status</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td className="lg-fs-sm lg-fw-700 lg-text-brand lg-property-action-modals__dangerous-dog-panel-td-cell-2">{r.reference || r.requestNumber || '—'}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell">{r.typeName || r.category || '—'}{r.description ? <div className="lg-text-muted lg-fs-xs lg-nowrap lg-property-action-modals__property-sr-panel-box" title={r.description}>{r.description}</div> : null}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell">{(r.createdAt || r.loggedDate || '').toString().slice(0, 10) || '—'}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell"><StatusChip status={r.statusKey || r.status} label={r.statusLabel || r.status || '—'} /></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
  );
}

// =================================================================== WASTE BOOKINGS
/* And these four as well. */
export function PropertyWastePanel({ propertyId, address, ownerCustomerId, onClose }: { propertyId: string; address?: string; ownerCustomerId?: string | null; onClose: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null); const [booking, setBooking] = useState(false);
  const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const load = () => api.wasteBookings({ propertyId }).then(setRows).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [propertyId]);
  return (
    <Panel title="Waste bookings" subtitle={address} onClose={onClose} wide
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Close</button><button className="lg-btn" onClick={() => setBooking(true)}>Book a waste collection</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-banner lg-property-action-modals__property-waste-panel-box" role="status">{msg}</div>}
      {!rows ? <div className="lg-text-muted">Loading…</div> : rows.length === 0 ? (
        <div className="lg-text-muted lg-italic lg-property-action-modals__dangerous-dog-panel-box">No waste bookings for this property yet.</div>
      ) : (
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Booking</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Type</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Collection date</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Customer</th><th className="lg-property-action-modals__dangerous-dog-panel-th-head-cell">Status</th></tr></thead>
          <tbody>{rows.map((b) => (
            <tr key={b.id}>
              <td className="lg-fs-sm lg-fw-700 lg-text-brand lg-property-action-modals__dangerous-dog-panel-td-cell-2">{b.bookingNumber}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell">{b.typeName || '—'}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell">{b.collectionDate ? String(b.collectionDate).slice(0, 10) : <span className="lg-text-muted">unscheduled</span>}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell">{b.customer || '—'}</td>
              <td className="lg-property-action-modals__dangerous-dog-panel-td-cell"><StatusChip status={b.status} /></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {/* THE SAME FORM AS THE WASTE MODULE (build 26, staff testing 16
          November: this one said "Where will items be placed?" was required and
          had no such question). A cut-down copy here did not ask the booking
          type's own questions, so the server refused it. The waste module's own
          form opens instead, with this property already chosen. */}
      {booking && <WasteBookingDrawer id={null} initialPropertyId={propertyId} initialPropertyName={address || undefined} initialCustomerId={ownerCustomerId || undefined}
        onClose={() => setBooking(false)} onSaved={(b: any) => { setBooking(false); setMsg(`Waste collection booked${b?.bookingNumber ? `: ${b.bookingNumber}` : ''}.`); load(); }} />}
    </Panel>
  );
}
