import { useEffect, useMemo, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { INK, StatusChip } from './ui';
import { RegisterHead, RegisterScroll, HeadCol } from './GridChrome';
import { Drawer } from './Drawer';
/* THE ONE MAPPING FORM, AND THROUGH IT THE ONE CLASSIFICATION CONTROL.
 *
 * This step does NOT get a picker of its own and does NOT post a mapping of its
 * own. It mounts the same `MappingForm` Administration → Records Mapping mounts,
 * which mounts the one `ClassificationChooser` and saves through the one
 * `POST /api/disposal/mapping`. A second of either would be a second set of
 * rules about what a heading is and about what shortening a retention means, and
 * db/typemappingtest.js fails if a second one appears anywhere in this app. */
import { MappingForm } from './RecordsMapping';
import { classRef } from './ClassificationChooser';
/* The walked authority load, offered here for the council that runs an authority
 * of its own. Same drawer as Administration → Disposal Authorities. */
import { LoadAuthorityDrawer } from './AuthorityLoad';
import './styles/screens/batch5.css';
/* =============================================================================
 * "SET UP YOUR COUNCIL" → RECORDS. The step that turns a described document into
 * a sentenced one.
 *
 * ---- Why this step exists ---------------------------------------------------
 *
 * The disposal half of LGERP ships finished: ten published NSW authorities with
 * all 1,491 of their classes, a classification scheme, sentencing at capture,
 * holds, two-person disposal, the file model, outcome rules. And
 * `disposal.type_sentence` ships EMPTY on purpose — where a council's records
 * file is a filing decision with a legal instrument behind it, and LGERP making
 * it silently would hand a council a retention nobody chose and nobody could
 * account for to an auditor.
 *
 * So on day one a council has NOTHING MAPPED, and the consequence is the whole
 * point of this screen: every document it stores is DESCRIBED AND NOT SENTENCED.
 * LGERP knows what each file is and has no retention period for it — no class,
 * no due date, nothing that can ever be lawfully destroyed. UNTIL THIS WORK IS
 * DONE THE DISPOSAL HALF OF THE PRODUCT IS DECORATION: the authorities, the
 * runs, the certificates and the holds are all correct and all act on nothing.
 *
 * Nothing was stopping a council doing it. What was missing is that nothing
 * asked: the work lived on Administration → Records Mapping, which a records
 * officer finds by wandering into it, while the screen a council actually works
 * through at cutover had eighteen datasets and not one word about records.
 *
 * ---- Where it sits, and why ------------------------------------------------
 *
 * LAST, after every dataset and before the go-live checklist, because the
 * wizard's order is a dependency order and both of this step's dependencies
 * point that way:
 *
 *   • mapping is only meaningful once the AUTHORITIES are loaded — a mapping to
 *     a class in a half-loaded authority looks finished and authorises nothing,
 *     so the authorities are confirmed at the top of this step rather than
 *     discovered inside the work list;
 *   • sentencing only matters once the DOCUMENTS exist — the scanned material
 *     arrives at step "Scanned Documents & Files", and the number this step can
 *     put on an unmapped type ("2,904 documents nothing can sentence") is only
 *     true after it.
 *
 * ---- Chrome ------------------------------------------------------------------
 * The register header from GridChrome, like every other list in the product:
 * ONE band, one search row inside it, no second search bar above it and no rule
 * above the header row. Brand colour comes from the tokens; amber and red stay
 * literal, because a council rebranding to an amber palette must not turn every
 * warning into decoration.
 * ===========================================================================*/


const nf = (v: any) => Number(v ?? 0).toLocaleString('en-AU');

type SortKey = 'weight' | 'typeLabel' | 'records' | 'unsentencedDocuments';

/**
 * The step. `resolveFix` is the wizard's own hash-path resolver — the same one
 * the readiness checklist uses to turn "#/admin/disposal" into navigation — so
 * this step offers the two screens it hands off to WITHOUT knowing anything
 * about the app's navigation, and offers neither in a build that has no screen
 * for it. A dead "Go to" is worse than none.
 */
export function RecordsStep({ stepNumber, total, canEdit = true, resolveFix, onBack, onNext }: {
  stepNumber: number; total: number; canEdit?: boolean;
  resolveFix?: (href: string) => (() => void) | null;
  onBack: () => void; onNext: () => void;
}) {
  const [data, setData] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [onlyUnmapped, setOnlyUnmapped] = useState(true);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'weight', dir: -1 });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<any | null>(null);
  const [loadAuthority, setLoadAuthority] = useState(false);
  const [reload, setReload] = useState(0);
  const [sentencing, setSentencing] = useState(false);

  useEffect(() => {
    let live = true;
    api.recordsCutover()
      .then((d) => { if (live) { setData(d); setErr(null); } })
      .catch((e: any) => { if (live) setErr(e?.message || String(e)); });
    return () => { live = false; };
  }, [reload]);

  const work: any[] = data?.work ?? [];
  const t = data?.totals ?? {};
  const auth = data?.authorities ?? null;

  /* A stable key for the tick boxes. Two segments joined by "::" — a separator
   * that cannot occur in an entity code or a type code, so two different rows
   * can never collide into one tick. Same key the mapping screen uses. */
  const rowId = (r: any) => `${r.entityCode}::${r.typeKey ?? ''}`;

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let out = work.filter((r) => (!onlyUnmapped || r.unmapped)
      && (!needle
        || String(r.typeLabel ?? '').toLowerCase().includes(needle)
        || String(r.registerLabel ?? '').toLowerCase().includes(needle)
        || String(r.grouping ?? '').toLowerCase().includes(needle)
        || String(r.typeKey ?? '').toLowerCase().includes(needle)));
    /* 'weight' is the SERVER'S order — not mapped first, then by the documents
     * nothing can sentence, then by how many records the type carries. It is the
     * order the work should be done in and it is computed where the numbers are,
     * so this screen does not get to have a second opinion about it. The other
     * three sorts are a person asking a different question of the same list. */
    if (sort.key !== 'weight') {
      const val = (r: any) => (sort.key === 'typeLabel' ? String(r.typeLabel ?? '') : Number(r[sort.key] ?? 0));
      out = [...out].sort((a, b) => {
        const x = val(a), y = val(b);
        const c = typeof x === 'string' ? x.localeCompare(y as string) : (x as number) - (y as number);
        return c * sort.dir;
      });
    }
    return out;
  }, [work, q, onlyUnmapped, sort]);

  const selected = rows.filter((r) => sel.has(rowId(r)));
  /* A mapping belongs to ONE register: it is keyed on (entity_code, type_key),
   * and one save writes one classification across the type keys of a single
   * entity. Mixing registers in a selection would be a save that cannot be
   * expressed, so the button says so rather than failing on the way out. */
  const selectedEntities = new Set(selected.map((r) => r.entityCode));
  const toggle = (r: any) => setSel((s) => {
    const n = new Set(s); const k = rowId(r);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });

  const sortBtn = (key: SortKey) => ({
    onSort: () => setSort((s) => (s.key === key ? { key, dir: (s.dir === 1 ? -1 : 1) as 1 | -1 } : { key, dir: key === 'typeLabel' ? 1 : -1 })),
    sortDir: sort.key === key ? (sort.dir === 1 ? 'asc' as const : 'desc' as const) : null,
  });

  const cols: HeadCol[] = [
    { key: 'sel', label: '', srLabel: 'Select for bulk mapping', width: 44 },
    { key: 'type', label: 'Record type', ...sortBtn('typeLabel'),
      /* THE ONE SEARCH ON THIS STEP, in the header band where every other
         register in the product puts it. There is no second box above it. */
      filter: <input className="lg-filter-input" value={q} onChange={(e) => setQ(e.target.value)}
        placeholder="Search record types" aria-label="Search record types and registers" /> },
    { key: 'records', label: 'Records', align: 'right', width: 96, ...sortBtn('records') },
    { key: 'unsentenced', label: 'Not sentenced', align: 'right', width: 118, ...sortBtn('unsentencedDocuments') },
    { key: 'mapping', label: 'Files at', width: 250 },
    { key: 'schedule', label: 'Kept for' },
  ];

  const openOne = (r: any) => setEdit({
    entityCode: r.entityCode,
    types: [{ typeKey: r.typeKey, typeLabel: r.typeLabel }],
    initial: r.mapping,
    unsentenced: Number(r.unsentencedDocuments ?? 0),
    records: Number(r.records ?? 0),
  });

  const goDisposal = resolveFix?.('#/admin/disposal') ?? null;
  const goMapping = resolveFix?.('#/admin/records-mapping') ?? null;

  return (
    <>
      <div className="lg-fs-sm lg-text-muted lg-uppercase lg-migration-records__records-step-box">Step {stepNumber} of {total}</div>
      <h2 className="lg-fs-2xl lg-fw-700 lg-text-ink lg-migration-records__records-step-heading">Records — where things file, and how long they are kept</h2>

      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}

      {/* ---- WHAT THIS STEP NEEDS FIRST, said the way every other step says it. */}
      {auth && (auth.disposalBlocked
        ? (
          <div role="status" className="lg-migration-records__div-i7">
            <b>{auth.blocking.length === 1 ? 'One authority cannot authorise a disposal.' : `${auth.blocking.length} authorities cannot authorise a disposal.`}</b>{' '}
            Mapping a record type to a class in an authority whose class list is not fully loaded produces a mapping that
            looks finished and authorises nothing — so load those class lists before doing the work below.
            <ul className="lg-p-0 lg-migration-records__records-step-list">
              {auth.blocking.map((b: any) => <li key={b.number} className="lg-mb-1">{b.reason}</li>)}
            </ul>
            {goDisposal && (
              <div className="lg-mt-2">
                <button type="button" className="lg-btn--sm" onClick={goDisposal}>Go to Disposal Authorities ›</button>
              </div>
            )}
          </div>
        ) : (
          <div className="lg-fs-sm lg-mb-3 lg-migration-records__records-step-box-2">
            ✓ {auth.inForce} retention and disposal {auth.inForce === 1 ? 'authority is' : 'authorities are'} in force with
            their class lists fully loaded{auth.localGovernment ? ', including FA450 — the functional authority for local government, which is what this council\'s own business records are sentenced under' : ''}.
            So there is something for a mapping to point at.
          </div>
        ))}

      {/* ---- WHY THIS STEP IS HERE AT ALL ---------------------------------- */}
      <Lead>
        iConciergeCRM ships the ten published NSW authorities with all 1,491 of their classes, and <b>no mapping at all</b> —
        because where this council's records file is a filing decision with a legal instrument behind it, and it is not
        ours to make. Until it is made, every document this system stores is <b>described and not sentenced</b>: iConciergeCRM
        knows what the file is and has no retention period for it, so it never falls due, never appears in a disposal
        run and can never be lawfully destroyed. Everything else in the disposal module is correct and acts on nothing
        until this list reaches zero.
        <br /><br />
        A council decides <b>once</b> that a kind of record belongs somewhere — “a Development Application files at
        450.12.01 and is sentenced under FA450-12.01” — and every DA inherits it for ever, with nobody choosing
        anything. That is the same decision a council with an EDRMS fills in to say which record type to capture into.
      </Lead>

      {/* ---- THE NUMBER BEING WORKED DOWN TO ZERO, first and largest -------- */}
      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-4">
        <Stat big label="Not mapped yet" value={t.unmappedRows ?? 0} tone={(t.unmappedRows ?? 0) ? 'warn' : 'plain'} />
        <Stat label="Mapped" value={(t.rows ?? 0) - (t.unmappedRows ?? 0)} />
        <Stat label="Documents nothing can sentence" value={t.unsentencedDocuments ?? 0}
          tone={(t.unsentencedDocuments ?? 0) ? 'warn' : 'plain'} />
        <Stat label="Authorities in force and loaded" value={auth?.loaded ?? 0} />
      </div>

      {/* ---- THE AUTHORITIES, CONFIRMED --------------------------------------
          Named rather than counted: a records officer signing this off wants to
          see FA450 in the list, not a number that says ten. */}
      {auth && (
        <details className="lg-mb-4 lg-migration-records__records-step-details lg-migration-records__details-i1">
          <summary className="lg-pointer lg-fs-md lg-fw-700 lg-text-ink">
            The authorities this council sentences under ({auth.list.length})
          </summary>
          <div className="lg-flex lg-wrap lg-gap-2 lg-mt-3">
            {auth.list.map((a: any) => (
              <div key={a.id} className="lg-migration-records__records-step-box-3 lg-migration-records__div-i2">
                <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
                  <b className="lg-text-brand lg-migration-records__mono">{a.number}</b>
                  {a.isLocalGovernment && <StatusChip label="Local government" tone="progress" />}
                  {a.blocksDisposal
                    ? <StatusChip label={a.loadState?.label ?? a.classLoadState} tone="warning" />
                    : <StatusChip label={<>{nf(a.classCount)} classes</>} tone="neutral" />}
                </div>
                <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-migration-records__records-step-box-4">{a.title}</div>
              </div>
            ))}
          </div>
          <div className="lg-mt-3 lg-flex lg-gap-2 lg-wrap">
            {canEdit && (
              <button type="button" className="lg-btn--sm" onClick={() => setLoadAuthority(true)}>
                Load an authority this council holds itself
              </button>
            )}
            {goDisposal && <button type="button" className="lg-btn--sm" onClick={goDisposal}>Disposal Authorities ›</button>}
          </div>
          <div className="lg-fs-sm lg-text-muted lg-mt-2 lg-migration-records__records-step-box-5">
            A revised authority, or one this council issued for itself, is loaded from the published export — the same
            file, unchanged. Nothing is destroyed by loading an authority.
          </div>
        </details>
      )}

      {/* ---- THE WORK ------------------------------------------------------- */}
      <div className="lg-group-head">The work — every register and every record type</div>
      <Lead>
        Heaviest first: what is not mapped, then the types leaving the most documents unsentenced, then the types
        carrying the most records. Mapping the request type that carries forty thousand requests matters more than the
        one that carries two. Tick several and map them together — a council setting this up has fifty request types and
        should not open fifty screens.
      </Lead>

      {/* The scope controls sit here, above the register, and carry NO rule of
          their own: the header band below closes itself, and a second line here
          would be the first of the four rules the register chrome exists to
          delete. None of these is a search — the search is the header row. */}
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-3">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-fw-600 lg-text-muted">
          <input type="checkbox" checked={onlyUnmapped} onChange={(e) => { setOnlyUnmapped(e.target.checked); setSel(new Set()); }} />
          Show only what is not mapped
        </label>
        {/* LEFT DEAD DELIBERATELY: the button below wants TICKS in the list, from
            one entity at a time, and its own `title` says which. Neither half is a
            field, so there is nothing to name and nowhere to put a cursor. */}
        {canEdit && (
          <button type="button" className="lg-btn--ghost"
            title={selectedEntities.size < 2
              ? `Give every ticked record type the same classification in one go.${selected.length ? '' : ' Tick at least one record type in the list below first.'}`
              : 'A mapping belongs to one register. Choose rows from one register at a time.'}
            disabled={!selected.length || selectedEntities.size > 1}
            onClick={() => setEdit({
              entityCode: selected[0].entityCode,
              types: selected.map((r) => ({ typeKey: r.typeKey, typeLabel: r.typeLabel })),
              initial: null,
              unsentenced: selected.reduce((n, r) => n + Number(r.unsentencedDocuments ?? 0), 0),
              records: selected.reduce((n, r) => n + Number(r.records ?? 0), 0),
            })}>
            {selectedEntities.size > 1
              ? 'Map selected — one register at a time'
              : `Map selected${selected.length ? ` (${selected.length})` : ''}`}
          </button>
        )}
        <span className="lg-fs-sm lg-text-muted">
          {nf(rows.length)} of {nf(work.length)} shown
        </span>
      </div>

      <RegisterScroll minWidth={880} className="lg-migration-records__registerscroll-i3">
        <RegisterHead cols={cols} />
        <tbody>
          {rows.length === 0 && (
            <tr><td colSpan={cols.length} className="lg-td lg-empty">
              {work.length === 0 ? 'Loading the record types…'
                : onlyUnmapped ? 'Nothing left unmapped. Every register and every record type carries a classification.'
                : 'No record type matches that search.'}
            </td></tr>
          )}
          {rows.map((r) => {
            const e = r.effective;
            return (
              <tr key={rowId(r)}
                tabIndex={canEdit ? 0 : undefined}
                onClick={canEdit ? () => openOne(r) : undefined}
                onKeyDown={canEdit ? (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openOne(r); } } : undefined}
                className={`${(canEdit) ? 'lg-migration-records__tr-i4--v1a' : ''}`}>
                <td className="lg-td" onClick={(ev) => ev.stopPropagation()}>
                  <input type="checkbox" checked={sel.has(rowId(r))} disabled={!canEdit}
                    aria-label={`Select ${r.typeLabel} for bulk mapping`}
                    onChange={() => toggle(r)} />
                </td>
                <td className="lg-td">
                  <b className="lg-text-brand">{r.typeLabel}</b>
                  <div className="lg-fs-sm lg-text-muted lg-mt-1">
                    {r.registerLabel}
                    {r.grouping ? ` · ${r.grouping}` : ''}
                    {r.kind === 'register' ? ' · one decision covers this register' : ''}
                    {r.isActive === false ? ' · inactive' : ''}
                  </div>
                </td>
                <td className="lg-td lg-text-right lg-text-muted">{r.kind === 'register' ? '—' : nf(r.records)}</td>
                <td className="lg-td lg-text-right">
                  {Number(r.unsentencedDocuments ?? 0)
                    ? <b className="lg-migration-records__records-step-strong">{nf(r.unsentencedDocuments)}</b>
                    : <span className="lg-text-muted">0</span>}
                </td>
                <td className="lg-td">
                  {!e ? <StatusChip label="Not mapped" tone="warning" />
                    : e.classificationNumber
                      ? (<div>
                          <span className="lg-fs-sm lg-fw-700 lg-text-brand lg-migration-records__mono">{e.classificationNumber}</span>
                          <div className="lg-fs-md lg-text-ink lg-mt-1">{e.classificationName}</div>
                          {r.inherited && <div className="lg-mt-1"><StatusChip label="From the register default" tone="neutral" /></div>}
                        </div>)
                      : <span className="lg-text-muted">{e.classSetDirectly ? 'Schedule set directly' : 'EDRMS record type only'}</span>}
                </td>
                <td className="lg-td">
                  {!e ? (
                    <div className="lg-fs-sm lg-migration-records__records-step-strong">
                      {r.fallback?.classId
                        ? <>Falls back to the {r.registerLabel} default — {classRef(r.fallback.authority, r.fallback.classNo)}</>
                        : <>Nothing to fall back to — <b>never sentenced</b></>}
                    </div>
                  ) : e.classId ? (
                    <div>
                      <b className="lg-text-ink">{classRef(e.authority, e.classNo)}</b>
                      <div className="lg-fs-sm lg-text-muted lg-mt-1">{e.phrase}</div>
                    </div>
                  ) : <StatusChip label="No schedule — never sentenced" tone="warning" />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </RegisterScroll>

      {/* ---- WHAT IS STILL DESCRIBED AND NOT SENTENCED ---------------------- */}
      {Number(t.unsentencedDocuments ?? 0) > 0 && (
        <div className="lg-mt-4 lg-migration-records__div-i8" role="status">
          <b>{nf(t.unsentencedDocuments)}</b> document(s) already stored are described and not sentenced. Mapping the
          types above decides what they are kept for; the sentencing pass is what applies it to the ones already on
          disk — new documents are sentenced as they are captured.
          {canEdit && (
            <div className="lg-mt-2 lg-flex lg-gap-2 lg-wrap">
              <button type="button" className="lg-btn--sm" disabled={sentencing}
                onClick={async () => {
                  setSentencing(true); setMsg(null); setErr(null);
                  try {
                    const r = await api.startDisposalSentencing();
                    setMsg(r?.message || 'The sentencing pass has been queued. It runs on the server; come back to this step to see the number fall.');
                  } catch (e: any) { setErr(e?.message || String(e)); }
                  finally { setSentencing(false); }
                }}>
                {sentencing ? 'Starting…' : 'Sentence the documents already stored'}
              </button>
              <button type="button" className="lg-btn--sm" onClick={() => setReload((k) => k + 1)}>Re-check</button>
            </div>
          )}
        </div>
      )}

      <div className="lg-fs-sm lg-text-muted lg-mt-4 lg-migration-records__records-step-box-6">
        A mapping made here is the same mapping Administration → Records Mapping makes — the same form, the same
        classification control, the same save — so it can be reviewed and changed there afterwards. Changing one
        re-sentences the documents already filed, says how many first, and refuses to shorten any retention without
        being told to.
        {goMapping && <> <button type="button" className="lg-btn--sm lg-ml-2" onClick={goMapping}>Records Mapping ›</button></>}
      </div>

      <div className="lg-flex lg-justify-between lg-mt-5 lg-pt-3 lg-migration-records__div-i5">
        <button type="button" className="lg-btn--ghost" onClick={onBack}>‹ Back</button>
        <button type="button" className="lg-btn" onClick={onNext}>Next step ›</button>
      </div>

      {/* ---- THE ONE MAPPING FORM ------------------------------------------ */}
      {edit && (
        <Drawer width={640}
          title={edit.types.length > 1 ? `Map ${edit.types.length} record types` : `Records mapping — ${edit.types[0].typeLabel}`}
          subtitle={edit.types.length > 1 ? edit.types.map((x: any) => x.typeLabel).join(', ') : undefined}
          onClose={() => setEdit(null)}>
          <div className="lg-drawer-body">
            {/* WHAT MAPPING THIS DOES, IN PLAIN ENGLISH, BEFORE ANYTHING IS
                CHOSEN. The form below says which class and what retention — in
                the words the one phrase builder composes on the server — and how
                many already-sentenced documents move. This says the other half:
                how many documents are sitting described and not sentenced right
                now and would get a retention period out of this decision. */}
            <div className="lg-migration-records__div-i9">
              {edit.types.length > 1
                ? <>These <b>{edit.types.length}</b> record types will all be given the same records classification and
                    the same retention. Between them they carry <b>{nf(edit.records)}</b> record(s).</>
                : <>Every document filed against <b>{edit.types[0].typeLabel}</b> from now on inherits what you choose
                    here — nobody is ever asked to classify a document. This type carries <b>{nf(edit.records)}</b> record(s).</>}
              {edit.unsentenced > 0 && (
                <> <b>{nf(edit.unsentenced)}</b> document(s) already stored against {edit.types.length > 1 ? 'them' : 'it'} are
                  described and not sentenced today; this decision is what gives them a retention period, applied by the
                  sentencing pass.</>
              )}
            </div>
            <MappingForm
              compact
              entityCode={edit.entityCode}
              types={edit.types}
              initial={edit.initial}
              canEdit={canEdit}
              onCancel={() => setEdit(null)}
              onSaved={(r: any) => {
                setEdit(null); setSel(new Set());
                setMsg(r?.message || 'Mapping saved.');
                setReload((k) => k + 1);
              }} />
          </div>
        </Drawer>
      )}

      {/* ---- THE WALKED AUTHORITY LOAD, for a council with its own ---------- */}
      {loadAuthority && (
        <LoadAuthorityDrawer
          onClose={() => setLoadAuthority(false)}
          onLoaded={() => { setReload((k) => k + 1); setMsg('The authority was loaded. Nothing was destroyed by loading it.'); }} />
      )}
    </>
  );
}

function Stat({ label, value, tone = 'plain', big }: { label: string; value: number; tone?: 'plain' | 'warn'; big?: boolean }) {
  return (
    <div>
      <div className={`lg-fw-700 ${(big) ? 'lg-migration-records__div-i6--v1a' : 'lg-migration-records__div-i6--v1b'} ${(tone === 'warn') ? 'lg-migration-records__div-i6--v2a' : 'lg-migration-records__div-i6--v2b'}`}>
        {nf(value)}
      </div>
      <div className="lg-fs-sm lg-text-muted lg-fw-600">{label}</div>
    </div>
  );
}
