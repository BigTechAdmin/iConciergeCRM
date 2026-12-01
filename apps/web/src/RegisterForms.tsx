import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { useDialog, useDialogForm, RequiredMark } from './Dialog';
import './styles/screens/batch6.css';

/* =============================================================================
 * The street and suburb forms are MODALS, and until now they were plain divs.
 *
 * Both draw a dark backdrop over the register and a panel on top of it, and
 * neither said so to anything but the eye: no role="dialog", no aria-modal, no
 * initial focus, no focus trap, no Escape and no focus restore. The practical
 * effect for a keyboard or screen-reader user was that opening "Create Street"
 * announced nothing, left focus behind on the register underneath, let Tab walk
 * straight out of the panel into content the overlay was covering, and offered
 * no way to dismiss it without a mouse. WCAG 4.1.2 (Name, Role, Value) and
 * 2.1.1 / 2.1.2 (Keyboard, No Keyboard Trap), all Level A.
 *
 * `useDialog` (see Dialog.tsx) is the one place that behaviour lives, and
 * Drawer.tsx is the reference for how to wire it: the panel takes the hook's
 * ref and key handler, the dialog role and aria-modal, and aria-labelledby
 * pointing at the panel's own heading so the dialog is named by the title the
 * user can see.
 * ===========================================================================*/

export function StreetForm({ id, onClose, onSaved, initialFull }: { id: string | null; onClose: () => void; onSaved: (m: string) => void; initialFull?: boolean; }) {
  const [name, setName] = useState('');
  const [streetTypeId, setStreetTypeId] = useState('');
  const [suburbId, setSuburbId] = useState('');
  const [types, setTypes] = useState<Array<{ id: string; name: string; abbreviation: string }>>([]);
  const [subs, setSubs] = useState<Array<{ id: string; name: string; postcode: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = useDialog(onClose);
  const form = useDialogForm();
  const titleId = useId();

  useEffect(() => {
    (async () => {
      setTypes(await api.streetTypes()); setSubs(await api.suburbsList());
      if (id) { const s = await api.getStreet(id); setName(s.name || ''); setStreetTypeId(s.streetTypeId || ''); setSuburbId(s.suburbId || ''); }
    })().catch((e) => setError(String(e.message || e)));
  }, [id]);

  async function save() {
    setBusy(true); setError(null);
    try {
      /* A street's name is part of every address on it, so renaming one rewrites
         them. Said out loud with a count: an officer who corrects a spelling and
         is told "Street updated." has no idea whether four hundred rate notices
         just changed, and that is exactly what they need to know. */
      const res: any = id ? await api.updateStreet(id, { name, streetTypeId, suburbId })
        : await api.createStreet({ name, streetTypeId, suburbId });
      const moved = Number(res?.addressesUpdated || 0);
      onSaved(id
        ? `Street updated.${moved ? ` ${moved.toLocaleString('en-AU')} ${moved === 1 ? 'address was' : 'addresses were'} rewritten to match.` : ''}`
        : 'Street created.');
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <div className={initialFull ? 'lg-content-overlay lg-overlay-content' : 'lg-overlay'} onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className={initialFull ? 'lg-drawer--full lg-register-forms__dialog' : 'lg-drawer lg-register-forms__street-drawer'} onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-register-forms__street-form-heading">{id ? 'Edit Street' : 'Create Street'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
        <div className="lg-drawer-body">
          {form.banner}
          {error && <div className="lg-err" role="alert">{error}</div>}
          {form.requiredLegend}
          <div className="lg-field"><label className="lg-label" htmlFor={form.id('name')}>Street name<RequiredMark /></label>
            <input {...form.require('name', 'Street name', name)} className="lg-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Beardy" /></div>
          <div className="lg-field"><label className="lg-label">Street type</label>
            <select className="lg-input" value={streetTypeId} onChange={(e) => setStreetTypeId(e.target.value)}>
              <option value="">— select —</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.abbreviation})</option>)}
            </select></div>
          <div className="lg-field"><label className="lg-label" htmlFor={form.id('suburbId')}>Suburb<RequiredMark /></label>
            <select {...form.require('suburbId', 'Suburb', suburbId)} className="lg-input" value={suburbId} onChange={(e) => setSuburbId(e.target.value)}>
              <option value="">— select —</option>{subs.map((s) => <option key={s.id} value={s.id}>{s.name} {s.postcode}</option>)}
            </select></div>
        </div>
        <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}
          <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : (id ? 'Save' : 'Create')}</button></div>
      </div>
    </div>
  );
}

export function SuburbForm({ id, onClose, onSaved, initialFull }: { id: string | null; onClose: () => void; onSaved: (m: string) => void; initialFull?: boolean; }) {
  const [name, setName] = useState('');
  const [postcode, setPostcode] = useState('');
  const [state, setState] = useState('NSW');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = useDialog(onClose);
  const form = useDialogForm();
  const titleId = useId();

  useEffect(() => { if (id) api.getSuburb(id).then((s) => { setName(s.name || ''); setPostcode(s.postcode || ''); setState(s.state || 'NSW'); }).catch((e) => setError(String(e.message || e))); }, [id]);

  async function save() {
    setBusy(true); setError(null);
    try {
      // Same as the street above: a suburb's name is in every address inside it.
      const res: any = id ? await api.updateSuburb(id, { name, postcode, state })
        : await api.createSuburb({ name, postcode, state });
      const moved = Number(res?.addressesUpdated || 0);
      onSaved(id
        ? `Suburb updated.${moved ? ` ${moved.toLocaleString('en-AU')} ${moved === 1 ? 'address was' : 'addresses were'} rewritten to match.` : ''}`
        : 'Suburb created.');
    }
    catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <div className={initialFull ? 'lg-content-overlay lg-overlay-content' : 'lg-overlay'} onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className={initialFull ? 'lg-drawer--full lg-register-forms__dialog' : 'lg-drawer lg-register-forms__suburb-drawer'} onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head"><h2 id={titleId} className="lg-m-0 lg-register-forms__street-form-heading">{id ? 'Edit Suburb' : 'Create Suburb'}</h2><button className="lg-close-x" onClick={onClose} aria-label="Close">×</button></div>
        <div className="lg-drawer-body">
          {form.banner}
          {error && <div className="lg-err" role="alert">{error}</div>}
          {form.requiredLegend}
          <div className="lg-field"><label className="lg-label" htmlFor={form.id('name')}>Suburb name<RequiredMark /></label><input {...form.require('name', 'Suburb name', name)} className="lg-input" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="lg-field"><label className="lg-label" htmlFor={form.id('postcode')}>Post code<RequiredMark /></label><input {...form.require('postcode', 'Post code', postcode)} className="lg-input" value={postcode} onChange={(e) => setPostcode(e.target.value)} /></div>
          <div className="lg-field"><label className="lg-label">State</label>
            <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>{['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'ACT', 'NT'].map((s) => <option key={s} value={s}>{s}</option>)}</select></div>
        </div>
        <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}
          <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : (id ? 'Save' : 'Create')}</button></div>
      </div>
    </div>
  );
}
