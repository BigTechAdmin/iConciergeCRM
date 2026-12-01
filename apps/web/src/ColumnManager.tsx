import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { useDialog } from './Dialog';
import './styles/screens/batch3.css';

/** Choose which fields appear as columns on a grid — add and remove. */
export function ColumnManager({ viewCode, onClose, onChanged }: { viewCode: string; onClose: () => void; onChanged: () => void; }) {
  const [fields, setFields] = useState<Array<{ code: string; formLabel: string; inGrid: boolean }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Dialog role, initial focus, focus trap, Escape and focus restore. See Dialog.tsx.
  const dialog = useDialog(onClose);
  const titleId = useId();

  async function load() { try { setFields((await api.gridColumns(viewCode)).fields); } catch (e: any) { setError(e.message || String(e)); } }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [viewCode]);

  async function toggle(code: string, on: boolean) {
    setBusy(code); setError(null);
    try { on ? await api.addGridColumn(viewCode, code) : await api.removeGridColumn(viewCode, code); await load(); onChanged(); }
    catch (e: any) { setError(e.message || String(e)); } finally { setBusy(null); }
  }

  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-column-manager__box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <h2 id={titleId} className="lg-m-0 lg-column-manager__heading">Columns on this list</h2>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {error && <div className="lg-err" role="alert">{error}</div>}
          <div className="lg-hint">Tick a field to show it as a column; untick to remove it.</div>
          <div className="lg-column-manager__h-8" />
          {fields.slice().sort((a, b) => (a.formLabel || a.code).localeCompare(b.formLabel || b.code)).map((f) => (
            <label key={f.code} className={`lg-flex lg-items-center lg-gap-2 lg-fs-base lg-column-manager__label ${(busy === f.code) ? 'lg-column-manager__label-i1--v1a' : 'lg-column-manager__label-i1--v1b'}`}>
              <input type="checkbox" checked={f.inGrid} disabled={busy === f.code} onChange={(e) => toggle(f.code, e.target.checked)} />
              {f.formLabel}
            </label>
          ))}
        </div>
        <div className="lg-drawer-foot"><button className="lg-btn--ghost" onClick={onClose}>Done</button></div>
      </div>
    </div>
  );
}
