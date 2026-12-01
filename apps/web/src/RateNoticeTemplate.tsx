import { useEffect, useRef, useState } from 'react';
import { api, previewRateNoticeTemplate } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';

/* =============================================================================
 * RATE NOTICE TEMPLATE (12 November, Gloria: "how do I create the rates notice
 * template?").
 *
 * The council words its own rate notice: the banner, a message on the front,
 * the back page's heading and sections, and a footer. A part left empty keeps
 * the shipped wording. The figures are never edited here: the charges, the
 * instalments, the totals and the BPAY details are always calculated. The
 * preview is a real notice drawn with the wording being edited.
 * ===========================================================================*/
type Section = { heading: string; body: string };
type Tpl = { banner: string; frontMessage: string; backTitle: string; backSections: Section[]; footer: string };
const empty: Tpl = { banner: '', frontMessage: '', backTitle: '', backSections: [], footer: '' };

export function RateNoticeTemplate({ canEdit }: { canEdit: boolean }) {
  const [t, setT] = useState<Tpl>(empty);
  const [defaults, setDefaults] = useState<Tpl | null>(null);
  const [fields, setFields] = useState<Array<{ key: string; label: string }>>([]);
  const [html, setHtml] = useState<string>('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const focused = useRef<{ el: HTMLTextAreaElement | HTMLInputElement; apply: (v: string) => void } | null>(null);

  useEffect(() => {
    api.rateNoticeTemplate().then((r) => {
      setDefaults({ ...empty, ...r.defaults });
      setFields(r.mergeFields || []);
      setT({ ...empty, ...(r.template || {}), backSections: r.template?.backSections || [] });
    }).catch((e: any) => setErr(e?.message || String(e)));
  }, []);
  const preview = async (tpl = t) => { try { setErr(null); setHtml(await previewRateNoticeTemplate(tpl)); } catch (e: any) { setErr(e?.message || String(e)); } };
  useEffect(() => { if (defaults) preview(); /* eslint-disable-next-line */ }, [defaults]);

  const save = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try { await api.saveRateNoticeTemplate(t); setMsg('Saved. Every rate notice printed or emailed from now on uses this wording.'); await preview(); }
    catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  };
  const startFromStandard = () => { if (defaults) { setT({ ...defaults }); setMsg('The standard wording is in the boxes. Change what you need, preview, then Save.'); } };
  const clearAll = () => { setT(empty); setMsg('Every part is empty, so the notice uses the shipped wording. Press Save to keep this.'); };

  /* Merge fields go in where the cursor is, in the box last typed in. */
  const insert = (key: string) => {
    const f = focused.current; if (!f) { setMsg('Click into a box first, then choose the field to put in.'); return; }
    const el = f.el; const at = el.selectionStart ?? el.value.length; const end = el.selectionEnd ?? at;
    f.apply(el.value.slice(0, at) + `{{${key}}}` + el.value.slice(end));
  };
  const track = (apply: (v: string) => void) => ({ onFocus: (e: any) => { focused.current = { el: e.target, apply }; } });
  const setSec = (i: number, patch: Partial<Section>) => setT((x) => ({ ...x, backSections: x.backSections.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const move = (i: number, d: -1 | 1) => setT((x) => { const a = [...x.backSections]; const j = i + d; if (j < 0 || j >= a.length) return x; [a[i], a[j]] = [a[j], a[i]]; return { ...x, backSections: a }; });

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Rates', 'Rate Notice Template')} />
      <div className="lg-rnt">
        <div className="lg-rnt__edit">
          <p className="lg-fs-md lg-text-muted lg-mb-3">Word your own rate notice. Anything you leave empty keeps the standard wording. The charges, instalments, totals and BPAY details are always calculated, so they cannot be changed here. Use **double asterisks** for bold, and a blank line between paragraphs.</p>
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
          <div className="lg-rnt__fields" aria-label="Merge fields">
            <span className="lg-fs-sm lg-text-muted">Put in a field:</span>
            {fields.map((f) => <button key={f.key} type="button" className="lg-rnt__field" disabled={!canEdit} onClick={() => insert(f.key)} title={`Inserts {{${f.key}}}`}>{f.label}</button>)}
          </div>
          <label className="lg-label" htmlFor="rnt-banner">Banner across the top</label>
          <input id="rnt-banner" className="lg-input" disabled={!canEdit} value={t.banner} placeholder={defaults?.banner} onChange={(e) => setT({ ...t, banner: e.target.value })} {...track((v) => setT((x) => ({ ...x, banner: v })))} />
          <label className="lg-label" htmlFor="rnt-front">Message on the front (optional)</label>
          <textarea id="rnt-front" className="lg-input lg-rnt__ta" disabled={!canEdit} value={t.frontMessage} placeholder="For example: Council has adopted its 2026/27 budget. Visit our website to see where your rates go." onChange={(e) => setT({ ...t, frontMessage: e.target.value })} {...track((v) => setT((x) => ({ ...x, frontMessage: v })))} />
          <label className="lg-label" htmlFor="rnt-backtitle">Back page heading</label>
          <input id="rnt-backtitle" className="lg-input" disabled={!canEdit} value={t.backTitle} placeholder={defaults?.backTitle} onChange={(e) => setT({ ...t, backTitle: e.target.value })} {...track((v) => setT((x) => ({ ...x, backTitle: v })))} />
          <div className="lg-label lg-mt-3">Back page sections {t.backSections.length === 0 && <span className="lg-text-muted lg-fw-400">(none written, so the standard sections are printed)</span>}</div>
          {t.backSections.map((s, i) => (
            <div key={i} className="lg-rnt__sec">
              <div className="lg-flex lg-gap-2 lg-items-center">
                <input className="lg-input lg-m-0 lg-flex-1" aria-label={`Section ${i + 1} heading`} disabled={!canEdit} value={s.heading} placeholder="Heading" onChange={(e) => setSec(i, { heading: e.target.value })} {...track((v) => setSec(i, { heading: v }))} />
                <button type="button" className="lg-btn lg-btn--ghost" disabled={!canEdit || i === 0} aria-label={`Move section ${i + 1} up`} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className="lg-btn lg-btn--ghost" disabled={!canEdit || i === t.backSections.length - 1} aria-label={`Move section ${i + 1} down`} onClick={() => move(i, 1)}>↓</button>
                <button type="button" className="lg-btn lg-btn--ghost" disabled={!canEdit} aria-label={`Remove section ${i + 1}`} onClick={() => setT((x) => ({ ...x, backSections: x.backSections.filter((_, j) => j !== i) }))}>Remove</button>
              </div>
              <textarea className="lg-input lg-rnt__ta lg-mt-1" aria-label={`Section ${i + 1} wording`} disabled={!canEdit} value={s.body} onChange={(e) => setSec(i, { body: e.target.value })} {...track((v) => setSec(i, { body: v }))} />
            </div>
          ))}
          {canEdit && <button type="button" className="lg-btn--ghost lg-mt-1" onClick={() => setT((x) => ({ ...x, backSections: [...x.backSections, { heading: '', body: '' }] }))}>+ Add a section</button>}
          <label className="lg-label lg-mt-3" htmlFor="rnt-footer">Footer (optional)</label>
          <textarea id="rnt-footer" className="lg-input lg-rnt__ta" disabled={!canEdit} value={t.footer} onChange={(e) => setT({ ...t, footer: e.target.value })} {...track((v) => setT((x) => ({ ...x, footer: v })))} />
          <div className="lg-flex lg-gap-2 lg-wrap lg-mt-3">
            {canEdit && <button type="button" className="lg-btn--ghost" onClick={startFromStandard}>Start from the standard wording</button>}
            {canEdit && <button type="button" className="lg-btn--ghost" onClick={clearAll}>Use the standard wording</button>}
            <button type="button" className="lg-btn--ghost" onClick={() => preview()}>Preview</button>
            {canEdit && <button type="button" className="lg-btn" disabled={busy === true} title={busy ? 'Saving.' : undefined} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>}
          </div>
        </div>
        <div className="lg-rnt__preview">
          <div className="lg-fw-700 lg-mb-2">Preview, on the latest notice</div>
          <iframe title="Rate notice preview" className="lg-rnt__frame" sandbox="" srcDoc={html || '<p>Loading the preview…</p>'} />
        </div>
      </div>
    </div>
  );
}
