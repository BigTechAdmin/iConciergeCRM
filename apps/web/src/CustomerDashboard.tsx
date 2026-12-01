import { useEffect, useState } from 'react';
import { cssVars, cssPx } from './ui';
import { api } from './api';
import {
  DashHeader, KpiTiles, DashCard, DashTwoCol, SplitMeter, AreaTrend, ShortcutGrid,
  SERIES, STATUS, defaultRange, type Range, type KpiTile, type TrendSeries,
} from './DashKit';
import type { DrillSpec } from './Drill';
import './styles/screens/batch2.css';

/* Customers dashboard — register health at a glance: how many customers, who's
 * new, the person/organisation mix, data quality (contactable? linked to a
 * property? on the portal?), the new-customer trend, and a worklist of
 * uncontactable records to clean up. Reads the /api/customers/dashboard
 * aggregates. Rendered on the Home landing (fill) and as the Customers landing. */
export function CustomerDashboard({ fill = false, onAction }: { fill?: boolean; onAction: (action: 'create' | 'search' | 'merge' | 'settings' | 'open' | 'export', id?: string) => void }) {
  const [range, setRange] = useState<Range>(() => defaultRange(12));
  const [d, setD] = useState<any>(null);
  const [prev, setPrev] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setD(null); setPrev(null);
    api.custDashboard({ from: range.from, to: range.to }).then(setD).catch((e) => setErr(String(e.message || e)));
    const f = new Date(range.from + 'T00:00:00'), t = new Date(range.to + 'T00:00:00');
    const len = t.getTime() - f.getTime();
    const pt = new Date(f.getTime() - 86400000), pf = new Date(pt.getTime() - len);
    const iso = (x: Date) => x.toISOString().slice(0, 10);
    api.custDashboard({ from: iso(pf), to: iso(pt) }).then((p) => setPrev(p?.kpis || null)).catch(() => setPrev(null));
  }, [range.from, range.to]);

  if (err) return <div className="lg-err" role="alert">{err}</div>;
  const k = d?.kpis;
  const monthly: any[] = d?.monthly || [];
  const created = monthly.map((m) => Number(m.created));
  const trend: TrendSeries[] = [{ key: 'created', label: 'New customers', color: SERIES.blue, values: created, fill: true }];

  const pct = (cur: any, prv: any) => {
    cur = Number(cur || 0); prv = Number(prv || 0);
    if (!prv) return cur > 0 ? '+100%' : '—';
    const s = Math.round(((cur - prv) / prv) * 100);
    return (s >= 0 ? '+' : '−') + Math.abs(s) + '%';
  };
  /* EVERY TILE OPENS WHAT IT COUNTS. Only Total customers did anything; the
     other five were figures with nowhere to go. Each now opens the list of the
     customers behind it (the customers.list drill-down, which counts them the
     same way this dashboard does), and from there to the register. */
  const dr = (segment: string, title: string, dated = false): DrillSpec => ({ measure: 'customers.list', params: (segment ? { segment } : {}) as Record<string, string>, title, ...(dated ? { from: range.from, to: range.to } : {}) });
  const tiles: KpiTile[] = k ? [
    { label: 'Total customers', value: k.total.toLocaleString(), onClick: () => onAction('search'), drill: dr('', 'All active customers') },
    { label: 'New this period', value: k.newInPeriod.toLocaleString(), spark: created, sparkColor: SERIES.blue,
      delta: prev ? { text: pct(k.newInPeriod, prev.newInPeriod), kind: 'flat' } : undefined,
      onClick: () => onAction('search'), drill: dr('new', 'New customers this period', true) },
    { label: 'Organisations', value: k.organisations.toLocaleString(), onClick: () => onAction('search'), drill: dr('organisations', 'Organisations') },
    { label: 'Pensioners', value: k.pensioners.toLocaleString(), onClick: () => onAction('search'), drill: dr('pensioners', 'Pensioners') },
    { label: 'On the portal', value: k.withPortal.toLocaleString(), severity: 'good', onClick: () => onAction('search'), drill: dr('portal', 'Customers registered on the resident app') },
    { label: 'Missing contact', value: k.missingContact.toLocaleString(),
      severity: k.missingContact > 0 ? 'warn' : 'good',
      context: k.total > 0 && k.missingContact > 0 ? `${Math.round((k.missingContact / k.total) * 100)}% of the register` : undefined,
      onClick: () => onAction('search'), drill: dr('missing_contact', 'Customers with no email or mobile') },
  ] : [];

  // Aggregate reach — percentages only, never individual customer records.
  const reach = d?.reach || { contactable: 0, onPortal: 0, linked: 0 };
  const total = Math.max(1, Number(k?.total || 0));
  const reachRows = [
    { label: 'Contactable (email or mobile)', value: reach.contactable, color: SERIES.aqua },
    { label: 'Registered on the portal', value: reach.onPortal, color: SERIES.blue },
    { label: 'Linked to a property', value: reach.linked, color: 'var(--lg-teal-700-2)' },
  ];
  const contact = d?.contactability || { withEmail: 0, withMobile: 0, missing: 0 };
  const byType: any[] = d?.byType || [];
  const typeMax = Math.max(1, ...byType.map((t) => Number(t.count)));
  const TYPE_COLORS = [SERIES.blue, SERIES.aqua, SERIES.orange, SERIES.violet, SERIES.gold, 'var(--lg-teal-700-2)'];

  return (
    <div className={`${((fill)) ? 'lg-customer-dashboard__div-i4--v1a' : ''}`}>
      <DashHeader title="Customers Dashboard" range={range} onRange={setRange} />
      {!d ? <div className="lg-text-muted">Loading…</div> : <>
        <KpiTiles items={tiles} />
        {/* AND `fill` IS NOT THREADED INTO THE COLUMNS EITHER. With the card no
            longer stretching, a filling two-column body simply pushed the
            shortcut row to the bottom of the window and left the gap between
            them empty, which is the same complaint one more level out. The
            service request board stopped threading it a round ago and reads
            correctly: content, then shortcuts, then the page ends. `fill` is
            still accepted on the component so the Home landing's own call site
            is unchanged; it just no longer means "stretch something". */}
        <DashTwoCol
          main={<>
            {/* A FIXED HEIGHT, not fill. On the Home landing this card sits in a
                column that stretches to the viewport, and a chart told to fill
                absorbed every spare pixel of height there was: one monthly series
                drawn enormous, with everything below it pushed off the fold. The
                service request dashboard had the identical defect, and this is
                the same 190 pixels, so the two landing charts are now the size of
                each other, which they never were.
                `fill` is still passed to DashCard: the CARD stretching to square
                up the column is right, and it is only the CHART inside it that
                must not. */}
            {/* `fill` IS NOT PASSED TO THE CARD EITHER, and the last pass only
                went half way. Taking it off the CHART stopped a 190px trend
                being drawn half a metre tall, but the CARD was still told to
                grow to the bottom of the viewport, so on the Home landing it
                became a 750-pixel box with a small chart at the top of it and
                nothing underneath. That is the same complaint in a different
                shape: the empty space moved from inside the plot to under it.
                The card is the height of what is in it now, like every other
                card in the product. */}
            <DashCard title="New customers" sub="added per month">
              {created.some((v) => v > 0)
                ? <AreaTrend months={monthly.map((m) => m.label)} series={trend} height={190} />
                : <div className="lg-text-muted lg-fs-md lg-text-center lg-customer-dashboard__padding-sp-8-0">No customers added in this period.</div>}
            </DashCard>
            <DashCard title="Register mix & contactability">
              <div className="lg-flex lg-col lg-gap-4">
                <div>
                  <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-mb-2 lg-uppercase lg-customer-dashboard__letter-spacing-04em">Person vs organisation</div>
                  <SplitMeter parts={[
                    { label: 'People', value: d.mix.persons, color: SERIES.blue },
                    { label: 'Organisations', value: d.mix.organisations, color: 'var(--lg-teal-700-2)' },
                  ]} />
                </div>
                <div>
                  <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-mb-2 lg-uppercase lg-customer-dashboard__letter-spacing-04em">Contactable</div>
                  <SplitMeter parts={[
                    { label: 'Email', value: contact.withEmail, color: SERIES.aqua },
                    { label: 'Mobile only', value: Math.max(0, contact.withMobile - contact.withEmail), color: SERIES.gold },
                    { label: 'Neither', value: contact.missing, color: STATUS.warn.fg },
                  ]} />
                </div>
              </div>
            </DashCard>
          </>}
          rail={<>
            <DashCard title="Reach & data quality" sub="share of the register">
              <div className="lg-flex lg-col lg-gap-3">
                {reachRows.map((r) => {
                  const p = Math.round((Number(r.value) / total) * 100);
                  return (
                    <div key={r.label}>
                      <div className="lg-flex lg-justify-between lg-items-baseline lg-mb-1 lg-gap-2">
                        <span className="lg-fs-md lg-customer-dashboard__color-blue-750">{r.label}</span>
                        <span className="lg-fs-md lg-fw-700 lg-text-ink lg-tabular">{p}%</span>
                      </div>
                      <span className="lg-block lg-customer-dashboard__band">
                        <span className="lg-block lg-customer-dashboard__span lg-customer-dashboard__span-i1" style={cssVars({ '--lg-customer-dashboard-i1-width': cssPx(`${p}%`), '--lg-customer-dashboard-i1-background': cssPx(r.color) })} />
                      </span>
                    </div>
                  );
                })}
                {k && k.missingContact > 0 && (
                  <div className="lg-fs-sm lg-mt-1 lg-customer-dashboard__box lg-customer-dashboard__div-i2" style={cssVars({ '--lg-customer-dashboard-i2-color': cssPx(STATUS.warn.fg), '--lg-customer-dashboard-i2-background': cssPx(STATUS.warn.bg) })}>
                    {k.missingContact} customer{k.missingContact === 1 ? '' : 's'} ({Math.round((k.missingContact / total) * 100)}%) have no email or mobile — clean these up from the Customers list.
                  </div>
                )}
              </div>
            </DashCard>
            <DashCard title="By customer type">
              {byType.length ? (
                <div className="lg-flex lg-col lg-gap-2">
                  {byType.map((t, i) => (
                    <div key={t.type} className="lg-flex lg-items-center lg-gap-3 lg-fs-md">
                      <span className="lg-shrink-0 lg-nowrap lg-customer-dashboard__span-2" title={t.type}>{t.type}</span>
                      <span className="lg-flex-1 lg-customer-dashboard__band-2">
                        <span className="lg-block lg-customer-dashboard__span lg-customer-dashboard__span-i3" style={cssVars({ '--lg-customer-dashboard-i3-width': cssPx(`${(Number(t.count) / typeMax) * 100}%`), '--lg-customer-dashboard-i3-background': cssPx(TYPE_COLORS[i % TYPE_COLORS.length]) })} />
                      </span>
                      <b className="lg-text-right lg-text-ink lg-tabular lg-customer-dashboard__width-30px">{t.count}</b>
                    </div>
                  ))}
                </div>
              ) : <div className="lg-text-muted lg-fs-md">No customer types configured.</div>}
            </DashCard>
          </>}
        />
        <div>
          <ShortcutGrid items={[
            { label: 'Create Customer', icon: 'person-plus', onClick: () => onAction('create') },
            { label: 'Search Customers', icon: 'search', onClick: () => onAction('search') },
            { label: 'Merge Customers', icon: 'users', onClick: () => onAction('merge') },
            { label: 'Duplicate Detection', icon: 'eye', onClick: () => onAction('settings') },
            { label: 'Import / Export', icon: 'download', onClick: () => onAction('export') },
          ]} />
        </div>
      </>}
    </div>
  );
}
