import { useEffect, useState } from 'react';
import { api } from './api';
import { MUT } from './ui';
import { useDialogForm } from './Dialog';
import './styles/screens/batch4.css';

type Val = { code: string; label: string; sortOrder: number; isActive: boolean };

/** Compact editor for a dropdown field's options (add / rename / deactivate),
 *  used inside the Configure Fields screen for lookup fields. */
export function LookupOptions({ setCode }: { setCode: string }) {
  const [rows, setRows] = useState<Val[] | null>(null);
  const [adding, setAdding] = useState('');
  const form = useDialogForm();
  const [editCode, setEditCode] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function load() { try { setRows(await api.lookupAll(setCode)); setError(null); } catch (e: any) { setError(e.message || String(e)); } }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [setCode]);

  async function add() { const name = adding.trim(); if (!name) return; try { await api.addLookup(setCode, name); setAdding(''); await load(); } catch (e: any) { setError(e.message || String(e)); } }
  async function saveEdit(code: string) { try { await api.updateLookup(setCode, code, { label: editLabel }); setEditCode(null); await load(); } catch (e: any) { setError(e.message || String(e)); } }
  async function toggle(v: Val) { try { await api.updateLookup(setCode, v.code, { isActive: !v.isActive }); await load(); } catch (e: any) { setError(e.message || String(e)); } }

  return (
    <div className="lg-p-3 lg-lookup-options__card">
      {error && <div className="lg-err lg-mb-2" role="alert">{error}</div>}
      {(rows ?? []).map((v) => (
        <div key={v.code} className={`lg-flex lg-gap-2 lg-items-center lg-mb-2 ${(v.isActive) ? 'lg-lookup-options__div-i1--v1a' : 'lg-lookup-options__div-i1--v1b'}`}>
          {editCode === v.code ? (
            <>
              <input aria-label={`A new name for ${v.label}`} className="lg-input lg-mb-0" value={editLabel} autoFocus onChange={(e) => setEditLabel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(v.code); }} />
              <button className="lg-btn--sm" onClick={() => saveEdit(v.code)}>Save</button>
              <button className="lg-btn--sm" onClick={() => setEditCode(null)}>Cancel</button>
            </>
          ) : (
            <>
              <div className="lg-flex-1 lg-fs-base">{v.label}{!v.isActive && <span className="lg-text-muted lg-fs-xs"> (inactive)</span>}</div>
              <button className="lg-btn--sm" onClick={() => { setEditCode(v.code); setEditLabel(v.label); }}>Rename</button>
              <button className="lg-btn--sm" onClick={() => toggle(v)}>{v.isActive ? 'Deactivate' : 'Reactivate'}</button>
            </>
          )}
        </div>
      ))}
      {rows && rows.length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No options yet.</div>}
      {form.banner}
      {/* Labelled by placeholder rather than by a `<label>`, so the required
          marker goes in the placeholder — the precedent the contributions rate
          and expense rows set. */}
      <div className="lg-flex lg-gap-2 lg-mt-1 lg-items-center">
        <input {...form.require('adding', 'The option to add', adding)} className="lg-input lg-mb-0" placeholder="Add an option… *" value={adding} onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <button {...form.saveButton(add)} className="lg-btn">Add</button>
        {form.whyDisabled}
      </div>
    </div>
  );
}
