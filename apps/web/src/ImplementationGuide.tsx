import { useMemo, useState } from 'react';
import { GUIDE, GUIDE_SUBTITLE, GUIDE_TITLE, GuideChapter, GuideSection, guideForGroup, METHOD_SECTION_ID } from './implementationGuideData';
import { brandHex } from './ui';
import './styles/screens/guide51.css';

/* =============================================================================
 * THE IMPLEMENTATION GUIDE ON SCREEN (build 51, Changes v14)
 *
 * In Before you start on Set Up Your Council: the whole guide, with its
 * chapters down the side, a search, the checklists to tick (kept on this
 * computer), and Print or save as PDF for the whole guide, a chapter or a
 * section. Beside each step: that step's own section of the guide.
 * ========================================================================== */
const STORE = 'lg:implementation-guide:ticks';
function readTicks(): Record<string, boolean> { try { return JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch { return {}; } }
function writeTicks(t: Record<string, boolean>) { try { localStorage.setItem(STORE, JSON.stringify(t)); } catch { /* storage unavailable: ticks last for this visit */ } }

const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
function sectionHtml(s: GuideSection, ticks: Record<string, boolean>) {
  const list = (title: string, items?: string[], box = false) => items?.length ? `<h4>${esc(title)}</h4><ul class="${box ? 'box' : ''}">${items.map((x, i) => `<li>${box ? `<span class="tick">${ticks[`${s.id}:${i}`] ? '&#9745;' : '&#9744;'}</span> ` : ''}${esc(x)}</li>`).join('')}</ul>` : '';
  return `<section><h3>${esc(s.title)}</h3><p>${esc(s.summary)}</p>${list('Who is involved', s.who)}${list('Steps', s.steps)}${list('Checklist', s.checklist, true)}${list('Tips', s.tips)}</section>`;
}
/** Print (or save as PDF) the whole guide, a chapter or a section, from a frame
 *  on this page: nothing leaves the computer. */
export function printGuide(what: { chapters: GuideChapter[]; sectionId?: string }, ticks: Record<string, boolean>) {
  const body = what.chapters.map((c) => {
    const secs = what.sectionId ? c.sections.filter((s) => s.id === what.sectionId) : c.sections;
    if (!secs.length) return '';
    return `<article><h2>${esc(c.title)}</h2>${what.sectionId ? '' : `<p class="intro">${esc(c.intro)}</p>`}${secs.map((s) => sectionHtml(s, ticks)).join('')}</article>`;
  }).join('');
  const brand = brandHex();
  /* The printed page has no :root of ours, so its colours are read from the app's
     tokens now: the ink, the brand's deeper edge for the third heading, and the
     muted text. */
  const tok = (name: string, fallback: string) => { try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback; } catch { return fallback; } };
  const ink = tok('--lg-ink', 'black'); const edge = brandHex('--lg-brand-edge') || brand; const muted = tok('--lg-mut', 'gray');
  const html = `<!DOCTYPE html><html lang="en-AU"><head><meta charset="utf-8"><title>${esc(GUIDE_TITLE)}</title><style>
@page{size:A4;margin:16mm}body{font-family:Arial,sans-serif;font-size:10pt;color:${ink};line-height:1.45}h1{font-size:18pt;color:${brand};margin:0}h2{font-size:14pt;color:${brand};border-bottom:2px solid ${brand};padding-bottom:3px;margin-top:22px}
h3{font-size:11.5pt;color:${edge};margin:14px 0 4px}h4{font-size:10pt;margin:8px 0 2px}ul{margin:2px 0 6px 18px;padding:0}ul.box{list-style:none;margin-left:4px}.tick{font-size:12pt}.intro{font-style:italic}article{page-break-inside:auto}section{page-break-inside:avoid}
.sub{color:${muted};margin:2px 0 14px}</style></head><body><h1>${esc(GUIDE_TITLE)}</h1><p class="sub">${esc(GUIDE_SUBTITLE)}</p>${body}</body></html>`;
  const f = document.createElement('iframe');
  f.setAttribute('aria-hidden', 'true'); f.className = 'lg-guide__printframe';
  document.body.appendChild(f);
  const d = f.contentWindow?.document;
  if (!d) { f.remove(); return; }
  d.open(); d.write(html); d.close();
  setTimeout(() => { try { f.contentWindow?.focus(); f.contentWindow?.print(); } finally { setTimeout(() => f.remove(), 1500); } }, 250);
}

function SectionView({ s, ticks, onTick, onPrint }: { s: GuideSection; ticks: Record<string, boolean>; onTick: (k: string, v: boolean) => void; onPrint?: () => void }) {
  const done = (s.checklist || []).filter((_, i) => ticks[`${s.id}:${i}`]).length;
  return (
    <section className="lg-guide__section" id={`guide-${s.id}`} aria-labelledby={`guide-${s.id}-h`}>
      <div className="lg-guide__section-head">
        <h4 id={`guide-${s.id}-h`}>{s.title}</h4>
        <div className="lg-flex lg-gap-2 lg-items-center">
          {s.checklist?.length ? <span className={`lg-guide__count${done === s.checklist.length ? ' lg-guide__count--done' : ''}`}>{done} of {s.checklist.length} done</span> : null}
          {onPrint && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={onPrint}>Print or save as PDF</button>}
        </div>
      </div>
      <p>{s.summary}</p>
      {s.who?.length ? <><div className="lg-guide__label">Who is involved</div><ul>{s.who.map((x, i) => <li key={i}>{x}</li>)}</ul></> : null}
      {s.steps?.length ? <><div className="lg-guide__label">Steps</div><ol>{s.steps.map((x, i) => <li key={i}>{x}</li>)}</ol></> : null}
      {s.checklist?.length ? <><div className="lg-guide__label">Checklist</div><ul className="lg-guide__checks">{s.checklist.map((x, i) => {
        const k = `${s.id}:${i}`;
        return <li key={k}><label><input type="checkbox" checked={!!ticks[k]} onChange={(e) => onTick(k, e.target.checked)} /> {x}</label></li>; })}</ul></> : null}
      {s.tips?.length ? <div className="lg-guide__tips"><div className="lg-guide__label">Tips</div><ul>{s.tips.map((x, i) => <li key={i}>{x}</li>)}</ul></div> : null}
    </section>
  );
}

/** The whole guide, for Before you start. */
export function ImplementationGuide({ onClose }: { onClose?: () => void }) {
  const [ticks, setTicks] = useState<Record<string, boolean>>(readTicks);
  const [chapter, setChapter] = useState(GUIDE[0].id);
  const [q, setQ] = useState('');
  const onTick = (k: string, v: boolean) => setTicks((t) => { const n = { ...t, [k]: v }; writeTicks(n); return n; });
  const total = GUIDE.reduce((n, c) => n + c.sections.reduce((m, s) => m + (s.checklist?.length || 0), 0), 0);
  const done = Object.values(ticks).filter(Boolean).length;
  const found = useMemo(() => {
    const t = q.trim().toLowerCase(); if (!t) return null;
    const out: Array<{ c: GuideChapter; s: GuideSection }> = [];
    for (const c of GUIDE) for (const s of c.sections) if ([s.title, s.summary, ...(s.who || []), ...(s.steps || []), ...(s.checklist || []), ...(s.tips || [])].join(' ').toLowerCase().includes(t)) out.push({ c, s });
    return out;
  }, [q]);
  const cur = GUIDE.find((c) => c.id === chapter) || GUIDE[0];
  return (
    <div className="lg-guide" role="region" aria-label={GUIDE_TITLE}>
      <div className="lg-guide__top">
        <div><h3 className="lg-guide__title">{GUIDE_TITLE}</h3><div className="lg-fs-md lg-text-muted">{GUIDE_SUBTITLE}. {done} of {total} checklist items done on this computer.</div></div>
        <div className="lg-flex lg-gap-2 lg-wrap">
          <input className="lg-input lg-guide__search" type="search" aria-label="Search the guide" placeholder="Search the guide" value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className="lg-btn" onClick={() => printGuide({ chapters: GUIDE }, ticks)}>Print or save the whole guide as PDF</button>
          {onClose && <button type="button" className="lg-btn--ghost" onClick={onClose}>Close the guide</button>}
        </div>
      </div>
      <div className="lg-guide__body">
        <nav className="lg-guide__toc" aria-label="Chapters">
          <ol>{GUIDE.map((c) => { const n = c.sections.reduce((m, s) => m + (s.checklist?.length || 0), 0); const d = c.sections.reduce((m, s) => m + (s.checklist || []).filter((_, i) => ticks[`${s.id}:${i}`]).length, 0);
            return <li key={c.id}><button type="button" aria-current={c.id === chapter && !found ? 'true' : undefined} className={c.id === chapter && !found ? 'lg-guide__toc-on' : ''} onClick={() => { setQ(''); setChapter(c.id); }}>{c.title}<span className="lg-guide__toc-n">{n ? `${d}/${n}` : ''}</span></button></li>; })}</ol>
        </nav>
        <div className="lg-guide__main">
          {found ? <>
            <div className="lg-fs-md lg-mb-2" role="status">{found.length} section{found.length === 1 ? '' : 's'} mention "{q.trim()}".</div>
            {found.map(({ c, s }) => <div key={s.id}><div className="lg-fs-xs lg-text-muted lg-uppercase">{c.title}</div><SectionView s={s} ticks={ticks} onTick={onTick} onPrint={() => printGuide({ chapters: [c], sectionId: s.id }, ticks)} /></div>)}
          </> : <>
            <div className="lg-guide__chapter-head"><h3>{cur.title}</h3><button type="button" className="lg-btn--ghost" onClick={() => printGuide({ chapters: [cur] }, ticks)}>Print or save this chapter as PDF</button></div>
            <p className="lg-guide__intro">{cur.intro}</p>
            {cur.sections.map((s) => <SectionView key={s.id} s={s} ticks={ticks} onTick={onTick} onPrint={() => printGuide({ chapters: [cur], sectionId: s.id }, ticks)} />)}
          </>}
        </div>
      </div>
    </div>
  );
}

/** Beside a step: its group's section of the guide, and the method every step follows. */
export function GuideForStep({ group }: { group?: string | null }) {
  const s = guideForGroup(group);
  const method = GUIDE.flatMap((c) => c.sections).find((x) => x.id === METHOD_SECTION_ID)!;
  const [open, setOpen] = useState(false);
  const [ticks, setTicks] = useState<Record<string, boolean>>(readTicks);
  const onTick = (k: string, v: boolean) => setTicks((t) => { const n = { ...t, [k]: v }; writeTicks(n); return n; });
  const chapter = GUIDE.find((c) => c.id === 'migration')!;
  return (
    <div className="lg-guide__step">
      <button type="button" className="lg-btn--ghost lg-guide__step-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? 'Hide' : 'Show'} the implementation guide for this step{s ? `: ${s.title}` : ''}
      </button>
      {open && <div className="lg-guide__step-body">
        {s && <SectionView s={s} ticks={ticks} onTick={onTick} onPrint={() => printGuide({ chapters: [chapter], sectionId: s.id }, ticks)} />}
        <SectionView s={method} ticks={ticks} onTick={onTick} />
      </div>}
    </div>
  );
}
