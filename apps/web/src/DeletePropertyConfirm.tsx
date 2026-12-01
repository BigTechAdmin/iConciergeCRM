import { useId, useState } from 'react';
import { api } from './api';
import { useDialog } from './Dialog';
import { PURPLE } from './ui';
import './styles/screens/batch2.css';

/**
 * Permanent-delete confirmation for a property. The API refuses to delete a
 * property that still has current owners/occupiers unless forced; if that
 * happens we surface the reason and offer a "Delete anyway" override.
 */
export function DeletePropertyConfirm({ id, address, onClose, onDone }: {
  id: string; address: string; onClose: () => void; onDone: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needForce, setNeedForce] = useState(false);
  // Dialog semantics for the most consequential question in the property
  // register. Before this the wording was exemplary and the keyboard behaviour
  // was not: nothing announced that a dialog had opened, focus stayed on the
  // row underneath, Tab walked out into the covered register, and Escape did
  // nothing. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();
  const bodyId = useId();

  async function del(force: boolean) {
    setBusy(true); setError(null);
    try {
      const r: any = await api.deleteProperty(id, force);
      onDone(`Deleted “${address}”${r?.parcelsRemoved ? ` and ${r.parcelsRemoved} orphaned parcel(s)` : ''}.`);
    } catch (e: any) {
      const msg = e.message || String(e);
      // the API returns a 409 with a "current links" message when not forced
      if (/current owner|current occupier|current link/i.test(msg)) setNeedForce(true);
      setError(msg);
    } finally { setBusy(false); }
  }

  return (
    <div className="lg-overlay" onClick={onClose}>
      {/* role="alertdialog", not "dialog": the whole content is a message that
          needs an answer, and that role is what makes a screen reader read the
          consequence out on open rather than waiting for the user to find it. */}
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="alertdialog" aria-modal="true"
        aria-labelledby={titleId} aria-describedby={bodyId} tabIndex={-1}
        className="lg-p-6 lg-delete-property-confirm__band" onClick={(e) => e.stopPropagation()}>
        <h2 id={titleId} className="lg-fw-700 lg-text-brand lg-fs-lg lg-delete-property-confirm__margin-0-0-sp-2">Delete this property permanently?</h2>
        <div id={bodyId} className="lg-fs-base lg-mb-3 lg-delete-property-confirm__box">
          <b>{address}</b><br />
          This removes the property and its parcels, owner/occupier links, attributes, improvements,
          valuations and documents. <b>This cannot be undone.</b> If you only want to hide it, use
          <b> Retire</b> instead.
        </div>
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4">
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
          {needForce
            ? <button className="lg-btn lg-delete-property-confirm__button-i1" disabled={busy} onClick={() => del(true)}>Delete anyway</button>
            : <button className="lg-btn lg-delete-property-confirm__button-i1" disabled={busy} onClick={() => del(false)}>{busy ? 'Deleting…' : 'Delete permanently'}</button>}
        </div>
      </div>
    </div>
  );
}
