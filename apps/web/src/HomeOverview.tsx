import { useEffect, useState } from 'react';
import { api } from './api';
import { cssVars, fmtDateTime, fmtMoneyRounded } from './ui';
import { permModuleIsOn } from './ModuleSwitches';
import './styles/screens/home-overview.css';

/* =============================================================================
 * OVERVIEW: THE START OF THE DAY (build 61, design brief section 5.4).
 *
 * The first tab of Home. A few figures an officer can act on, each opening the
 * register behind it; the service requests by status as a row of counts; a six
 * month trend drawn with plain CSS bars (no charting library); quick actions;
 * and the officer's own most recent changes. The server computes only what the
 * officer may see (GET /api/overview), and this screen also leaves out any
 * module the council has switched off. Built from the card and chip classes in
 * styles/components.css, so it follows the council's colour and the density
 * the officer has chosen.
 * ===========================================================================*/
type Card = { key: string; label: string; value: number; money: boolean; sub: string | null; open: { nav: string; tab?: string }; perm: string };
type Data = { cards: Card[]; trend: { label: string; months: Array<{ month: string; amount: number }> } | null;
  requestsByStatus: Array<{ status: string; count: number; color: string | null; open: boolean }> | null;
  recent: Array<{ what: string; action: string; at: string }>; generatedAt: string };

const MONTH = (ym: string) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-AU', { month: 'short' });
const ACTION: Record<string, string> = { insert: 'Added', create: 'Added', update: 'Changed', delete: 'Removed' };

export function HomeOverview({ can, onOpen, name }: { can: (p: string) => boolean; onOpen: (nav: string, tab?: string) => void; name?: string | null }) {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.homeOverview().then(setD).catch((e: any) => setErr(String(e?.message || e))); }, []);
  const quick = [
    { label: 'New service request', perm: 'requests.edit', go: () => onOpen('servicerequests', 'create') },
    { label: 'Search properties', perm: 'property.view', go: () => onOpen('property') },
    { label: 'Rates enquiry', perm: 'rates.view', go: () => onOpen('rates') },
    { label: 'Search customers', perm: 'customers.view', go: () => onOpen('customers') },
  ].filter((q) => can(q.perm) && permModuleIsOn(q.perm));
  const cards = (d?.cards || []).filter((c) => permModuleIsOn(c.perm));
  const max = Math.max(1, ...(d?.trend?.months || []).map((m) => m.amount));
  const hour = new Date().getHours();
  return (
    <div className="lg-overview">
      <div className="lg-overview__hello">
        <h2 className="lg-overview__title">{hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}{name ? `, ${name.split(' ')[0]}` : ''}</h2>
        <span className="lg-text-muted lg-fs-md">{new Date().toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
      </div>
      {err && <div className="lg-err" role="alert">The overview could not be loaded. {err}</div>}
      {!d && !err && <div className="lg-text-muted lg-p-4">Loading…</div>}
      {d && <>
        {cards.length > 0 && <div className="lg-overview__metrics">
          {cards.map((c) => (
            <button key={c.key} type="button" className="lg-card lg-card--action lg-overview__metric" onClick={() => onOpen(c.open.nav, c.open.tab)}>
              <span className="lg-card__title">{c.label}</span>
              <span className="lg-overview__value">{c.money ? fmtMoneyRounded(c.value) : c.value.toLocaleString('en-AU')}</span>
              {c.sub && <span className="lg-fs-sm lg-text-muted">{c.sub}</span>}
            </button>
          ))}
        </div>}
        <div className="lg-overview__grid">
          {d.trend && (
            <section className="lg-card" aria-labelledby="ov-trend">
              <h3 id="ov-trend" className="lg-card__title">{d.trend.label}</h3>
              <div className="lg-overview__bars" role="list">
                {d.trend.months.map((m) => (
                  <div key={m.month} className="lg-overview__bar" role="listitem" title={`${MONTH(m.month)}: ${fmtMoneyRounded(m.amount)}`}>
                    <span className="lg-overview__bar-fill" style={cssVars({ '--lg-bar-h': `${Math.round((m.amount / max) * 100)}%` })} />
                    <span className="lg-overview__bar-label">{MONTH(m.month)}</span>
                    <span className="lg-sr-only">{fmtMoneyRounded(m.amount)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
          {d.requestsByStatus && (
            <section className="lg-card" aria-labelledby="ov-status">
              <h3 id="ov-status" className="lg-card__title">Service requests by status</h3>
              <ul className="lg-overview__chips">
                {d.requestsByStatus.map((s) => (
                  <li key={s.status}><span className={`lg-chip ${s.open ? 'lg-chip--info' : 'lg-chip--neutral'}`}>{s.status} <b>{s.count}</b></span></li>
                ))}
              </ul>
            </section>
          )}
          {quick.length > 0 && (
            <section className="lg-card" aria-labelledby="ov-quick">
              <h3 id="ov-quick" className="lg-card__title">Quick actions</h3>
              <div className="lg-overview__quick">
                {quick.map((q) => <button key={q.label} type="button" className="lg-btn--ghost" onClick={q.go}>{q.label}</button>)}
              </div>
            </section>
          )}
          <section className="lg-card" aria-labelledby="ov-recent">
            <h3 id="ov-recent" className="lg-card__title">Your recent changes</h3>
            {d.recent.length ? (
              <ul className="lg-overview__recent">
                {d.recent.map((r, i) => <li key={i}><span>{ACTION[r.action] || 'Changed'}: {r.what}</span><span className="lg-text-muted lg-fs-sm">{fmtDateTime(r.at)}</span></li>)}
              </ul>
            ) : <div className="lg-empty-state"><b>Nothing yet.</b><span className="lg-text-muted">What you add or change shows here, newest first.</span></div>}
          </section>
        </div>
      </>}
    </div>
  );
}
