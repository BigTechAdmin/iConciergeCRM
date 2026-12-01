import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { MUT, cssVars, cssPx } from './ui';
import { PasswordInput } from './PasswordInput';
import './styles/screens/batch6.css';

/* =============================================================================
 * ABN LOOKUP (9 November testing notes).
 *
 * Two pieces. `AbrSettingsPanel` is the council's set-up, under Administration,
 * Integrations. `AbnField` is the ABN box on a customer: it checks the number
 * as it is typed (always, with no call), and once eleven valid digits are in it
 * asks the register for the business and entity names and fills in whichever
 * are still blank. `useAbnFromName` is the other direction: a company name with
 * no ABN offers the register's matches to pick from.
 * ===========================================================================*/

export function abnValid(raw: string): boolean {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length !== 11) return false;
  const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const n = d.split('').map(Number); n[0] -= 1;
  return n.reduce((s, x, i) => s + x * w[i], 0) % 89 === 0;
}

export function AbrSettingsPanel() {
  const [s, setS] = useState<any>(null);
  const [guid, setGuid] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [test, setTest] = useState('');
  const [testOut, setTestOut] = useState<string | null>(null);
  useEffect(() => { api.abrSettings().then(setS).catch((e: any) => setMsg({ ok: false, text: String(e?.message || e) })); }, []);
  async function save(patch: any) {
    setMsg(null);
    try { const r = await api.saveAbrSettings(patch); setS(r); setGuid(''); setMsg({ ok: true, text: 'Saved.' }); }
    catch (e: any) { setMsg({ ok: false, text: String(e?.message || e) }); }
  }
  async function runTest() {
    setTestOut('Looking it up…');
    try {
      const r = await api.abrLookup(test);
      setTestOut(!r.valid ? r.message : !r.configured ? 'The number is valid. The register was not asked because the lookup is not switched on.'
        : r.found ? `${r.entityName || ''}${r.businessName ? ` trading as ${r.businessName}` : ''} (${r.status || 'status not given'})` : (r.message || 'Not found on the register.'));
    } catch (e: any) { setTestOut(String(e?.message || e)); }
  }
  if (!s) return <div className="lg-text-muted lg-fs-md">{msg?.text || 'Loading…'}</div>;
  return (
    <div className="lg-panel lg-p-4 lg-abr-lookup__abr-settings-panel-box">
      <p className="lg-fs-md lg-mt-0">
        Register the council for the Australian Business Register's web services at abr.business.gov.au (Tools, Web Services).
        The register emails a GUID; enter it here and switch the lookup on. ABNs are checked for a valid number whether or not this is on.
      </p>
      <label className="lg-label" htmlFor="abr-guid">GUID</label>
      <PasswordInput id="abr-guid" type="password" className="lg-input" value={guid} onChange={(e) => setGuid(e.target.value)} autoComplete="off"
        placeholder={s.hasGuid ? 'Saved. Leave blank to keep it' : '00000000-0000-0000-0000-000000000000'} />
      {s.guidUnreadable && <div className="lg-err" role="alert">A GUID is saved but this server cannot read it (the keyring has changed). Enter it again.</div>}
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-abr-lookup__abr-settings-panel-label">
        <input type="checkbox" checked={!!s.isActive} onChange={(e) => setS({ ...s, isActive: e.target.checked })} /> Look ABNs up on the register
      </label>
      <div className="lg-flex lg-gap-2">
        <button className="lg-btn" onClick={() => save({ guid: guid || undefined, isActive: s.isActive })}>Save</button>
        {s.hasGuid && <button className="lg-btn--ghost" onClick={() => save({ clearGuid: true })}>Remove the GUID</button>}
      </div>
      {msg && <div role="status" className={`lg-fs-md lg-mt-2 ${(msg.ok) ? 'lg-abr-lookup__div-i1--v1a' : 'lg-abr-lookup__div-i1--v1b'}`}>{msg.text}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-mt-4">
        <div className="lg-flex-1"><label className="lg-label" htmlFor="abr-test">Try an ABN</label><input id="abr-test" className="lg-input lg-mb-0" value={test} onChange={(e) => setTest(e.target.value)} placeholder="51 824 753 556" /></div>
        <button className="lg-btn--ghost" onClick={runTest}>Look up</button>
      </div>
      {testOut && <div className="lg-fs-md lg-mt-2">{testOut}</div>}
    </div>
  );
}

/**
 * The ABN box. `onFound` receives what the register holds so the form can fill
 * the names that are still blank; it is never called for an invalid number.
 */
export function AbnField({ value, onChange, onFound, id = 'cust-abn' }: {
  value: string; onChange: (v: string) => void; id?: string;
  onFound: (r: { entityName: string | null; businessName: string | null; abn: string }) => void;
}) {
  const [note, setNote] = useState<{ tone: 'ok' | 'warn' | 'plain'; text: string } | null>(null);
  const last = useRef('');
  useEffect(() => {
    const d = String(value || '').replace(/\D/g, '');
    if (!d) { setNote(null); return; }
    if (d.length < 11) { setNote(null); return; }
    if (!abnValid(d)) { setNote({ tone: 'warn', text: 'This is not a valid ABN. Check the eleven digits.' }); return; }
    if (last.current === d) return;
    last.current = d;
    setNote({ tone: 'plain', text: 'Checking the register…' });
    api.abrLookup(d).then((r: any) => {
      if (!r.configured) { setNote({ tone: 'ok', text: 'A valid ABN.' }); return; }
      if (!r.found) { setNote({ tone: 'warn', text: r.message || 'This ABN was not found on the register.' }); return; }
      setNote({ tone: r.message ? 'warn' : 'ok', text: `${r.entityName || 'Found'}${r.businessName ? `, trading as ${r.businessName}` : ''}${r.message ? `. ${r.message}` : ''}` });
      onFound({ entityName: r.entityName, businessName: r.businessName, abn: r.abn });
    }).catch((e: any) => setNote({ tone: 'warn', text: String(e?.message || e) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <div>
      <label className="lg-label" htmlFor={id}>ABN</label>
      <input id={id} className="lg-input" value={value || ''} onChange={(e) => onChange(e.target.value)} placeholder="11 digits" inputMode="numeric" aria-describedby={note ? `${id}-note` : undefined} />
      {note && <div id={`${id}-note`} role="status" className="lg-fs-md lg-mb-2 lg-abr-lookup__abn-field-block lg-abr-lookup__div-i2" style={cssVars({ '--lg-abr-lookup-i2-color': cssPx(note.tone === 'warn' ? 'var(--lg-warning-text, var(--lg-warning-text))' : note.tone === 'ok' ? 'var(--lg-success, var(--lg-success))' : MUT) })}>{note.text}</div>}
    </div>
  );
}

/** Matches on the register for a name typed with no ABN, to pick from. */
export function AbnFromName({ name, abn, onPick }: { name: string; abn: string; onPick: (r: { abn: string; name: string }) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    const n = String(name || '').trim();
    if (String(abn || '').replace(/\D/g, '').length || n.length < 3) { setRows([]); return; }
    const t = window.setTimeout(() => {
      api.abrSearch(n).then((r) => setRows(r.configured ? r.results.slice(0, 5) : [])).catch(() => setRows([]));
    }, 450);
    return () => window.clearTimeout(t);
  }, [name, abn]);
  if (!rows.length) return null;
  return (
    <div className="lg-fs-md lg-abr-lookup__abn-from-name-block">
      <div className="lg-text-muted lg-mb-1">On the Australian Business Register:</div>
      {rows.map((r) => (
        <button key={r.abn + r.name} type="button" className="lg-btn lg-btn--ghost lg-fs-md lg-abr-lookup__abn-from-name-btn" onClick={() => onPick({ abn: r.abn, name: r.name })}>
          {r.name} · ABN {r.abn}{r.state ? ` · ${r.state}` : ''}
        </button>
      ))}
    </div>
  );
}
