import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { MUT } from './ui';
import { DIcon } from './DashKit';
import { ArticleView } from './KbWorkspace';
import './styles/screens/batch2.css';

/* Global quick-access to a staffer's favourite knowledge-base articles.
 *
 * A favourite is only worth keeping if the answer is one action away at the
 * moment a resident is on the line — not four clicks into another workspace.
 * This floating launcher rides on top of every screen: open it, pick a
 * favourite, read the internal detail and email the customer-friendly version
 * without ever leaving the customer, service request or booking you're on.
 *
 * Archived articles are hidden here — quick-access is for live, current
 * answers; retired content still lives in the KB workspace. */
export function KbQuickFavorites() {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<any[] | null>(null);
  const [q, setQ] = useState('');
  const [reading, setReading] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  /* `.catch(() => setRows([]))` made a refused or broken load indistinguishable
     from "you have not starred anything yet", on a launcher whose whole purpose
     is to be reliable while a resident is on the line. */
  const [err, setErr] = useState<string | null>(null);

  const load = () => api.kbArticles({ favoritesOnly: '1' })
    .then((r) => { setRows((r || []).filter((a: any) => a.status !== 'archived')); setErr(null); })
    .catch((e: any) => { setRows([]); setErr(e?.message || 'Your favourites could not be loaded.'); });
  useEffect(() => { if (open && rows === null) load(); }, [open]);

  // Close the popover on outside click / Escape (but never while the reader
  // drawer is open — the drawer manages its own dismissal).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!reading && boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !reading) setOpen(false); };
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, reading]);

  const count = rows === null ? null : rows.length;
  const filtered = (rows || []).filter((a: any) => {
    if (!q.trim()) return true;
    const s = q.toLowerCase();
    return [a.title, a.summary, a.category, a.parentCategory, a.tags, a.articleNumber].some((v: any) => (v || '').toLowerCase().includes(s));
  });

  // Unstarring had no catch, so a refused write became an unhandled rejection
  // and the star simply stayed where it was with nothing said.
  async function unfav(a: any, e: any) {
    e.stopPropagation();
    try { await api.kbFavorite(a.id, false); setErr(null); load(); }
    catch (ex: any) { setErr(ex?.message || 'That article could not be removed from your favourites.'); }
  }

  return (
    <>
      <button title="My favourite knowledge-base articles" onClick={() => setOpen((o) => !o)}
        className="lg-flex lg-items-center lg-gap-2 lg-text-brand lg-fs-base lg-fw-700 lg-pointer lg-kb-quick-favorites__btn">
        <span className="lg-text-warning lg-inline-flex"><DIcon k="star" size={15} /></span> Favourites
        {count ? <span className="lg-text-white lg-fs-xs lg-text-center lg-kb-quick-favorites__band lg-kb-quick-favorites__span-i1">{count}</span> : null}
      </button>

      {open && (
        <div ref={boxRef} className="lg-flex lg-col lg-kb-quick-favorites__layer">
          <div className="lg-kb-quick-favorites__box">
            <div className="lg-flex lg-items-center lg-justify-between lg-mb-2">
              <div className="lg-fw-800 lg-text-brand lg-fs-base lg-flex lg-items-center lg-gap-2"><span className="lg-text-warning lg-inline-flex"><DIcon k="star" size={15} /></span>My favourite articles</div>
              <button onClick={() => setOpen(false)} aria-label="Close" title="Close"
                className="lg-text-brand lg-fs-lg lg-fw-700 lg-pointer lg-kb-quick-favorites__btn-2 lg-kb-quick-favorites__button-i2">×</button>
            </div>
            <input autoFocus placeholder="Filter favourites…" value={q} onChange={(e) => setQ(e.target.value)}
              className="lg-w-full lg-fs-md lg-kb-quick-favorites__input" />
          </div>
          <div className="lg-kb-quick-favorites__overflow-y-auto">
            {err && (
              <div role="alert" className="lg-text-danger lg-fs-md lg-kb-quick-favorites__band-2">
                {err}
              </div>
            )}
            {rows === null ? <div className="lg-p-6 lg-text-muted lg-fs-md lg-text-center">Loading…</div>
              : filtered.length === 0 ? (err ? null : <div className="lg-p-6 lg-text-muted lg-fs-md lg-text-center">
                  {rows.length === 0 ? 'No favourites yet. Star an article in the Knowledge Base to keep it one click away here.' : 'No favourites match that filter.'}
                </div>)
              /* Opening an article and unstarring it were both `onClick` on a
                 non-button, so neither could be reached or operated from the
                 keyboard (WCAG 2.1.1). They are now two real buttons side by
                 side rather than one nested inside the other, which would be
                 invalid markup. The hover wash stays on the row. */
              : filtered.map((a: any) => (
                <div key={a.id}
                  className="lg-flex lg-gap-2 lg-items-start lg-kb-quick-favorites__box-2 lg-kb-quick-favorites__row--hover">
                  <button type="button" onClick={() => setReading(a.id)}
                    className="lg-flex-1 lg-p-0 lg-m-0 lg-text-left lg-pointer lg-kb-quick-favorites__btn-3 lg-kb-quick-favorites__button-i3">
                    <div className="lg-fw-700 lg-fs-base lg-nowrap lg-kb-quick-favorites__box-3" title={a.title}>{a.title}</div>
                    <div className="lg-fs-sm lg-text-muted lg-mt-1">
                      {a.articleNumber}{a.category ? ` · ${a.parentCategory ? a.parentCategory + ' › ' : ''}${a.category}` : ''}
                    </div>
                  </button>
                  <button type="button" title="Remove from favourites" aria-label={`Remove ${a.title} from favourites`} onClick={(e) => unfav(a, e)}
                    className="lg-p-0 lg-text-warning lg-inline-flex lg-pointer lg-kb-quick-favorites__btn-4"><DIcon k="star" size={15} /></button>
                </div>
              ))}
          </div>
        </div>
      )}

      {reading && <ArticleView id={reading} canEdit={false} onClose={() => setReading(null)} onChanged={load} onEdit={() => {}} />}
    </>
  );
}
