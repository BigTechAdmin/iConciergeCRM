import { useEffect, useRef, useState } from 'react';
import { tokenHex } from './ui';
import './styles/screens/signing45.css';

/* =============================================================================
 * A signature, drawn or typed (build 45, FRM-05).
 *
 * Shared by My Workspace "Documents to Sign" and by the signature field of a
 * council form. What is sent is the strokes (points in the pad's own pixels)
 * and the pad's size, or a typed name, and the signer's agreement. The server
 * draws the picture from the strokes itself, so what is kept is exactly what
 * was drawn, and it records the hash.
 * ===========================================================================*/

export type SignatureValue = { method: 'drawn' | 'typed'; strokes?: number[][][]; width?: number; height?: number; typedName?: string; agree: boolean };

export function signatureEmpty(v: any): boolean {
  if (!v || typeof v !== 'object') return true;
  return v.method === 'typed' ? !String(v.typedName || '').trim() : !(v.strokes || []).length;
}

export function SignaturePad({ value, onChange, label = 'Your signature', disabled, invalid }: { value: SignatureValue | null; onChange: (v: SignatureValue | null) => void; label?: string; disabled?: boolean; invalid?: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const strokes = useRef<number[][][]>(value?.strokes || []);
  const drawing = useRef(false);
  const [method, setMethod] = useState<'drawn' | 'typed'>(value?.method || 'drawn');
  const [typed, setTyped] = useState(value?.typedName || '');
  const [agree, setAgree] = useState(!!value?.agree);
  const W = 480; const H = 150;

  const redraw = () => {
    const c = ref.current; const g = c?.getContext('2d'); if (!c || !g) return;
    g.clearRect(0, 0, W, H);
    g.lineWidth = 2.2; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = tokenHex('--lg-ink');
    for (const st of strokes.current) {
      g.beginPath();
      st.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
      if (st.length === 1) g.lineTo(st[0][0] + 0.5, st[0][1] + 0.5);
      g.stroke();
    }
  };
  useEffect(redraw, [method]);

  const emit = (m = method, t = typed, a = agree) => {
    if (m === 'typed') onChange(t.trim() ? { method: 'typed', typedName: t, agree: a } : null);
    else onChange(strokes.current.length ? { method: 'drawn', strokes: strokes.current, width: W, height: H, agree: a } : null);
  };
  const at = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.width) * W * 10) / 10, Math.round(((e.clientY - r.top) / r.height) * H * 10) / 10];
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => { if (disabled) return; e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; strokes.current = [...strokes.current, [at(e)]]; redraw(); };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => { if (!drawing.current) return; const s = strokes.current; s[s.length - 1].push(at(e)); redraw(); };
  const up = () => { if (!drawing.current) return; drawing.current = false; emit(); };
  const clear = () => { strokes.current = []; redraw(); emit(); };

  return (
    <fieldset className={`lg-sig45 ${invalid ? 'lg-sig45--invalid' : ''}`} disabled={disabled}>
      <legend className="lg-label">{label}</legend>
      <div className="lg-sig45__modes" role="radiogroup" aria-label="How to sign">
        <label><input type="radio" checked={method === 'drawn'} onChange={() => { setMethod('drawn'); emit('drawn'); }} /> Draw</label>
        <label><input type="radio" checked={method === 'typed'} onChange={() => { setMethod('typed'); emit('typed'); }} /> Type my name</label>
      </div>
      {method === 'drawn' ? (
        <>
          <canvas ref={ref} width={W} height={H} className="lg-sig45__pad" aria-label="Signature pad. Draw with a mouse, finger or pen."
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} />
          <div className="lg-sig45__row"><span className="lg-hint">Sign inside the box.</span><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={clear}>Clear</button></div>
        </>
      ) : (
        <>
          <input className="lg-input" value={typed} placeholder="Your full name" onChange={(e) => { setTyped(e.target.value); emit('typed', e.target.value); }} />
          {typed.trim() && <div className="lg-sig45__typed" aria-hidden="true">{typed}</div>}
        </>
      )}
      <label className="lg-sig45__agree"><input type="checkbox" checked={agree} onChange={(e) => { setAgree(e.target.checked); emit(method, typed, e.target.checked); }} /> I agree that this is my signature and that I agree to the document.</label>
    </fieldset>
  );
}
