import { ReactNode, useEffect, useState } from 'react';
import { Drawer } from './Drawer';
import { manualsList, manualGet, manualsSearch } from './api';
import './styles/screens/batch3.css';

/* =============================================================================
 * USER MANUALS AND FAQS (WP18.07, WP18.13)
 *
 * Opened from the account menu, so it is one click from any screen and needs
 * no permission: every officer may read how the product works. The manuals
 * are the files shipped in docs/manuals, so they always describe this build.
 *
 * The text is drawn as React elements by the small reader below, never as
 * HTML, so nothing in a manual can run in the browser.
 * ========================================================================== */

function inline(text: string, onLink: (key: string) => void, k = 0): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0; let m: RegExpExecArray | null; let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('**')) out.push(<strong key={`${k}-${i++}`}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={`${k}-${i++}`} className="lg-user-manuals__code">{t.slice(1, -1)}</code>);
    else {
      const label = t.slice(1, t.indexOf(']('));
      const href = t.slice(t.indexOf('](') + 2, -1);
      const man = href.match(/^([a-z0-9-]+)\.md(#.*)?$/);
      if (man) out.push(<button key={`${k}-${i++}`} type="button" onClick={() => onLink(man[1])} className="lg-p-0 lg-text-brand lg-pointer lg-user-manuals__btn">{label}</button>);
      else out.push(label);
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function ManualText({ text, onLink }: { text: string; onLink: (key: string) => void }) {
  const lines = text.replace(/\r/g, '').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0; let key = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    const h = l.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const lvl = h[1].length;
      const Tag = (lvl === 1 ? 'h2' : lvl === 2 ? 'h3' : 'h4') as any;
      blocks.push(<Tag key={key++} className={`lg-user-manuals__h lg-user-manuals__h--${lvl}`}>{inline(h[2], onLink, key)}</Tag>);
      i++; continue;
    }
    if (/^\|/.test(l)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\|/.test(lines[i])) {
        const cells = lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(
        <div key={key++} className="lg-user-manuals__manual-text-box">
          <table className="lg-collapse lg-fs-md lg-user-manuals__table-i1">
            <thead><tr>{head.map((c, j) => <th key={j} scope="col" className="lg-text-left lg-user-manuals__manual-text-head-cell">{inline(c, onLink, j)}</th>)}</tr></thead>
            <tbody>{body.map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j} className="lg-user-manuals__manual-text-cell">{inline(c, onLink, j)}</td>)}</tr>)}</tbody>
          </table>
        </div>);
      continue;
    }
    if (/^```/.test(l)) {
      const code: string[] = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++;
      blocks.push(<pre key={key++} className="lg-p-3 lg-fs-md lg-user-manuals__manual-text-pre">{code.join('\n')}</pre>);
      continue;
    }
    if (/^\s*(\d+\.|[-*])\s+/.test(l)) {
      const ordered = /^\s*\d+\./.test(l);
      const items: string[] = [];
      while (i < lines.length && /^\s*(\d+\.|[-*])\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*(\d+\.|[-*])\s+/, ''); i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*(\d+\.|[-*])\s+/.test(lines[i])) item += ' ' + lines[i++].trim();
        items.push(item);
      }
      const Tag = (ordered ? 'ol' : 'ul') as any;
      blocks.push(<Tag key={key++} className="lg-user-manuals__list">{items.map((t, j) => <li key={j}>{inline(t, onLink, j)}</li>)}</Tag>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\||```|\s*(\d+\.|[-*])\s+)/.test(lines[i])) para.push(lines[i++].trim());
    blocks.push(<p key={key++} className="lg-user-manuals__manual-text-para">{inline(para.join(' '), onLink, key)}</p>);
  }
  return <div className="lg-fs-base lg-user-manuals__manual-text-tone">{blocks}</div>;
}

export function UserManuals({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { manualsList().then(setList).catch((e) => { setList([]); setErr(e?.message || String(e)); }); }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setHits(null); return; }
    const h = setTimeout(() => manualsSearch(q).then(setHits).catch(() => setHits([])), 250);
    return () => clearTimeout(h);
  }, [q]);
  const show = (key: string) => manualGet(key).then((m) => { setOpen(m); setErr(null); }).catch((e) => setErr(e?.message || String(e)));

  return (
    <Drawer title={open ? open.title : 'User manuals and FAQs'} subtitle={open ? 'User manual' : undefined} width={900}
      onClose={onClose} onBack={open ? () => setOpen(null) : undefined} dismissOnBackdrop>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {open ? <ManualText text={open.text} onLink={show} /> : (
        <>
          <label htmlFor="manual-search" className="lg-block lg-fs-md lg-text-muted lg-mb-1">Search every manual and FAQ</label>
          <input id="manual-search" type="search" className="lg-input lg-mb-4" placeholder="For example: reverse a receipt" value={q} onChange={(e) => setQ(e.target.value)} />
          {hits && (
            <div aria-live="polite" className="lg-mb-4">
              {hits.length === 0 ? <div className="lg-text-muted lg-fs-md">Nothing in the manuals matches those words.</div> : hits.map((h, i) => (
                <button key={i} type="button" onClick={() => show(h.key)} className="lg-block lg-w-full lg-text-left lg-mb-2 lg-pointer lg-user-manuals__btn-2">
                  <span className="lg-block lg-fs-sm lg-text-muted">{h.title} · {h.faq ? 'FAQ' : h.heading}</span>
                  <span className="lg-block lg-fs-md">{h.line}</span>
                </button>
              ))}
            </div>
          )}
          {list === null ? <div className="lg-text-muted">Loading</div> : list.length === 0 ? <div className="lg-text-muted">No manuals were found in this installation.</div> : (
            <div className="lg-grid lg-gap-2 lg-user-manuals__div-i2">
              {list.map((m) => (
                <button key={m.key} type="button" onClick={() => show(m.key)} className="lg-text-left lg-pointer lg-user-manuals__btn-3">
                  <span className="lg-block lg-fw-700 lg-text-ink">{m.title}</span>
                  <span className="lg-block lg-fs-sm lg-text-muted lg-mt-1">{m.faqs} question{m.faqs === 1 ? '' : 's'} answered</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </Drawer>
  );
}
