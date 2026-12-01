import React, { useEffect, useState } from 'react';
import { fmtDate, fmtDateTime } from './ui';
import { lcQuery, QueryDef, QueryDetail, RunResult, QuerySource, ChartType } from './api';
import { ExportMenu } from './ExportMenu';
import { ReportChart, chartPoints } from './ReportChart';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useConfirm } from './Dialog';
import './styles/screens/batch1.css';
/* =============================================================================
 * QueryBuilder — the visual query / list designer (Phase 5).
 *
 * An administrator picks an allow-listed data source, chooses columns, filters
 * and sorting, previews the result, and drafts / publishes / rolls back — with no
 * SQL. The backend turns the definition into PARAMETERISED SQL from an allow-list
 * (see lowcode.query.ts). Published lists render for staff under "Reports".
 * ===========================================================================*/


type Catalogue = { operators: string[]; sources: QuerySource[] };

/* THE KEY IS MADE FROM THE TITLE (11 November, Changes for Claude v1: "The Key
   option is confusing when naming the lists. Can the key be automatically
   generated from the List title"). Lower case, words joined by underscores, and
   a number added when another list already has it. A saved list keeps its key,
   because a schedule or a menu entry may already point at it. */
export function keyFromTitle(title: string, taken: string[]): string {
  let base = String(title || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50);
  if (!base) base = 'list';
  if (!/^[a-z]/.test(base)) base = `list_${base}`;
  let k = base; let n = 2;
  const used = new Set(taken.map((x) => x.toLowerCase()));
  while (used.has(k)) k = `${base}_${n++}`;
  return k;
}
const emptyDef = (source: string): QueryDef => ({ source, columns: [], filters: [], sort: [], limit: 100 });

export function QueryBuilder({ canEdit }: { canEdit: boolean }) {
  const [cat, setCat] = useState<Catalogue | null>(null);
  const [list, setList] = useState<any[]>([]);
  const [detail, setDetail] = useState<QueryDetail | null>(null);
  const [key, setKey] = useState(''); const [name, setName] = useState('');
  const [def, setDef] = useState<QueryDef | null>(null);
  const [preview, setPreview] = useState<RunResult | null>(null);
  /* TWO states and TWO regions, not one state coloured by a `kind`. A single
   * banner that paints itself green or red from a flag is one careless edit away
   * from announcing a refused publish as a confirmation, and it already read as
   * one to anybody not looking at the colour. A confirmation goes in `msg` and is
   * only ever green; a refusal goes in `err` and is only ever a red alert. */
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  const loadList = () => lcQuery.list().then(setList).catch((e) => setErr(e.message));
  // The catalogue load had no catch at all, so a refused or failed request left
  // the designer with an empty source list and nothing said about why, and the
  // rejection surfaced only in the browser console.
  useEffect(() => { lcQuery.catalogue().then(setCat).catch((e: any) => setErr(e.message || String(e))); loadList(); }, []);

  const src = cat?.sources.find((s) => s.code === def?.source);
  /* Every column the list can show: the source's own, then those of any related
     table brought in (11 November). */
  const allCols = [...(src?.columns || []), ...((src?.relations || []).filter((r) => (def?.joins || []).includes(r.fk)).flatMap((r) => r.columns))];
  const [colFilter, setColFilter] = useState('');
  const effectiveKey = detail ? key : keyFromTitle(name, list.map((q) => q.key));

  const open = async (k: string) => {
    setMsg(null); setErr(null); setPreview(null);
    const d = await lcQuery.get(k); setDetail(d); setKey(d.key); setName(d.name);
    setDef((d.draft || d.published)?.definition || emptyDef(d.sourceCode));
  };
  /* `open` still throws, because doPublish and doUnpublish re-open the list after
     writing and their own catch has to see a failed reload. This is the version
     the list card uses: clicking a list used to swallow a refusal into an
     unhandled rejection, so the card simply did nothing and said nothing. */
  const openFromList = (k: string) => { open(k).catch((e: any) => setErr(e.message || String(e))); };
  const newQuery = () => { setDetail(null); setKey(''); setName('New list'); setDef(emptyDef(cat?.sources[0]?.code || 'service_requests')); setPreview(null); setMsg(null); setErr(null); };

  const patch = (p: Partial<QueryDef>) => setDef((d) => ({ ...(d as QueryDef), ...p }));
  const toggleCol = (c: string) => setDef((d) => { const cols = new Set(d!.columns || []); cols.has(c) ? cols.delete(c) : cols.add(c); return { ...d!, columns: (allCols.map((x) => x.key).filter((k) => cols.has(k))) }; });
  const toggleJoin = (fk: string) => setDef((d) => {
    const on = (d!.joins || []).includes(fk);
    const joins = on ? (d!.joins || []).filter((x) => x !== fk) : [...(d!.joins || []), fk];
    // Taking related data away takes its columns, filters and sorts with it.
    const keep = (k: string) => !on || !k.startsWith(`${fk}__`);
    return { ...d!, joins, columns: (d!.columns || []).filter(keep), filters: (d!.filters || []).filter((f) => keep(f.field)), sort: (d!.sort || []).filter((x) => keep(x.field)),
      groupBy: d!.groupBy && !keep(d!.groupBy) ? undefined : d!.groupBy };
  });

  const doPreview = async () => { try { setPreview(await lcQuery.preview(def!)); setMsg(null); setErr(null); } catch (e: any) { setErr(e.message); } };
  const doSave = async () => {
    if (!name.trim()) { setMsg(null); setErr('Give the list a title.'); return; }
    const k = effectiveKey;
    setBusy(true); setErr(null); try { const d = await lcQuery.saveDraft({ key: k, name, definition: def! }); setDetail(d); setKey(d.key || k); setErr(null); setMsg('Draft saved.'); loadList(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const doPublish = async () => { if (!name.trim()) { setErr('Give the list a title.'); return; } const k = effectiveKey; setBusy(true); setErr(null); try { await lcQuery.saveDraft({ key: k, name, definition: def! }); const r = await lcQuery.publish(k); await open(k); setErr(null); setMsg(`Published version ${r.version}.`); loadList(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const doUnpublish = async () => {
    if (await ask({
      title: 'Take this list off Reports?',
      consequence: 'Staff stop seeing it under Reports from now on. The list itself stays saved here with its definition and its published version, so you can publish it again whenever you like.',
      confirmLabel: 'Take it off Reports',
    }) === null) return;
    setBusy(true); setErr(null); try { await lcQuery.unpublish(key); await open(key); loadList(); setErr(null); setMsg('Unpublished.'); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const doDelete = async () => {
    if (await ask({
      title: 'Permanently delete this list?',
      consequence: 'The list is removed altogether: its columns, filters and sorting, its draft and every published version. It disappears from Reports for staff and there is no way to get it back, so it would have to be built again from scratch. To take it off Reports and keep it, use Unpublish instead.',
      confirmLabel: 'Delete the list',
      danger: true,
    }) === null) return;
    setBusy(true); setErr(null); setMsg(null); try { await lcQuery.remove(key); setDetail(null); setKey(''); setName(''); setDef(null); loadList(); } catch (e: any) { setErr(e.message); setBusy(false); } };

  /* ---- The screen heading -------------------------------------------------
     Both views used to open with an <h2> (the list) or with no heading at all
     (the designer), and neither had an <h1>. a11y.ts takes the document title
     from `main h1` and gives up when there is none, so opening Query Builder
     left the browser tab naming the screen you came from. The shared title bar
     is what every other menu-launched screen uses. */
  if (!def) {
    return (
      <div className="lg-app">
        <ScreenTitleBar {...moduleHeader('Query Builder')} />
        <div className="lg-p-6">
          {msg && <div role="status" className="lg-banner lg-mb-3" >{msg}</div>}
          {err && <div className="lg-err" role="alert">{err}</div>}
          {/* LEFT DEAD DELIBERATELY: `cat` is the CATALOGUE of fields a list can be
              built from, read from the server, not something anybody fills in. It
              is null only while that read is in flight or after it failed, and the
              failure is the red sentence directly above this button. A new list
              with no catalogue behind it would be a builder with nothing to
              build from. */}
          {canEdit && <button className="lg-mb-4 lg-query-builder__button-i3" onClick={newQuery} title="The list of fields a query is built from has not loaded yet." disabled={!cat}>+ New list</button>}
          <div className="lg-grid lg-gap-3 lg-query-builder__box-max-w680">
            {list.map((q) => (
              /* A <div onClick> here meant a saved list could only be opened with
                 a mouse, WCAG 2.1.1 Keyboard, Level A. Flush-styled <button>. */
              <button type="button" key={q.key} onClick={() => openFromList(q.key)} className="lg-pointer lg-flex lg-justify-between lg-items-center lg-gap-3 lg-text-left lg-w-full lg-p-4 lg-query-builder__btn-bg-white-bordered">
                <span>
                  <span className="lg-block lg-fw-700">{q.name}</span>
                  <span className="lg-block lg-text-muted lg-fs-sm">{q.key} · {q.sourceCode}</span>
                </span>
                <span className={`lg-fw-700 lg-fs-sm ${(q.publishedVersion) ? 'lg-query-builder__span-i1--v1a' : 'lg-query-builder__span-i1--v1b'}`}>{q.publishedVersion ? `published v${q.publishedVersion}` : 'draft only'}</span>
              </button>
            ))}
            {list.length === 0 && <div className="lg-text-muted">No lists yet.</div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="lg-app">
      {confirmNode}
      <ScreenTitleBar {...moduleHeader('Query Builder', name || 'List')} />
      <div className="lg-p-6">
      <div className="lg-flex lg-justify-between lg-items-center lg-gap-3 lg-mb-3 lg-wrap">
        <div className="lg-flex lg-gap-3 lg-items-center">
          <button className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-2" onClick={() => { setDef(null); setDetail(null); setKey(''); setName(''); loadList(); }}>← Lists</button>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="List name" className="lg-fw-700 lg-fs-md lg-query-builder__input-w200-bordered" disabled={!canEdit} />
          <span className="lg-fs-sm lg-text-muted" title="Made from the title. A saved list keeps its key.">Key: {effectiveKey}</span>
          {detail?.published && <span className="lg-fw-700 lg-fs-sm lg-query-builder__text-green-750">published v{detail.published.version}</span>}
        </div>
        {canEdit && (
          <div className="lg-flex lg-gap-2">
            <button className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-2" onClick={doPreview}>Preview</button>
            <button className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-2" onClick={doSave} disabled={busy}>Save draft</button>
            <button className="lg-query-builder__button-i4" onClick={doPublish} disabled={busy}>Publish</button>
            {detail?.published && <button className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-2" onClick={doUnpublish} disabled={busy}>Unpublish</button>}
            {detail && <button className="lg-text-danger lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-3" onClick={doDelete} disabled={busy}>Delete</button>}
          </div>
        )}
      </div>
      {msg && <div role="status" className="lg-banner lg-mb-3" >{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}

      <div className="lg-grid lg-gap-4 lg-items-start lg-query-builder__div-i2">
        <div className="lg-p-4 lg-query-builder__box-bg-white-bordered">
          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-mb-3 lg-query-builder__box-tracked">Data source</div>
          <select className="lg-w-full lg-mb-4 lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit || !!detail} value={def.source} onChange={(e) => setDef(emptyDef(e.target.value))}>
            {cat?.sources.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
          </select>

          {(src?.relations || []).length > 0 && (<>
            <div className="lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-mb-2 lg-query-builder__box-tracked">Related data</div>
            <div className="lg-fs-sm lg-text-muted lg-mb-2">Bring in the columns of a related record, such as the customer or the property this row belongs to.</div>
            <div className="lg-flex lg-wrap lg-gap-2 lg-mb-4">
              {(src?.relations || []).map((rel) => (
                <label key={rel.fk} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-query-builder__label-bordered-rounded">
                  <input type="checkbox" disabled={!canEdit} checked={(def.joins || []).includes(rel.fk)} onChange={() => toggleJoin(rel.fk)} /> {rel.label}
                </label>
              ))}
            </div>
          </>)}
          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-mb-3 lg-query-builder__box-tracked">Columns</div>
          <div className="lg-flex lg-gap-2 lg-items-center lg-mb-2 lg-wrap">
            <input className="lg-fs-md lg-query-builder__select-bordered-rounded" aria-label="Find a column" placeholder="Find a column" value={colFilter} onChange={(e) => setColFilter(e.target.value)} />
            {canEdit && <button type="button" className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-2" onClick={() => patch({ columns: allCols.map((c) => c.key) })}>Select all</button>}
            {canEdit && <button type="button" className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-2" onClick={() => patch({ columns: [] })}>Clear</button>}
            <span className="lg-fs-sm lg-text-muted">{(def.columns || []).length} of {allCols.length} chosen</span>
          </div>
          <div className="lg-flex lg-wrap lg-gap-2 lg-mb-4">
            {allCols.filter((c) => !colFilter.trim() || c.label.toLowerCase().includes(colFilter.trim().toLowerCase())).map((c) => (
              <label key={c.key} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-query-builder__label-bordered-rounded">
                <input type="checkbox" disabled={!canEdit} checked={(def.columns || []).includes(c.key)} onChange={() => toggleCol(c.key)} /> {c.label}
              </label>
            ))}
          </div>

          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-mb-3 lg-query-builder__box-tracked">Filters</div>
          {(def.filters || []).map((f, i) => (
            <div key={i} className="lg-mb-2 lg-p-2 lg-query-builder__box-bordered-rounded">
              <div className="lg-flex lg-gap-2 lg-items-center">
                <select className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} value={f.field} onChange={(e) => patch({ filters: def.filters!.map((x, j) => j === i ? { ...x, field: e.target.value } : x) })}>
                  <option value="">field…</option>{allCols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </select>
                <select className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} value={f.op} onChange={(e) => patch({ filters: def.filters!.map((x, j) => j === i ? { ...x, op: e.target.value } : x) })}>{cat?.operators.map((o) => <option key={o}>{o}</option>)}</select>
                {!f.param && !['empty', 'notEmpty'].includes(f.op) && <input className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} placeholder="value" value={f.value ?? ''} onChange={(e) => patch({ filters: def.filters!.map((x, j) => j === i ? { ...x, value: e.target.value } : x) })} />}
                {canEdit && <button className="lg-text-danger lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-4" aria-label={`Remove filter ${i + 1}`} title="Remove this filter" onClick={() => patch({ filters: def.filters!.filter((_, j) => j !== i) })}><span aria-hidden="true">✕</span></button>}
              </div>
              <div className="lg-flex lg-gap-2 lg-items-center lg-mt-2">
                <label className="lg-fs-sm lg-flex lg-gap-1 lg-items-center">
                  <input type="checkbox" disabled={!canEdit} checked={!!f.param} onChange={(e) => patch({ filters: def.filters!.map((x, j) => j === i ? { ...x, param: e.target.checked } : x) })} /> Ask the user at runtime (search field)
                </label>
                {f.param && <input className="lg-flex-1 lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} placeholder="Search label (e.g. Status)" value={f.label ?? ''} onChange={(e) => patch({ filters: def.filters!.map((x, j) => j === i ? { ...x, label: e.target.value } : x) })} />}
              </div>
            </div>
          ))}
          {canEdit && <button className="lg-mb-4 lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-2" onClick={() => patch({ filters: [...(def.filters || []), { field: src?.columns[0]?.key || '', op: 'eq', value: '' }] })}>+ filter</button>}

          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-mb-3 lg-query-builder__box-tracked">Sort</div>
          {(def.sort || []).map((s, i) => (
            <div key={i} className="lg-flex lg-gap-2 lg-mb-2 lg-items-center">
              <select className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} value={s.field} onChange={(e) => patch({ sort: def.sort!.map((x, j) => j === i ? { ...x, field: e.target.value } : x) })}>
                <option value="">field…</option>{allCols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
              <select className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} value={s.dir} onChange={(e) => patch({ sort: def.sort!.map((x, j) => j === i ? { ...x, dir: e.target.value } : x) })}><option value="asc">asc</option><option value="desc">desc</option></select>
              {canEdit && <button className="lg-text-danger lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-4" aria-label={`Remove sort ${i + 1}`} title="Remove this sort" onClick={() => patch({ sort: def.sort!.filter((_, j) => j !== i) })}><span aria-hidden="true">✕</span></button>}
            </div>
          ))}
          {canEdit && <button className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-2" onClick={() => patch({ sort: [...(def.sort || []), { field: src?.columns[0]?.key || '', dir: 'desc' }] })}>+ sort</button>}

          {/* GROUPING (11 November): one row per value, with a count or a total. */}
          <div className="lg-mt-4 lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-mb-3 lg-query-builder__box-tracked">Group</div>
          <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-2">
            <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">Group by
              <select className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} value={def.groupBy || ''} onChange={(e) => patch({ groupBy: e.target.value || undefined, groupDate: undefined, aggregate: e.target.value ? (def.aggregate || { fn: 'count' }) : undefined })}>
                <option value="">No grouping (one row per record)</option>
                {allCols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
            </label>
            {def.groupBy && ['date', 'datetime'].includes(allCols.find((c) => c.key === def.groupBy)?.type || '') && (
              <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">by
                <select className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} value={def.groupDate || ''} onChange={(e) => patch({ groupDate: (e.target.value || undefined) as any })}>
                  <option value="">each value</option><option value="day">day</option><option value="month">month</option><option value="year">year</option>
                </select>
              </label>
            )}
          </div>
          {def.groupBy && (
            <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-2">
              <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">Show
                <select className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} value={def.aggregate?.fn || 'count'} onChange={(e) => patch({ aggregate: { fn: e.target.value as any, field: e.target.value === 'count' ? undefined : (def.aggregate?.field || allCols.find((c) => c.type === 'number')?.key) } })}>
                  <option value="count">the number of records</option><option value="sum">the total of</option><option value="avg">the average of</option><option value="min">the smallest</option><option value="max">the largest</option>
                </select>
              </label>
              {def.aggregate && def.aggregate.fn !== 'count' && (
                <select className="lg-fs-md lg-query-builder__select-bordered-rounded" aria-label="The number column" disabled={!canEdit} value={def.aggregate.field || ''} onChange={(e) => patch({ aggregate: { ...def.aggregate!, field: e.target.value } })}>
                  <option value="">number column…</option>
                  {allCols.filter((c) => c.type === 'number').map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </select>
              )}
            </div>
          )}

          {/* CHART (11 November): bar, line, pie or donut, with the list or on its own. */}
          <div className="lg-mt-4 lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-mb-3 lg-query-builder__box-tracked">Chart</div>
          <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-2">
            <select className="lg-fs-md lg-query-builder__select-bordered-rounded" aria-label="Chart type" disabled={!canEdit} value={def.chart?.type || ''} onChange={(e) => patch({ chart: e.target.value ? { ...(def.chart || {}), type: e.target.value as ChartType } : null, layout: e.target.value ? (def.layout && def.layout !== 'list' ? def.layout : 'both') : 'list' })}>
              <option value="">No chart</option><option value="bar">Bar chart</option><option value="line">Line chart</option><option value="pie">Pie chart</option><option value="donut">Donut chart</option>
            </select>
            {def.chart && (
              <select className="lg-fs-md lg-query-builder__select-bordered-rounded" aria-label="What the report shows" disabled={!canEdit} value={def.layout || 'both'} onChange={(e) => patch({ layout: e.target.value as any })}>
                <option value="both">Chart and list together</option><option value="chart">Chart only</option><option value="list">List only</option>
              </select>
            )}
          </div>
          {def.chart && !def.groupBy && (
            <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-2">
              <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">Labels from
                <select className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} value={def.chart.label || ''} onChange={(e) => patch({ chart: { ...def.chart!, label: e.target.value || undefined } })}>
                  <option value="">choose…</option>{(def.columns || []).map((k) => <option key={k} value={k}>{allCols.find((c) => c.key === k)?.label || k}</option>)}
                </select>
              </label>
              <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">Values from
                <select className="lg-fs-md lg-query-builder__select-bordered-rounded" disabled={!canEdit} value={def.chart.value || ''} onChange={(e) => patch({ chart: { ...def.chart!, value: e.target.value || undefined } })}>
                  <option value="">choose…</option>{(def.columns || []).filter((k) => allCols.find((c) => c.key === k)?.type === 'number').map((k) => <option key={k} value={k}>{allCols.find((c) => c.key === k)?.label || k}</option>)}
                </select>
              </label>
            </div>
          )}
          {def.chart && !def.groupBy && <div className="lg-fs-sm lg-text-muted lg-mb-2">Tip: group the list (above) to chart a count or a total for each value.</div>}

          <div className="lg-mt-4 lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-mb-3 lg-query-builder__box-tracked">Row limit</div>
          <input type="number" className="lg-fs-md lg-query-builder__input-w100-bordered" disabled={!canEdit} value={def.limit || 100} onChange={(e) => patch({ limit: Number(e.target.value) || 100 })} />
        </div>

        <div className="lg-p-4 lg-query-builder__box-bg-white-bordered">
          <div className="lg-fw-700 lg-text-brand lg-fs-md lg-uppercase lg-mb-3 lg-query-builder__box-tracked">Preview</div>
          <button className="lg-mb-3 lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-query-builder__btn-bg-white-bordered-2" onClick={doPreview}>Run preview</button>
          {preview && <ReportBody result={{ ...preview, name, presentation: presentationFromDef(def) }} />}
          {!preview && <div className="lg-text-muted lg-fs-md">Choose columns, then Run preview to see live data.</div>}
        </div>
      </div>
      </div>
    </div>
  );
}

export function ResultTable({ result }: { result: RunResult }) {
  /* A preview cell holds whatever the chosen column holds, so only the two
     shapes that are unambiguously a date are reformatted: a full ISO timestamp
     and a bare YYYY-MM-DD. Anything else is printed as it came back. An empty
     cell stays blank rather than an em dash — in a grid of arbitrary columns a
     dash reads as a value. */
  const fmt = (v: any) => v == null ? ''
    : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? fmtDateTime(v)
    : typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? fmtDate(v)
    : String(v);
  return (
    <div className="lg-query-builder__box-scroll">
      <div className="lg-text-muted lg-fs-sm lg-mb-2">{result.rows.length} row(s)</div>
      <table className="lg-collapse lg-w-full lg-fs-md">
        <thead><tr>{result.columns.map((c) => <th key={c.key} className="lg-text-left lg-text-brand lg-query-builder__head-rule-bottom-padded">{c.label}</th>)}</tr></thead>
        <tbody>
          {result.rows.map((r, i) => <tr key={i}>{result.columns.map((c) => <td key={c.key} className="lg-query-builder__cell-rule-bottom-padded">{fmt(r[c.key])}</td>)}</tr>)}
          {result.rows.length === 0 && <tr><td colSpan={result.columns.length} className="lg-text-muted lg-p-3">No rows.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/* How a definition says it should be drawn, for the builder's own preview. */
export function presentationFromDef(def: QueryDef): RunResult['presentation'] {
  if (!def.chart?.type) return { chart: null, layout: 'list' };
  return { chart: { type: def.chart.type, label: def.chart.label, value: def.chart.value }, layout: def.layout === 'chart' || def.layout === 'list' ? def.layout : 'both' };
}

/* A REPORT: its chart, its list, or both, with Excel, PDF and CSV (11 November).
   With grouping the chart takes the group and its count or total; without it,
   the label and value columns the designer chose. */
export function ReportBody({ result }: { result: RunResult }) {
  const p = result.presentation || { chart: null, layout: 'list' as const };
  const cols = result.columns;
  const labelKey = p.chart?.label && cols.some((c) => c.key === p.chart!.label) ? p.chart.label : cols[0]?.key;
  const valueKey = cols.some((c) => c.key === '__value') ? '__value'
    : (p.chart?.value && cols.some((c) => c.key === p.chart!.value) ? p.chart.value : cols.find((c) => c.type === 'number')?.key);
  const showChart = !!p.chart && p.layout !== 'list' && !!labelKey && !!valueKey;
  const showList = p.layout !== 'chart' || !showChart;
  const fmtCell = (v: any) => v == null ? null : typeof v === 'number' ? v
    : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? fmtDateTime(v)
    : typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? fmtDate(v) : String(v);
  return (
    <div>
      <div className="lg-flex lg-justify-end lg-mb-2">
        <ExportMenu get={() => ({ title: result.name || 'Report', columns: cols.map((c) => c.label), rows: result.rows.map((r) => cols.map((c) => fmtCell(r[c.key]))) })} />
      </div>
      {showChart && <ReportChart type={p.chart!.type} title={result.name || 'Chart'} points={chartPoints(result.rows, labelKey!, valueKey!)} />}
      {showList && <ResultTable result={result} />}
    </div>
  );
}

