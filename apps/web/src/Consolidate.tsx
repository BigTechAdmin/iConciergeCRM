import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { useDialog, RequiredMark, useDialogForm } from './Dialog';
import './styles/screens/batch2.css';

/** Consolidate the selected properties' parcels into a single new parcel. */
export function Consolidate({ propertyIds, onClose, onDone }: {
  propertyIds: string[]; onClose: () => void; onDone: (msg: string) => void;
}) {
  const [items, setItems] = useState<Array<{ parcelId: string; address: string }>>([]);
  const [planNumber, setPlanNumber] = useState('');
  const form = useDialogForm();
  const [lot, setLot] = useState('1');
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();

  useEffect(() => {
    Promise.all(propertyIds.map((id) => api.property(id)))
      .then((props) => {
        const list = props.map((p) => ({ parcelId: p.parcels?.[0]?.id, address: p.address })).filter((x) => x.parcelId);
        setItems(list as any);
        if (list.length < 2) setError('Select at least two properties that each have a parcel.');
      })
      .catch((e) => setError(String(e.message || e)));
  }, [propertyIds]);

  async function submit() {
    setBusy(true); setError(null);
    try {
      const r = await api.consolidate({ parcelIds: items.map((i) => i.parcelId), planNumber, lot, address: address || undefined });
      onDone(`Consolidated ${r.supersededParcels.length} parcels into ${r.output.parcelNumber}.`);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-consolidate__outline-none" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <h2 id={titleId} className="lg-m-0 lg-consolidate__h2">Consolidate Properties</h2>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {error && <div className="lg-err" role="alert">{error}</div>}
          <label className="lg-label">Parcels being consolidated</label>
          <ul className="lg-pl-5 lg-fs-md lg-consolidate__ul">
            {items.map((i) => <li key={i.parcelId}>{i.address}</li>)}
          </ul>
          {form.banner}
          <div className="lg-field">
            <label className="lg-label" htmlFor={form.id('planNumber')}>New Deposited Plan number<RequiredMark /></label>
            <input {...form.require('planNumber', 'New Deposited Plan number', planNumber)} className="lg-input" value={planNumber} onChange={(e) => setPlanNumber(e.target.value)} placeholder="e.g. 1300001" />
          </div>
          <div className="lg-field">
            <label className="lg-label">New lot number<RequiredMark /></label>
            <input className="lg-input" value={lot} onChange={(e) => setLot(e.target.value)} />
          </div>
          <div className="lg-field">
            <label className="lg-label">Address of consolidated property</label>
            <input className="lg-input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="optional" />
          </div>
        </div>
        <div className="lg-drawer-foot">
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
          {form.whyDisabled}
          {/* `items.length < 2` stays and is not a field: a consolidation of one
              parcel is not a consolidation, and the parcels it would join are
              listed above by address. There is nothing to type. */}
          <button {...form.saveButton(submit, { busy: busy || items.length < 2 })} className="lg-btn">{busy ? 'Working…' : 'Execute consolidation'}</button>
        </div>
      </div>
    </div>
  );
}
