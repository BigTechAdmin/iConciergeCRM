import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { MUT, fmtDateTime, fmtMoney, cssVars, cssPx } from './ui';
import './styles/screens/batch1.css';

/* =============================================================================
 * MigrationReadiness — "did we forget anything?", answered in sentences.
 *
 * This is the screen a council manager looks at to decide whether they can go
 * live. Every individual load can have succeeded and the answer can still be no:
 * the council is still called Demo Regional Council, no financial year covers
 * today, 12,004 properties have no owner, four positions approve each other in a
 * circle, the shipped administrator is still enabled with the password printed
 * in the README.
 *
 * ---- Why it is not just a list --------------------------------------------
 * There are 32 items in 7 groups on a demo install and most of them are fine.
 * Rendered as one undifferentiated wall, the three that will actually stop a
 * go-live are three rows among thirty-two, and the work behind the checks is
 * wasted. So:
 *
 *   • `fail` is unmissable — a card of its own, a red edge, the full sentence,
 *     and the button that goes to the screen that fixes it.
 *   • `warn` is the same shape in amber. It will work; it is not right.
 *   • `ok` is QUIET. One line, a tick, the sentence truncated. It is there to be
 *     counted and skimmed, not read. Clicking it opens the sentence.
 *   • `skip` RECEDES further still — greyed, and stated as "nothing to check
 *     yet" rather than as a pass. A module a council has not started is not
 *     failing, and painting it red (or green) is how people learn to ignore the
 *     page.
 *
 * The filter chips exist for the two ways this page is used: "show me what is
 * wrong" the week before go-live, and "show me everything you checked" when
 * somebody has to sign it off.
 *
 * `fixHref` is a hash path the API chose (`#/admin/users`). The staff app does
 * not use hash routing, so App.tsx maps them onto its own navigation and passes
 * `resolveFix`, which hands back the action for a target it knows — or null. An
 * item whose target this build has no screen for shows no button at all, which
 * is better than a button that goes nowhere.
 * ===========================================================================*/

type State = 'ok' | 'warn' | 'fail' | 'skip';
type Item = { key: string; label: string; state: State; detail: string; count?: number; fixHref?: string };
type Group = { key: string; label: string; items: Item[] };

const LOOK: Record<State, { word: string; edge: string; fg: string; tint: string; bd: string; mark: string }> = {
  fail: { word: 'Will not work', edge: 'var(--lg-danger)', fg: 'var(--lg-red-650-4)', tint: 'var(--lg-grey-50-13)', bd: 'var(--lg-red-150)', mark: '✕' },
  warn: { word: 'Worth fixing', edge: 'var(--lg-amber-600)', fg: 'var(--lg-amber-750-2)', tint: 'var(--lg-grey-50-2)', bd: 'var(--lg-amber-200)', mark: '!' },
  ok: { word: 'In order', edge: 'transparent', fg: 'var(--lg-green-750)', tint: 'var(--lg-white)', bd: 'var(--lg-page)', mark: '✓' },
  skip: { word: 'Nothing to check yet', edge: 'transparent', fg: MUT, tint: 'var(--lg-white)', bd: 'var(--lg-page)', mark: '–' },
};
const LOUD: State[] = ['fail', 'warn'];

type Filter = 'all' | 'attention' | 'ok' | 'skip';
const FILTERS: Array<{ key: Filter; label: string; states: State[] }> = [
  { key: 'all', label: 'Everything', states: ['fail', 'warn', 'ok', 'skip'] },
  { key: 'attention', label: 'Needs attention', states: ['fail', 'warn'] },
  { key: 'ok', label: 'In order', states: ['ok'] },
  { key: 'skip', label: 'Not applicable', states: ['skip'] },
];

export type FixResolver = (href: string) => (() => void) | null;

export function ReadinessPanel({ resolveFix }: { resolveFix?: FixResolver }) {
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<Record<string, boolean>>({});

  async function load() {
    setBusy(true); setError(null);
    try { setData(await api.migReadiness()); }
    catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  }
  useEffect(() => { load(); }, []);

  const groups: Group[] = data?.groups ?? [];
  const sum = data?.summary;
  const want = FILTERS.find((f) => f.key === filter)!.states;
  const shown = groups
    .map((g) => ({ ...g, items: g.items.filter((i) => want.includes(i.state)) }))
    .filter((g) => g.items.length);

  const ready = sum?.readyToGoLive === true;

  return (
    <div>
      <div className="lg-fs-2xl lg-fw-700 lg-text-ink lg-mb-1">Are we ready to go live?</div>
      <Lead tone="plain" className="lg-migration-readiness__lead-i1">
        Everything the loads themselves cannot tell you: whether this is still the demonstration council, whether a
        financial year covers today, whether the properties have owners, whether approvals can route, and whether the
        opening balances tie. Each line names the screen that fixes it.
      </Lead>

      {error && <div className="lg-err" role="alert">{error}</div>}

      {sum && (
        <div role="status" className="lg-flex lg-items-start lg-gap-4 lg-mb-4 lg-migration-readiness__box-rounded-padded lg-migration-readiness__div-i2" style={cssVars({ '--lg-migration-readiness-i2-background': cssPx(ready ? (sum.warn ? 'var(--lg-grey-50-2)' : 'var(--lg-success-wash)') : 'var(--lg-grey-50-13)'), '--lg-migration-readiness-i2-border': cssPx(`1px solid ${ready ? (sum.warn ? 'var(--lg-amber-200)' : 'var(--lg-green-200-3)') : 'var(--lg-red-150)'}`) })}>
          <span aria-hidden="true" className="lg-fs-2xl lg-migration-readiness__text-lh1 lg-migration-readiness__span-i3" style={cssVars({ '--lg-migration-readiness-i3-color': cssPx(ready ? (sum.warn ? 'var(--lg-amber-750-2)' : 'var(--lg-green-750)') : 'var(--lg-red-650-4)') })}>
            {ready ? (sum.warn ? '!' : '✓') : '✕'}
          </span>
          <div className="lg-migration-readiness__div-i4">
            <div className="lg-fs-lg lg-fw-700 lg-migration-readiness__div-i5" style={cssVars({ '--lg-migration-readiness-i5-color': cssPx(ready ? (sum.warn ? 'var(--lg-amber-750-2)' : 'var(--lg-green-750)') : 'var(--lg-red-650-4)') })}>
              {ready
                ? (sum.warn ? 'Nothing here will stop the system working' : 'Everything checked here is in order')
                : 'Not ready to go live yet'}
            </div>
            <div className="lg-fs-md lg-mt-1 lg-migration-readiness__box-blue-750">{sum.note}</div>
            <div className="lg-fs-sm lg-text-muted lg-mt-2">
              {sum.total} checks · {sum.fail} will not work · {sum.warn} worth fixing · {sum.ok} in order · {sum.skip} not applicable
              {data?.checkedAt && <> · checked {fmtDateTime(data.checkedAt)}</>}
            </div>
          </div>
        </div>
      )}

      <div className="lg-flex lg-items-center lg-gap-3 lg-wrap lg-mb-4">
        <div role="group" aria-label="Show which checks" className="lg-seg lg-mb-0" >
          {FILTERS.map((f) => {
            const n = groups.flatMap((g) => g.items).filter((i) => f.states.includes(i.state)).length;
            return (
              <button key={f.key} type="button" className={`lg-seg-btn${filter === f.key ? ' lg-seg-btn--on' : ''}`}
                aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                {f.label} ({n})
              </button>
            );
          })}
        </div>
        <button type="button" className="lg-btn--ghost" disabled={busy} onClick={load}>{busy ? 'Checking…' : 'Re-check'}</button>
      </div>

      {!data && !error && <div className="lg-text-muted">{busy ? 'Checking…' : '—'}</div>}

      {shown.map((g) => {
        const bad = g.items.filter((i) => LOUD.includes(i.state)).length;
        return (
          <section key={g.key} aria-label={g.label} className="lg-mb-5">
            <div className="lg-flex lg-items-baseline lg-gap-3 lg-migration-readiness__box-spaced">
              <h2 className="lg-group-head lg-m-0" >{g.label}</h2>
              <span className={`lg-fs-sm ${(bad) ? 'lg-migration-readiness__span-i6--v1a' : 'lg-migration-readiness__span-i6--v1b'}`}>
                {bad ? `${bad} need${bad === 1 ? 's' : ''} attention` : `${g.items.length} checked`}
              </span>
            </div>
            <div className="lg-flex lg-col lg-gap-2">
              {g.items.map((it) => LOUD.includes(it.state)
                ? <LoudItem key={it.key} item={it} resolveFix={resolveFix} />
                : <QuietItem key={it.key} item={it} open={!!open[it.key]} onToggle={() => setOpen((o) => ({ ...o, [it.key]: !o[it.key] }))} />)}
            </div>
          </section>
        );
      })}

      {data && !shown.length && (
        <div className="lg-text-muted lg-italic lg-migration-readiness__box-padded">
          Nothing in this view. {filter === 'attention' ? 'Nothing needs attention — every check either passed or does not apply yet.' : 'Try another filter.'}
        </div>
      )}
    </div>
  );
}

/** A `fail` or a `warn`: the full sentence, an edge you cannot miss, and the
 *  button that goes to the screen that fixes it. */
function LoudItem({ item, resolveFix }: { item: Item; resolveFix?: FixResolver }) {
  const look = LOOK[item.state];
  const fix = item.fixHref && resolveFix ? resolveFix(item.fixHref) : null;
  return (
    <div className="lg-flex lg-gap-3 lg-migration-readiness__box-rounded-padded-2 lg-migration-readiness__div-i7" style={cssVars({ '--lg-migration-readiness-i7-background': cssPx(look.tint), '--lg-migration-readiness-i7-border': cssPx(`1px solid ${look.bd}`), '--lg-migration-readiness-i7-border-left': cssPx(`4px solid ${look.edge}`) })}>
      <span aria-hidden="true" className="lg-fs-lg lg-fw-700 lg-migration-readiness__text-lh20 lg-migration-readiness__span-i8" style={cssVars({ '--lg-migration-readiness-i8-color': cssPx(look.fg) })}>{look.mark}</span>
      <div className="lg-flex-1 lg-migration-readiness__div-i4">
        <div className="lg-flex lg-items-center lg-gap-2 lg-wrap">
          <span className="lg-fs-base lg-fw-700 lg-text-ink">{item.label}</span>
          <span className="lg-fs-xs lg-fw-700 lg-uppercase lg-migration-readiness__text-bg-white-rounded lg-migration-readiness__span-i10" style={cssVars({ '--lg-migration-readiness-i10-color': cssPx(look.fg), '--lg-migration-readiness-i10-border': cssPx(`1px solid ${look.bd}`) })}>
            {look.word}
          </span>
          {typeof item.count === 'number' && item.count > 0 && (
            <span className="lg-fs-sm lg-fw-600 lg-migration-readiness__span-i11" style={cssVars({ '--lg-migration-readiness-i11-color': cssPx(look.fg) })}>{item.count.toLocaleString()}</span>
          )}
        </div>
        <div className="lg-fs-md lg-mt-1 lg-migration-readiness__box-blue-750-lh1_5">{item.detail}</div>
        {fix && (
          <button type="button" className="lg-btn--ghost lg-mt-2" aria-label={`Fix this — ${item.label}`} onClick={fix}>
            Fix this ›
          </button>
        )}
      </div>
    </div>
  );
}

/** An `ok` or a `skip`: one quiet line. It exists to be counted and skimmed —
 *  the sentence is one click away for anybody who wants it. */
function QuietItem({ item, open, onToggle }: { item: Item; open: boolean; onToggle: () => void }) {
  const look = LOOK[item.state];
  const faded = item.state === 'skip';
  return (
    <div className="lg-migration-readiness__box-bg-white-rounded lg-migration-readiness__div-i12" style={cssVars({ '--lg-migration-readiness-i12-border': cssPx(`1px solid ${look.bd}`) })}>
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="lg-flex lg-items-center lg-gap-3 lg-w-full lg-text-left lg-pointer lg-migration-readiness__btn-min-h32-bg-clear">
        <span aria-hidden="true" className={`lg-fs-md lg-fw-700 lg-migration-readiness__text-w12 lg-migration-readiness__span-i13 ${(faded) ? 'lg-migration-readiness__span-i13--v1a' : 'lg-migration-readiness__span-i13--v1b'}`} style={cssVars({ '--lg-migration-readiness-i13-color': cssPx(look.fg) })}>{look.mark}</span>
        <span className={`lg-fs-md lg-fw-600 lg-nowrap ${(faded) ? 'lg-migration-readiness__span-i14--v1a' : 'lg-migration-readiness__span-i14--v1b'}`}>{item.label}</span>
        <span title={item.detail} className={`lg-fs-md lg-text-muted lg-flex-1 lg-migration-readiness__text-clip-ellipsis lg-migration-readiness__span-i15 ${(open) ? 'lg-migration-readiness__span-i15--v1a' : 'lg-migration-readiness__span-i15--v1b'}`}>
          {item.detail}
        </span>
        <span aria-hidden="true" className="lg-fs-xs lg-text-muted">{open ? '▴' : '▾'}</span>
      </button>
      {open && <div className="lg-fs-md lg-migration-readiness__box-blue-750-lh1_5-2">{item.detail}</div>}
    </div>
  );
}

/** The ledger half of the final step: every migrated sub-ledger against its
 *  general-ledger control account, and whether the trial balance is in balance.
 *  Kept beside the checklist because it answers a different question — the
 *  checklist asks "did we forget anything", this asks "does it add up". */
export function LedgerPanel({ status, busy, onRefresh }: { status: any; busy: boolean; onRefresh: () => void }) {
  const rec = status?.reconciliations || {};
  const line = (label: string, r: any, kind: 'control' | 'assets') => {
    if (!r) return null;
    const ok = r.matched;
    return (
      <div className="lg-flex lg-items-start lg-gap-3 lg-migration-readiness__box-rule-bottom-padded">
        <span aria-hidden="true" className={`lg-fs-lg ${(ok) ? 'lg-migration-readiness__span-i16--v1a' : 'lg-migration-readiness__span-i16--v1b'}`}>{ok ? '✓' : '!'}</span>
        <div className="lg-flex-1">
          <div className="lg-fw-600 lg-fs-base">{label} <span className="lg-text-muted lg-fw-400">(control {r.tiesToAccount})</span></div>
          <div className="lg-fs-md lg-text-muted">
            {kind === 'assets'
              ? <>Ledger carrying {fmtMoney(r.glCarrying)} · register {fmtMoney(r.registerCarrying)}</>
              : <>Control {fmtMoney(r.controlBalance)} · sub-ledger {fmtMoney(r.subledger)}</>}
          </div>
          {r.note && <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.note}</div>}
        </div>
      </div>
    );
  };
  return (
    <div className="lg-mt-7 lg-pt-5 lg-migration-readiness__box-rule-top">
      <div className="lg-fs-lg lg-fw-700 lg-text-ink lg-mb-1">Do the opening balances add up?</div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">
        Every migrated sub-ledger should tie to its general-ledger control account, and the trial balance should be in balance.
      </div>
      {!status ? <div className="lg-text-muted">{busy ? 'Checking…' : '—'}</div> : (
        <>
          <div role="status" className={`lg-inline-block lg-mb-3 lg-fs-base lg-fw-700 lg-migration-readiness__box-rounded-padded-3 lg-migration-readiness__div-i17 ${(status.allMatched && status.trialBalanced) ? 'lg-migration-readiness__div-i17--v1a' : 'lg-migration-readiness__div-i17--v1b'}`} style={cssVars({ '--lg-migration-readiness-i17-border': cssPx(`1px solid ${status.allMatched && status.trialBalanced ? 'var(--lg-green-200-3)' : 'var(--lg-amber-200)'}`) })}>
            {status.trialBalanced ? '✓ Trial balance is in balance' : 'Trial balance is out'} · {status.allMatched ? 'ledgers reconciled' : 'review the flags below'}
          </div>
          <div className="lg-migration-readiness__box-bordered-rounded">
            {line('Rate assessments', rec.rates, 'control')}
            {line('Sundry debtors (AR)', rec.debtors, 'control')}
            {line('Creditors (AP)', rec.creditors, 'control')}
            {line('Fixed assets', rec.assets, 'assets')}
          </div>
          {status.counts && (
            <div className="lg-flex lg-wrap lg-gap-2 lg-mt-3">
              {Object.entries(status.counts).map(([k, v]) => (
                <div key={k} className="lg-fs-md lg-migration-readiness__box-bg-brand-wash-bordered">
                  <b>{Number(v).toLocaleString()}</b> <span className="lg-text-muted lg-capitalize">{k}</span>
                </div>
              ))}
            </div>
          )}
          <div className="lg-mt-4">
            <button type="button" className="lg-btn--ghost" disabled={busy} onClick={onRefresh}>{busy ? 'Refreshing…' : 'Re-check the ledger'}</button>
          </div>
        </>
      )}
      <div className="lg-fs-sm lg-text-muted lg-mt-3">
        Loaded through <span className="lg-text-brand">Set Up Your Council</span>; a sub-ledger that does not tie is the first thing an auditor tests.
      </div>
    </div>
  );
}
