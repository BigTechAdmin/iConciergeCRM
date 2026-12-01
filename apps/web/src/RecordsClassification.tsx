import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { useFlash, StatusChip, type StatusTone } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
/* THE PRODUCT'S OWN DIALOG, not the browser's. See Dialog.tsx. */
import { useConfirm, RequiredMark, useDialogForm } from './Dialog';
import './styles/screens/batch1.css';

/* =============================================================================
 * Administration → Records & Classification.
 *
 * ---- What this screen is for -----------------------------------------------
 *
 * Most NSW councils already run an EDRMS. For them LGERP is not the document
 * repository. For the councils that have no EDRMS it is — and it must not become
 * a trap: the day they buy one, moving what LGERP holds into it has to be an
 * operation rather than a project.
 *
 * An EDRMS does not accept files, it accepts RECORDS, and a record needs a
 * title, a document date, a classification, a container and a security marking.
 * This is the screen where the council's records manager configures the one
 * thing that cannot be automated — WHAT their classes are called and WHICH
 * disposal authority each falls under — and where they can see, at any moment,
 * how much of their holding is described and how much of that description is a
 * guess.
 *
 * ---- The two halves ---------------------------------------------------------
 *
 *   THE POSITION. Total documents described, how many were reconstructed by the
 *   backfill (guesses, and a records officer must be able to see which), how
 *   many stored files still have no description at all, and how many mappings
 *   are still missing a disposal class.
 *
 *   THE MAP. Register + document type → class, disposal class, marking,
 *   container. An officer never sees any of this: they told us which register
 *   they were in and what kind of document it was, and the classification falls
 *   out of those two. A `document_type` of "(default)" is the register's
 *   fallback and cannot be deleted — without it a document type nobody has
 *   mapped lands unclassified and the register looks finished.
 *
 * ---- Chrome -----------------------------------------------------------------
 * The standard register: DataGrid's own filter row IS the search, one band, one
 * hairline, and nothing above the header row. Colour comes from the brand
 * tokens, never a brand hex.
 * ===========================================================================*/

const MARKING_LABEL: Record<string, string> = {
  public: 'Public',
  council: 'Council internal',
  confidential: 'Confidential',
  closed_session: 'Closed session',
};

/* THE SIX TONE NAMES THIS SCREEN USED, IN THE KIT'S VOCABULARY.
 *
 * What was here was a `chip(tone)` builder returning CSS: radius 10, 11px, and
 * its own amber, its own red, its own grey and a 1px border of each — one of ten
 * near-identical copies across the records screens, and between them a third of
 * the nine ambers and nine reds the census counted. The tone NAMES were already
 * the right idea, so they are all that is left: every call site keeps whatever
 * conditional it had and the shared chip decides how it is painted.
 */
const TONE_OF: Record<string, StatusTone> = {
  brand: 'progress', plain: 'neutral', warn: 'warning', bad: 'bad', stop: 'bad',
  off: 'neutral', good: 'good',
};
const toneOf = (t: string | null | undefined): StatusTone => TONE_OF[String(t)] || 'neutral';

export function RecordsClassification({ canEdit = true, onOpenDisposal, onOpenMapping }: { canEdit?: boolean; onOpenDisposal?: () => void; onOpenMapping?: () => void }) {
  const [data, setData] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const form = useDialogForm();
  const [busy, setBusy] = useState(false);
  /* The confirmation is the shared one now: one duration for the whole product,
     cleared when the screen unmounts. This screen used to hold its own `msg`
     state and its own timer, which was one of the nine different lengths of
     time the product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const { ask, node: confirmNode } = useConfirm();
  /* --------------------------------------------------------------------------
   * The disposal classes a mapping can actually point at (migration 0216).
   *
   * Before this, "Disposal class" was a free-text box and the column read "Not
   * set" on every row. That was honest — LGERP ships no authority references, and
   * inventing them would be worse than leaving them blank — but it was a dead
   * end: there was nothing to set it TO. It is now a choice from the classes this
   * council loaded from its published authority, and "Not set" is a way through
   * to the screen where they load them.
   *
   * Fetched from the disposal module directly rather than folded into
   * `recordsPosition`: both are `admin.config`, and one screen reading another
   * module's list is cheaper and clearer than teaching the records API about
   * disposal.
   * ------------------------------------------------------------------------ */
  const [disposalClasses, setDisposalClasses] = useState<any[]>([]);

  /* `.catch(() => setData(null))` drew exactly the screen a council that has
     mapped nothing sees, complete with the "Start with Add mapping" invitation,
     when in fact the position could not be read at all. On a screen whose four
     numbers are how a records officer knows whether anything is being sentenced,
     a zero that means "we could not ask" has to say so. */
  const [err, setErr] = useState<string | null>(null);
  /* The disposal class list is a SIDE-LOAD: it only fills the class picker on
     the edit form, so its failure is reported beside the grid rather than in
     place of it, and the map itself still reads. */
  const [classesErr, setClassesErr] = useState<string | null>(null);

  const load = () => api.recordsPosition().then((d) => { setData(d); setErr(null); })
    .catch((e: any) => { setData(null); setErr(e?.message || String(e)); });
  useEffect(() => { load(); }, []);
  useEffect(() => {
    api.disposalClasses().then((c) => { setDisposalClasses(c); setClassesErr(null); })
      .catch((e: any) => { setDisposalClasses([]); setClassesErr(e?.message || String(e)); });
  }, []);

  /* The loads above were given honest failures, but `run` still flashed a
     refused WRITE through `msg`, the green role="status" banner, so a mapping
     the server would not save and a sentencing pass that never ran were both
     reported in the box that says a thing worked. `writeErr` is the refusal, in
     red, and unlike `flash` it does not clear itself after eight seconds. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const flash = (m: string) => { setWriteErr(null); setFlash(m); };
  const run = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setWriteErr(null);
    try { const r = await fn(); flash(ok(r)); load(); return r; }
    catch (e: any) { setFlash(null); setWriteErr(e?.message || String(e)); return null; }
    finally { setBusy(false); }
  };

  const rows: any[] = data?.classMap ?? [];
  const registers: Array<{ code: string; label: string }> = data?.registers ?? [];
  const labelOf = (code: string) => registers.find((r) => r.code === code)?.label ?? code;

  const cols: GridCol[] = [
    { key: 'registerCode', label: 'Register', width: 190,
      render: (r) => <b className="lg-text-brand">{labelOf(r.registerCode)}</b>,
      value: (r) => labelOf(r.registerCode) },
    { key: 'documentType', label: 'Document type', width: 200,
      render: (r) => (r.isFallback
        ? <StatusChip label="Everything else" tone="progress" />
        : <span className="lg-text-ink">{r.documentType}</span>),
      value: (r) => (r.isFallback ? 'Everything else' : r.documentType || '') },
    { key: 'recordClass', label: 'Classification',
      render: (r) => (
        <div>
          <span>{r.recordClass}</span>
          {r.note && <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.note}</div>}
        </div>
      ),
      value: (r) => r.recordClass || '' },
    // The REAL class, where one has been chosen. A mapping that carries only the
    // old free-text label is shown as such rather than as finished: the label is
    // what travels to an EDRMS, but it is the class behind it that sentences a
    // record, and a mapping with a label and no class sentences nothing.
    { key: 'disposalClass', label: 'Disposal class', width: 230,
      render: (r) => {
        if (r.disposalClassId) {
          return (
            <div>
              <span><b className="lg-text-brand">{r.disposalAuthority}</b> {r.disposalClassNo}</span>
              {r.disposalAuthorityLoadState !== 'loaded' && (
                <div className="lg-mt-1"><StatusChip label="Authority not fully loaded" tone="warning" /></div>
              )}
              {/* WHAT THE MAPPING ACTUALLY DOES, AS A SENTENCE.
                  "FA450 12.01" is not something anybody can check against a
                  legal instrument; "Destroy 7 years after the Completed Date"
                  is, and checking it is the whole purpose of this screen. Built
                  once on the server by disposal.vocabulary.ts — the one place
                  retention becomes English — never phrased a second time here. */}
              {r.disposalPhrase && (
                <div className="lg-fs-sm lg-text-ink lg-mt-1 lg-records-classification__box-lh1_45">{r.disposalPhrase}</div>
              )}
              {/* Every leg of a class that runs from more than one date. The
                  longest governs, and a screen that showed one leg of "25 years
                  after Date of Birth, or 7 years after Termination Date" would
                  state a destruction date eighteen years early. */}
              {(r.disposalLegs ?? []).length > 1 && (
                <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-records-classification__box-lh1_5">
                  {(r.disposalLegs ?? []).map((t: any) => <div key={t.seq}>{t.text}</div>)}
                  <div>{r.disposalUseEarliest ? 'Whichever is earlier' : 'Whichever is later'} governs</div>
                </div>
              )}
              {/* The AUTHORITY'S OWN WORDS, kept beside the sentence rather than
                  replaced by it: they are the legal text about what belongs in
                  the class, and where the two disagree the class was loaded
                  wrongly and somebody has to be able to see it. */}
              {r.disposalClassDescription && (
                <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.disposalClassDescription}</div>
              )}
            </div>
          );
        }
        if (r.disposalClass) {
          return (
            <div>
              <span className="lg-text-ink">{r.disposalClass}</span>
              <div className="lg-mt-1"><StatusChip label="Text only — sentences nothing" tone="warning" /></div>
            </div>
          );
        }
        return <StatusChip label="Not set" tone="warning" />;
      },
      value: (r) => (r.disposalClassId ? `${r.disposalAuthority} ${r.disposalClassNo}` : r.disposalClass || 'Not set') },
    { key: 'securityMarking', label: 'Marking', width: 150,
      render: (r) => (r.securityMarking
        ? <StatusChip label={MARKING_LABEL[r.securityMarking] ?? r.securityMarking} tone={toneOf(r.securityMarking === 'public' ? 'plain' : 'off')} />
        : <span className="lg-text-muted">From the record</span>),
      value: (r) => (r.securityMarking ? MARKING_LABEL[r.securityMarking] : 'From the record') },
    { key: 'containerPattern', label: 'Container', width: 170,
      render: (r) => <span className="lg-text-muted lg-fs-sm lg-records-classification__text-inherit-font">{r.containerPattern || '—'}</span>,
      value: (r) => r.containerPattern || '' },
    { key: 'isActive', label: 'In use', width: 90,
      render: (r) => <StatusChip label={r.isActive ? 'Yes' : 'No'} tone={toneOf(r.isActive ? 'brand' : 'off')} />,
      value: (r) => (r.isActive ? 'Yes' : 'No') },
  ];

  const actions = canEdit ? [
    { label: 'Edit', onClick: (r: any) => setEdit({ ...r }) },
    { label: 'Delete', danger: true, hide: (r: any) => r.isFallback,
      onClick: (r: any) => { void (async () => {
        if (await ask({
          title: `Delete the mapping for “${labelOf(r.registerCode)} — ${r.documentType}”?`,
          consequence: 'Documents of that type will fall back to the register’s default classification. Documents already '
            + 'described keep the classification they were given; nothing is destroyed and nothing is re-described.',
          confirmLabel: 'Delete the mapping', danger: true,
        }) === null) return;
        void run(() => api.deleteRecordClass(r.id), (x) => (x?.ok ? 'Mapping deleted.' : x?.message || 'That mapping could not be deleted.'));
      })(); } },
  ] : [];

  const p = data ?? {};

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Information Management', 'Records & Classification')} />
      <div className="lg-p-5">
        {/* The product's own confirmation dialog. See Dialog.tsx. */}
        {confirmNode}
        {flashRegion}
        {writeErr && <div className="lg-err lg-mb-3" role="alert">{writeErr}</div>}
        {err && <div className="lg-err" role="alert">The records position could not be loaded, so the counts below are not the council's. {err}</div>}
        {classesErr && <div className="lg-err" role="alert">The loaded disposal classes could not be read, so the class picker on a mapping will be empty. {classesErr}</div>}

        <Lead>
          Every file the council stores is described as a <b>record</b> when it arrives — a title, the date on the
          document, a classification, a container and a security marking. That happens whether or not this council
          has an EDRMS, because it is the one part that cannot be done afterwards: a document filed today with
          nothing but a file name is a document somebody has to describe by hand later.
          <br /><br />
          <b>An officer never chooses a classification.</b> They already told us which register they were in and what
          kind of document it was; the map below turns those two facts into a class. Set it up once, in your own
          terms, against your own retention and disposal authority.
        </Lead>

        {/* --------------------------------------------------------------------
            THE OTHER MAP, AND WHICH ONE WINS.

            A council must never be left with two screens that answer one
            question. This map is keyed on the REGISTER and the DOCUMENT type;
            Records Mapping is keyed on the RECORD type — "an Illegal Dumping
            request is 450.28.03" — and that is the more specific decision, so it
            wins. Said here, on the screen a records manager opens first, rather
            than left to be discovered from a document sentenced under something
            they did not expect.
           ------------------------------------------------------------------ */}
        <div className="lg-fs-md lg-text-ink lg-mb-3 lg-records-classification__box-bg-brand-tint-bordered">
          <b>Where a whole KIND of record files</b> — a Development Application, an Illegal Dumping request — is
          decided on <b>Records Mapping</b>, on the record type itself, and that decision <b>beats</b> this map for
          the documents it covers. This map is what answers for every register and document type nobody has mapped,
          and it is still what supplies the security marking and the container name.
          {onOpenMapping && (
            <button className="lg-btn--sm lg-ml-2" onClick={onOpenMapping}>Records Mapping</button>
          )}
        </div>

        {/* The four numbers a records officer actually wants. */}
        <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
          <Stat label="Documents described" value={p.total ?? 0} />
          <Stat label="Reconstructed (a guess)" value={p.derived ?? 0} tone={p.derived ? 'warn' : 'plain'} />
          <Stat label="Stored files not yet described" value={p.uncaptured ?? 0} tone={p.uncaptured ? 'warn' : 'plain'} />
          <Stat label="Mappings with no disposal class" value={p.mappingsWithoutDisposalClass ?? p.mappingsWithoutDisposal ?? 0}
            tone={(p.mappingsWithoutDisposalClass ?? p.mappingsWithoutDisposal) ? 'warn' : 'plain'} />
        </div>

        {/* "Not set" used to be the end of the road. It is now a step. */}
        {(p.mappingsWithoutDisposalClass ?? 0) > 0 && canEdit && (
          <div className="lg-fs-md lg-mb-3 lg-records-classification__box-bg-orange-50-bordered" role="status">
            <b>{(p.mappingsWithoutDisposalClass ?? 0).toLocaleString('en-AU')}</b> mapping(s) point at no disposal class, so
            documents filed under them are described but never sentenced — nothing decides how long the council must keep
            them or when they may be destroyed. Choose a class on each mapping from your loaded authority.
            {onOpenDisposal && (
              <button className="lg-btn--sm lg-ml-2" onClick={onOpenDisposal}>
                Disposal Authorities
              </button>
            )}
          </div>
        )}

        {(p.stale ?? 0) > 0 && (
          <div className="lg-fs-md lg-mb-3 lg-records-classification__box-bg-orange-50-bordered-2" role="status">
            <b>{(p.stale ?? 0).toLocaleString('en-AU')}</b> description(s) point at a file that is no longer stored — a
            document was deleted, a privacy erasure ran, or a migration was reverted. A record title carries an
            address, so those descriptions are removed rather than left behind.{' '}
            {canEdit && (
              <button className="lg-btn--sm lg-ml-2" disabled={busy} onClick={() => { void run(() => api.startRecordsBackfill(), (r) => r?.message || 'Started.'); }}>
                {busy ? 'Working…' : 'Tidy them up'}
              </button>
            )}
          </div>
        )}

        {(p.uncaptured ?? 0) > 0 && (
          <div className="lg-fs-md lg-text-ink lg-mb-3 lg-records-classification__box-bg-brand-tint-bordered-2" role="status">
            <b>{(p.uncaptured ?? 0).toLocaleString('en-AU')}</b> stored file(s) have no records description — they were
            filed before this existed, or a capture failed. Reconstructing one gives it a title from its file name and
            a document date from when it was stored, which is a <b>guess</b>: those rows are marked as reconstructed so
            you can review them.{' '}
            {canEdit && (
              <button className="lg-btn--sm lg-ml-2" disabled={busy} onClick={() => { void run(() => api.startRecordsBackfill(), (r) => r?.message || 'Started.'); }}>
                {busy ? 'Working…' : 'Reconstruct them in the background'}
              </button>
            )}
          </div>
        )}

        {(p.missingFallback ?? []).length > 0 && (
          <div className="lg-fs-md lg-mb-3 lg-records-classification__box-bg-orange-50-bordered-2" role="status">
            These registers have <b>no default classification</b>, so a document type nobody has mapped will be stored
            unclassified: {(p.missingFallback ?? []).map((r: string) => labelOf(r)).join(', ')}. Add a mapping with the
            document type left blank.
          </div>
        )}

        <DataGrid gridId="record_class_map" columns={cols} rows={rows} actions={actions} error={err}
          createLabel={canEdit ? 'Add mapping' : undefined}
          onCreate={canEdit ? () => setEdit({ isActive: true }) : undefined}
          toolbarExtra={canEdit ? (
            <button className="lg-btn--ghost" disabled={busy}
              title="Apply the map as it stands now to documents that are already filed. A record somebody has corrected by hand is never touched."
              onClick={() => { void run(() => api.reclassifyRecords({}), (r) => `${r.reclassified} document(s) re-classified. Records corrected by hand were left alone.`); }}>
              Apply to existing documents
            </button>
          ) : undefined}
          empty={emptyState('Nothing is mapped yet.', 'A mapping says which records class a kind of record belongs to, so the system knows how long to keep it. Map each register that holds documents, and the sentencing follows automatically.')} />

        {/* Where the documents are, by register. Not a second grid — a plain
            summary, so the register above stays the only thing with a filter
            row on this screen. */}
        {(p.byRegister ?? []).length > 0 && (
          <div className="lg-mt-5">
            <div className="lg-group-head">What is filed where</div>
            <div className="lg-flex lg-wrap lg-gap-2">
              {(p.byRegister ?? []).map((r: any) => (
                <div key={r.registerCode} className="lg-records-classification__box-bordered-rounded lg-records-classification__div-i1">
                  <div className="lg-fs-md lg-fw-700 lg-text-ink">{labelOf(r.registerCode)}</div>
                  <div className="lg-fs-sm lg-text-muted lg-mt-1">
                    {r.documents.toLocaleString('en-AU')} document{r.documents === 1 ? '' : 's'}
                    {r.derived > 0 && <> · <span className="lg-records-classification__text-orange-700">{r.derived} reconstructed</span></>}
                    {r.unclassified > 0 && <> · <span className="lg-records-classification__text-orange-700">{r.unclassified} unclassified</span></>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <Lead tone="plain" className="lg-records-classification__lead-i2">
          iConciergeCRM ships a starting map with <b>plain placeholder classes and no disposal classes at all</b>. A disposal
          class is a reference into a retention and disposal authority — a legal instrument — and inventing one would
          be worse than leaving it blank, because it would look authoritative and be copied into an EDRMS. Replace
          every class with your own thesaurus term and set every disposal class from your own authority.
        </Lead>
      </div>

      {/* ---- Add / edit a mapping ------------------------------------------ */}
      {edit && (
        <Drawer width={520} title={edit.id ? 'Edit classification mapping' : 'Add classification mapping'} onClose={() => setEdit(null)}
          footer={<>
            <button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
            {form.whyDisabled}
            <button {...form.saveButton(async () => {
              const r = await run(() => api.saveRecordClass(edit), () => 'Mapping saved. New documents are classified with it straight away; use “Apply to existing documents” for the ones already filed.');
              if (r) setEdit(null);
            }, { busy })} className="lg-btn">
              {busy ? 'Saving…' : edit.id ? 'Save' : 'Create'}
            </button>
          </>}>
          <div className="lg-drawer-body">
            {form.banner}
            {form.requiredLegend}
            <div className="lg-field">
              <label className="lg-label" htmlFor={form.id('registerCode')}>Register<RequiredMark /></label>
              <select {...form.require('registerCode', 'Register', edit.registerCode)} className="lg-input" value={edit.registerCode ?? ''} onChange={(e) => setEdit({ ...edit, registerCode: e.target.value })}>
                <option value="">Choose a register…</option>
                {registers.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </select>
              <div className="lg-hint">Which part of the business the document belongs to. Half of what decides the class.</div>
            </div>
            <div className="lg-field">
              <label className="lg-label">Document type</label>
              <input className="lg-input" value={edit.documentType ?? ''} onChange={(e) => setEdit({ ...edit, documentType: e.target.value })}
                placeholder="e.g. Certificate — leave blank for everything else" />
              <div className="lg-hint">
                Your own filing category, exactly as officers and your old system spell it. Matching ignores case.
                <b> Leave it blank</b> to make this the register's default — what applies when a document type is not
                one the map names. Every register needs one.
              </div>
            </div>
            <div className="lg-field">
              <label className="lg-label" htmlFor={form.id('recordClass')}>Classification<RequiredMark /></label>
              <input {...form.require('recordClass', 'Classification', edit.recordClass)} className="lg-input" value={edit.recordClass ?? ''} onChange={(e) => setEdit({ ...edit, recordClass: e.target.value })}
                placeholder="Your function / activity term" />
              <div className="lg-hint">In your own thesaurus terms. This is what an EDRMS files the document under.</div>
            </div>
            <div className="lg-field">
              <label className="lg-label">Disposal class</label>
              {disposalClasses.length > 0 ? (
                <>
                  <select className="lg-input" value={edit.disposalClassId ?? ''}
                    onChange={(e) => setEdit({ ...edit, disposalClassId: e.target.value || null })}>
                    <option value="">No disposal class — documents filed here will not be sentenced</option>
                    {disposalClasses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.authorityNumber} {c.classNo} — {c.phrase}
                      </option>
                    ))}
                  </select>
                  <div className="lg-hint">
                    From your own loaded authority. This is what decides how long the council keeps a document filed under
                    this mapping and what happens to it afterwards — and it is what actually sentences the record. The
                    reference that travels to an EDRMS is derived from it, so the two cannot disagree.
                  </div>
                </>
              ) : (
                <>
                  <div className="lg-input lg-text-muted lg-records-classification__box-bg-head-fill">No disposal classes are available</div>
                  <div className="lg-hint">
                    iConciergeCRM ships the ten published NSW State Archives authorities <b>with all 1,491 of their classes</b>,
                    transcribed verbatim rather than typed — a retention period keyed in from memory that comes out one
                    year short is an unlawful destruction. Seeing none here means they have been retired or an authority
                    of this council's own has no classes loaded yet.
                    {onOpenDisposal && (
                      <>{' '}<button type="button" className="lg-btn--sm lg-mt-2" onClick={onOpenDisposal}>
                        Open Disposal Authorities
                      </button></>
                    )}
                  </div>
                </>
              )}
            </div>
            <div className="lg-field">
              <label className="lg-label">Security marking</label>
              <select className="lg-input" value={edit.securityMarking ?? ''} onChange={(e) => setEdit({ ...edit, securityMarking: e.target.value || null })}>
                <option value="">Take it from the record itself</option>
                {(data?.markings ?? []).map((m: string) => <option key={m} value={m}>{MARKING_LABEL[m] ?? m}</option>)}
              </select>
              <div className="lg-hint">
                Set one only when a whole class is more sensitive than its register — a health record inside a
                personnel file. Left blank, the marking comes from the document: a photo a resident can already see on
                their own request is public, a personnel document is confidential.
              </div>
            </div>
            <div className="lg-field">
              <label className="lg-label">Container name</label>
              <input className="lg-input" value={edit.containerPattern ?? ''} onChange={(e) => setEdit({ ...edit, containerPattern: e.target.value })}
                placeholder="Property {ref}" />
              <div className="lg-hint">
                How the EDRMS folder is named. <code>{'{ref}'}</code> is replaced with the record's own business
                reference, so <code>Property {'{ref}'}</code> becomes <code>Property P100001</code>. Leave it blank to
                use the bare reference.
              </div>
            </div>
            <div className="lg-field">
              <label className="lg-label">Note</label>
              <input className="lg-input" value={edit.note ?? ''} onChange={(e) => setEdit({ ...edit, note: e.target.value })}
                placeholder="Why this mapping is what it is" />
            </div>
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md">
              <input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} />
              In use
            </label>
          </div>
        </Drawer>
      )}
    </div>
  );
}

function Stat({ label, value, tone = 'plain' }: { label: string; value: number; tone?: 'plain' | 'warn' }) {
  return (
    <div>
      <div className={`lg-fs-2xl lg-fw-700 ${(tone === 'warn') ? 'lg-records-classification__div-i3--v1a' : 'lg-records-classification__div-i3--v1b'}`}>
        {Number(value ?? 0).toLocaleString('en-AU')}
      </div>
      <div className="lg-fs-sm lg-text-muted lg-fw-600">{label}</div>
    </div>
  );
}
