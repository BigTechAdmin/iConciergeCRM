import { useEffect, useState } from 'react';
import { api, Sequence } from './api';
import { useFlash, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import './styles/screens/batch6.css';

function preview(s: Sequence): string {
  const n = String(Math.max(1, Math.floor(Number(s.nextValue) || 1)));
  const body = s.minDigits > 0 ? n.padStart(s.minDigits, '0') : n;
  return `${s.prefix || ''}${body}${s.suffix || ''}`;
}

/** Administration screen to configure how numbers are generated (property
 *  number, parcel number, transaction number …) — prefix, padding, next value,
 *  increment — with a live preview of the next number. */
export function NumberingRegister() {
  const [rows, setRows] = useState<Sequence[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  const [busy, setBusy] = useState<string | null>(null);

  async function load() {
    try { setRows(await api.sequences()); setError(null); } catch (e: any) { setError(e.message || String(e)); }
  }
  useEffect(() => { load(); }, []);
  const edit = (code: string, patch: Partial<Sequence>) => setRows((rs) => (rs || []).map((r) => r.code === code ? { ...r, ...patch } : r));

  async function save(s: Sequence) {
    setBusy(s.code);
    try {
      await api.updateSequence(s.code, { name: s.name, prefix: s.prefix, suffix: s.suffix, nextValue: Number(s.nextValue), incrementBy: Number(s.incrementBy), minDigits: Number(s.minDigits) });
      await load(); setFlash(`Saved “${s.name}”.`);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(null); }
  }

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Number Formats')} />
      <div className="lg-fs-md lg-numbering-register__card">
        Configure how each type of number is generated. The next number is shown live as you change the settings.
      </div>
      {flashRegion}
      {error && <div className="lg-err lg-numbering-register__block" role="alert">{error}</div>}

      <CostCodeFormat onSaved={(m: string) => setFlash(m)} />

      <div className="lg-numbering-register__block-2">
        {(rows ?? []).map((s) => (
          <div key={s.code} className="lg-p-4 lg-mb-4 lg-numbering-register__card-2">
            <div className="lg-flex lg-justify-between lg-items-baseline lg-mb-3">
              <div className="lg-fw-700 lg-text-brand">{s.name} <span className="lg-text-muted lg-fw-400 lg-fs-sm">({s.code})</span></div>
              <div className="lg-fs-md lg-numbering-register__block-3">Next: <b className="lg-text-brand lg-fs-lg">{preview(s)}</b></div>
            </div>
            <div className="lg-flex lg-gap-3 lg-wrap">
              <Field label="Prefix" w={90}><input className="lg-input" value={s.prefix} onChange={(e) => edit(s.code, { prefix: e.target.value })} placeholder="e.g. P" /></Field>
              <Field label="Next number" w={140}><input className="lg-input" type="number" value={s.nextValue} onChange={(e) => edit(s.code, { nextValue: Number(e.target.value) })} /></Field>
              <Field label="Zero-pad width" w={130}><input className="lg-input" type="number" value={s.minDigits} onChange={(e) => edit(s.code, { minDigits: Number(e.target.value) })} /></Field>
              <Field label="Increment by" w={120}><input className="lg-input" type="number" value={s.incrementBy} onChange={(e) => edit(s.code, { incrementBy: Number(e.target.value) })} /></Field>
              <Field label="Suffix" w={90}><input className="lg-input" value={s.suffix} onChange={(e) => edit(s.code, { suffix: e.target.value })} placeholder="optional" /></Field>
            </div>
            <div className="lg-flex lg-justify-end">
              <button className="lg-btn" disabled={busy === s.code} onClick={() => save(s)}>{busy === s.code ? 'Saving…' : 'Save'}</button>
            </div>
          </div>
        ))}
        {rows && rows.length === 0 && <div className="lg-text-muted lg-p-4">No number formats configured.</div>}
      </div>
    </div>
  );
}

const Field = ({ label, w, children }: { label: string; w: number; children: any }) => (
  <div className="lg-numbering-register__div-i1" style={cssVars({ '--lg-numbering-register-i1-width': cssPx(w) })}>
    <label className="lg-label">{label}</label>{children}
  </div>
);

type Seg = { name: string; width: number; kind: string };
function ccExample(separator: string, segs: Seg[]): string {
  const sample = (kind: string, w: number) => kind === 'alpha' ? 'A'.repeat(w) : kind === 'alnum' ? ('A9'.repeat(w)).slice(0, w) : '0'.repeat(Math.max(0, w - 1)) + '1';
  return segs.map((s) => sample(s.kind, s.width)).join(separator || '');
}

/** Configure the council's GENERAL LEDGER COST CODE format — the structure/mask
 *  of their GL account codes (segments, widths, types, separator). Optional
 *  enforcement validates new account codes against it. */
function CostCodeFormat({ onSaved }: { onSaved: (m: string) => void }) {
  const [avail, setAvail] = useState<boolean>(true);
  const [name, setName] = useState('General Ledger Cost Code');
  const [separator, setSeparator] = useState('-');
  const [segs, setSegs] = useState<Seg[]>([]);
  const [enforce, setEnforce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.finCodeFormat().then((f) => { setName(f.name); setSeparator(f.separator ?? '-'); setSegs(f.segments || []); setEnforce(!!f.enforce); })
      .catch(() => setAvail(false));
  }, []);
  if (!avail) return null;

  const setSeg = (i: number, p: Partial<Seg>) => setSegs((ss) => ss.map((s, j) => j === i ? { ...s, ...p } : s));
  const addSeg = () => setSegs((ss) => [...ss, { name: '', width: 3, kind: 'numeric' }]);
  const rmSeg = (i: number) => setSegs((ss) => ss.filter((_, j) => j !== i));

  async function save() {
    setBusy(true); setError(null);
    try { await api.finSaveCodeFormat({ code: 'GL_COST_CODE', name, separator, enforce, segments: segs.filter((s) => s.name && s.width > 0) }); onSaved('Saved the GL cost-code format.'); }
    catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <div className="lg-p-4">
      <div className="lg-p-4 lg-numbering-register__cost-code-format-card">
        <div className="lg-flex lg-justify-between lg-items-baseline lg-mb-2">
          <div className="lg-fw-700 lg-text-brand">General Ledger Cost Code format</div>
          <div className="lg-fs-md lg-numbering-register__block-3">Example: <b className="lg-text-brand lg-fs-lg lg-numbering-register__cost-code-format-bold">{ccExample(separator, segs) || '—'}</b></div>
        </div>
        <div className="lg-fs-md lg-text-muted lg-mb-3">Define how your GL account (cost) codes are structured — the segments, their widths and type, and the separator between them. Turn on enforcement to require new accounts to match this format.</div>
        {error && <div className="lg-err lg-mb-3" role="alert">{error}</div>}

        {/* WRAPPING, NOT A FOUR-COLUMN GRID.
            The row was `gridTemplateColumns: '1fr 110px 150px 34px'`, which is
            294px of fixed track plus gaps before the name box is given anything
            at all, so at 320 CSS px this editor pushed the WHOLE PAGE sideways
            by 90px (measured; WCAG 1.4.10 Reflow). Flex with `flexWrap` lets the Type
            select and the remove button drop onto the next line on a narrow
            display, and on a wide one it lays out exactly as it did. */}
        {segs.map((s, i) => (
          <div key={i} className="lg-flex lg-wrap lg-gap-3 lg-items-end lg-mb-2">
            <div className="lg-numbering-register__div-i2"><label className="lg-label">Segment name</label><input className="lg-input lg-mb-0" value={s.name} onChange={(e) => setSeg(i, { name: e.target.value })} placeholder="e.g. Fund / Function / Account" /></div>
            <div className="lg-numbering-register__div-i3"><label className="lg-label">Width</label><input className="lg-input lg-mb-0" type="number" value={s.width} onChange={(e) => setSeg(i, { width: Number(e.target.value) })} /></div>
            <div className="lg-numbering-register__div-i4"><label className="lg-label">Type</label>
              <select className="lg-input lg-mb-0" value={s.kind} onChange={(e) => setSeg(i, { kind: e.target.value })}>
                <option value="numeric">Numeric (0-9)</option><option value="alpha">Letters (A-Z)</option><option value="alnum">Alphanumeric</option>
              </select></div>
            {/* THE NAME IS THE LABEL, NOT THE GLYPH.
                This button's computed name was "✕", the multiplication sign,
                with "Remove" demoted to a DESCRIPTION because it sat in `title`.
                A description is not what a screen reader leads with, and it is
                not something a voice-control user can say: "click ✕" is not a
                phrase. The word moves into `aria-label` and the glyph is hidden
                (WCAG 4.1.2 Name Role Value; 2.5.3 Label in Name). `title` stays
                for the mouse tooltip, saying exactly the same thing so it does
                not come back as a second, different announcement. */}
            <button type="button" className="lg-btn--sm" onClick={() => rmSeg(i)}
              aria-label={`Remove segment ${i + 1}`} title={`Remove segment ${i + 1}`}>
              <span aria-hidden="true">✕</span>
            </button>
          </div>
        ))}
        <button className="lg-btn--ghost lg-mb-3" onClick={addSeg}>＋ Add segment</button>

        <div className="lg-flex lg-gap-4 lg-items-end lg-wrap">
          <Field label="Separator" w={110}><input className="lg-input" value={separator} onChange={(e) => setSeparator(e.target.value)} placeholder="- (or blank)" /></Field>
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
            <input type="checkbox" checked={enforce} onChange={(e) => setEnforce(e.target.checked)} /> Enforce this format on new account codes
          </label>
          <div className="lg-flex-1" />
          <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save cost-code format'}</button>
        </div>
      </div>
    </div>
  );
}
