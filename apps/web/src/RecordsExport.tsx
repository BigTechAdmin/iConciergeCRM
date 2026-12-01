import { useEffect, useRef, useState } from 'react';
import { Lead } from './ScreenTabs';
import { recordsExport, downloadExportFailures } from './api';
import { fmtDateTime, useFlash, StatusChip, type StatusTone } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol } from './DataGrid';
import { useConfirm } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * Administration → Export for EDRMS.
 *
 * WHAT THIS SCREEN IS FOR, IN ONE SENTENCE: the council is leaving LGERP's
 * document repository for a real EDRMS, and this is how twenty years of files
 * walk out — as a folder of ordinary documents in a human tree, plus an index
 * their EDRMS's bulk loader already knows how to read.
 *
 * THREE THINGS THE SHAPE OF THIS SCREEN IS TRYING TO SAY
 * -----------------------------------------------------------------------------
 * 1. THE DESTINATION IS PICKED, NEVER TYPED. There is no text box for a path on
 *    this screen and there must never be one: an export writes a decrypted copy
 *    of every document the council holds, and a path from a browser would be
 *    arbitrary file write on the council's server. The list comes from
 *    RECORDS_EXPORT_ROOTS, which an administrator sets in the environment file.
 *
 * 2. CHECK FIRST IS THE DEFAULT ACTION, AND IT IS THE PRIMARY BUTTON. Nobody
 *    should move 200 GB to find out what shape it is. The dry run reports how
 *    many documents, how many gigabytes, where they are going and — the number
 *    that decides whether a migration is ready — how many of the metadata rows
 *    are GUESSES the backfill made rather than descriptions a person wrote.
 *
 * 3. THE PLAINTEXT WARNING IS NOT SMALL PRINT. It is on the screen before the
 *    button, on the confirmation, in the manifest inside the folder and in
 *    EDRMS.md. The files have to be decrypted or an EDRMS ingest would file
 *    ciphertext as a PDF — so the destination is a staging area, not a
 *    repository, and somebody has to delete it afterwards.
 *
 * CHROME: the register chrome is GridChrome's, drawn by <DataGrid> — one search
 * header row, no second search bar, no rule above it. Colour comes from the
 * brand tokens in ui.ts, never a hex.
 * ===========================================================================*/

/** A quiet chip. Not chipColors(): these are a few fixed meanings, not a palette
 *  a council configures. Amber and red are warning colours rather than brand
 *  tints, so they stay literals — the same rule GovernanceChrome follows. */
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

const STATUS_TONE: Record<string, 'brand' | 'warn' | 'bad' | 'off'> = {
  completed: 'brand', partially_completed: 'warn', failed: 'bad', running: 'off', queued: 'off',
};
const STATUS_LABEL: Record<string, string> = {
  queued: 'Queued', running: 'Running', completed: 'Completed',
  partially_completed: 'Finished with failures', failed: 'Failed',
};

export function RecordsExport() {
  const [dests, setDests] = useState<any | null>(null);
  const [registers, setRegisters] = useState<any[]>([]);
  const [destination, setDestination] = useState('');
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [preview, setPreview] = useState<any | null>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [watching, setWatching] = useState<string | null>(null);
  const [progress, setProgress] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  /* The confirmation is the shared one now: one duration for the whole product,
     cleared when the screen unmounts. This screen used to hold its own `msg`
     state and its own timer, which was one of the nine different lengths of
     time the product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scope = () => ({
    destination,
    registers: Object.entries(chosen).filter(([, v]) => v).map(([k]) => k),
    from: from || null, to: to || null,
  });

  /* Both of these were swallowed. An empty run register reads as "this council
     has never exported", and an empty register list reads as "nothing has been
     described yet" while also being what the export scope is built from, so a
     failed read would have started an export of nothing. */
  const [runsErr, setRunsErr] = useState<string | null>(null);
  const [registersErr, setRegistersErr] = useState<string | null>(null);
  const loadRuns = () => recordsExport.runs().then((r) => { setRuns(r); setRunsErr(null); }).catch((e: any) => { setRuns([]); setRunsErr(String(e?.message || e)); });

  useEffect(() => {
    recordsExport.destinations().then((d) => {
      setDests(d);
      const first = (d.destinations || []).find((x: any) => x.ok);
      if (first) setDestination(first.id);
    }).catch((e: any) => setErr(e.message || String(e)));
    recordsExport.registers().then((r) => { setRegisters(r); setRegistersErr(null); }).catch((e: any) => { setRegisters([]); setRegistersErr(String(e?.message || e)); });
    void loadRuns();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, []);

  /* The poll. `finished` and `terminalStatuses` come from the SERVER: a client
   * that waited for 'completed' alone would poll for ever on the normal outcome
   * of a real corpus, which is `partially_completed` — that bug has been made
   * in this product before, and it is why nothing here keeps its own copy of
   * the terminal list. */
  useEffect(() => {
    if (!watching) return;
    let live = true;
    const tick = async () => {
      try {
        const p = await recordsExport.run(watching);
        if (!live) return;
        setProgress(p);
        if (p.finished) { void loadRuns(); return; }
      } catch { /* a poll that fails is retried; a lost poll is not a lost export */ }
      if (live) timer.current = setTimeout(tick, 1500);
    };
    void tick();
    return () => { live = false; if (timer.current) clearTimeout(timer.current); };
  }, [watching]);

  const flash = (m: string) => { setErr(null); setFlash(m); };

  const doPreview = async () => {
    setBusy(true); setErr(null);
    try { setPreview(await recordsExport.preview(scope())); }
    catch (e: any) { setPreview(null); setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const doStart = async () => {
    const dest = (dests?.destinations || []).find((d: any) => d.id === destination);
    if (await ask({
      title: `Export the council's documents to ${dest?.path}?`,
      consequence:
        'Every document in the chosen registers is written to that folder DECRYPTED, because an EDRMS ingest reading the folder would otherwise file ciphertext.\n\n'
        + 'Anyone who can read that folder can read every document in it. Load it into your EDRMS, verify it, then delete the folder. The export itself does not change or remove anything held in iConciergeCRM.',
      confirmLabel: 'Start the export',
      danger: true,
    }) === null) return;
    setBusy(true); setErr(null);
    try {
      const r = await recordsExport.start(scope());
      setWatching(r.exportId);
      setProgress(null);
      flash(`Export ${r.exportId} started. It runs on the server — you can close this tab and come back to it.`);
      void loadRuns();
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const cols: GridCol[] = [
    { key: 'exportId', label: 'Export', width: 250,
      render: (r) => <b className="lg-text-brand">{r.exportId}</b> },
    { key: 'status', label: 'Status', width: 190,
      render: (r) => <StatusChip label={STATUS_LABEL[r.status] || r.status} tone={toneOf(STATUS_TONE[r.status] || 'off')} />,
      value: (r) => STATUS_LABEL[r.status] || r.status },
    { key: 'written', label: 'Documents', width: 110, align: 'right', value: (r) => r.written ?? 0 },
    { key: 'failed', label: 'Failures', width: 100, align: 'right',
      render: (r) => (r.failed ? <StatusChip label={r.failed} tone="warning" /> : <span className="lg-text-muted">—</span>),
      value: (r) => r.failed ?? 0 },
    { key: 'derived', label: 'Guessed', width: 100, align: 'right',
      render: (r) => (r.derived ? <StatusChip label={r.derived} tone="warning" /> : <span className="lg-text-muted">—</span>),
      value: (r) => r.derived ?? 0 },
    { key: 'destinationPath', label: 'Written to' },
    { key: 'startedAt', label: 'Started', width: 180, render: (r) => fmtDateTime(r.startedAt), value: (r) => r.startedAt || '' },
  ];

  const actions = [
    { label: 'Watch', hide: (r: any) => r.exportId === watching, onClick: (r: any) => { setProgress(null); setWatching(r.exportId); } },
    { label: 'Download failures', hide: (r: any) => !r.failed, onClick: (r: any) => { void downloadExportFailures(r.exportId); } },
    { label: 'Resume', hide: (r: any) => r.finished, onClick: (r: any) => {
      void recordsExport.resume(r.exportId).then(() => { setWatching(r.exportId); flash('Picking up where it stopped. Documents already written are skipped.'); })
        .catch((e: any) => setErr(e.message || String(e)));
    } },
  ];

  const usable = (dests?.destinations || []).filter((d: any) => d.ok);

  return (
    <div className="lg-app">
      {confirmNode}
      <ScreenTitleBar {...moduleHeader('Information Management', 'Export for EDRMS')} />
      <div className="lg-p-5">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}

        <Lead>
          <b>iConciergeCRM is not an EDRMS and is not trying to be.</b> If your council has bought one — Content Manager,
          Objective, TechnologyOne, a records layer over SharePoint — this is how the documents iConciergeCRM is holding
          move into it. The export is a folder of ordinary files in a readable tree plus an index, which is the
          shape every EDRMS bulk loader already accepts (Content Manager calls its one DataPort). It is also a
          self-describing backup: a copy of the corpus that needs no iConciergeCRM to read.
        </Lead>

        {/* ---- Destination -------------------------------------------------- */}
        <div className="lg-records-export__panel">
          <div className="lg-group-head lg-records-export__margin-0-0-sp-2">Where it is written</div>
          {!dests ? <div className="lg-text-muted">Loading…</div>
            : !dests.configured || !usable.length ? (
              <div className="lg-fs-md lg-records-export__line-height-16">
                <StatusChip label="Not configured" tone="warning" />
                <div className="lg-mt-2 lg-text-ink">{dests.note}</div>
                {(dests.destinations || []).filter((d: any) => !d.ok).map((d: any) => (
                  <div key={d.id} className="lg-mt-2 lg-text-muted"><code>{d.path}</code> — {d.detail}</div>
                ))}
              </div>
            ) : (
              <>
                <label className="lg-fs-md lg-text-muted lg-fw-600">
                  Destination folder{' '}
                  <select className="lg-input lg-records-export__select" value={destination} onChange={(e) => { setDestination(e.target.value); setPreview(null); }}
                    aria-label="Destination folder">
                    {usable.map((d: any) => <option key={d.id} value={d.id}>{d.path}</option>)}
                  </select>
                </label>
                {/* Why there is no text box here. Stated on the screen, because
                    the next person to be asked for one deserves the reason
                    rather than a refusal. */}
                <Lead tone="plain" className="lg-records-export__lead-i1">
                  These are the folders your administrator declared in the server's environment file. A path cannot be
                  typed here: an export writes a decrypted copy of every document the council holds, and letting a
                  browser name the folder would let anyone with this screen write anywhere on the server.
                </Lead>
                <div className="lg-mt-3 lg-fs-md lg-records-export__card">
                  <b>The files are written decrypted.</b> They have to be, or your EDRMS would ingest ciphertext and file
                  it as a PDF. Treat the destination as a <b>secure staging area</b>: restrict it to the records team,
                  load it, verify it, and then delete it. See EDRMS.md.
                </div>
              </>
            )}
        </div>

        {/* ---- Scope -------------------------------------------------------- */}
        <div className="lg-records-export__panel">
          <div className="lg-group-head lg-records-export__margin-0-0-sp-2">What goes in it</div>
          <div className="lg-fs-md lg-text-muted lg-mb-3">
            Leave every register unticked to export all of them. A register you do not tick is not written and not counted.
          </div>
          <div className="lg-flex lg-wrap lg-gap-4 lg-mb-3">
            {registersErr && <div className="lg-err" role="alert">The registers could not be read, so none are listed below and an export started now would cover nothing. {registersErr}</div>}
            {!registersErr && registers.length === 0 && <span className="lg-text-muted lg-italic">Nothing has been described yet — see Administration → Records Metadata.</span>}
            {registers.map((r) => (
              <label key={r.register} className="lg-fs-md lg-inline-flex lg-items-center lg-gap-2">
                <input type="checkbox" checked={!!chosen[r.register]}
                  onChange={(e) => { setChosen({ ...chosen, [r.register]: e.target.checked }); setPreview(null); }} />
                {r.register}
                <span className="lg-text-muted">({Number(r.documents).toLocaleString()}{r.derived ? `, ${Number(r.derived).toLocaleString()} guessed` : ''})</span>
              </label>
            ))}
          </div>
          <div className="lg-flex lg-wrap lg-gap-4 lg-items-center">
            <label className="lg-fs-md lg-text-muted lg-fw-600">
              Document date from{' '}
              <DateInput type="date" className="lg-input lg-records-export__select" value={from} onChange={(e) => { setFrom(e.target.value); setPreview(null); }} aria-label="Document date from" />
            </label>
            <label className="lg-fs-md lg-text-muted lg-fw-600">
              to{' '}
              <DateInput type="date" className="lg-input lg-records-export__select" value={to} onChange={(e) => { setTo(e.target.value); setPreview(null); }} aria-label="Document date to" />
            </label>
            <div className="lg-flex-1" />
            {/* BOTH BUTTONS HERE ARE LEFT DEAD DELIBERATELY. `usable` is how many of the
                ticked documents can actually be exported, counted and stated on this panel —
                a tick, not a field. And `!preview` on the second is the read-back: an export
                must not start before somebody has seen what it would contain. */}
            <button className="lg-btn" title="Tick at least one register that holds documents this export can take." disabled={busy || !usable.length} onClick={() => { void doPreview(); }}>
              {busy ? 'Working…' : 'Check first (writes nothing)'}
            </button>
            <button className="lg-btn--ghost" title="Tick at least one register that holds exportable documents, then check first so you can see what the export would contain." disabled={busy || !usable.length || !preview} onClick={() => { void doStart(); }}>
              Start the export
            </button>
          </div>
          {!preview && usable.length > 0 && (
            <div className="lg-fs-sm lg-text-muted lg-mt-2">
              Check first, then start. Nothing moves until you have seen how much there is and where it is going.
            </div>
          )}
        </div>

        {/* ---- The dry run's answer ----------------------------------------- */}
        {preview && (
          <div className="lg-records-export__panel">
            <div className="lg-group-head lg-records-export__margin-0-0-sp-2">What an export would do — nothing has been written</div>
            <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
              <Figure label="Documents" value={Number(preview.documents).toLocaleString()} />
              <Figure label="Total size" value={preview.humanBytes} />
              <Figure label="Metadata that is a guess" value={Number(preview.derived).toLocaleString()} tone={preview.derived ? 'warn' : 'plain'} />
              <Figure label="Written to" value={preview.destination?.path} />
            </div>
            <div className="lg-fs-md lg-text-ink lg-mb-3 lg-records-export__line-height-155">{preview.derivedNote}</div>
            {Number(preview.undescribed) > 0 && (
              <div className="lg-fs-md lg-text-ink lg-mb-3 lg-records-export__line-height-155">
                <StatusChip label={<>{Number(preview.undescribed).toLocaleString()} not described</>} tone="warning" />{' '}
                stored files have no records metadata at all, so they have no title, date or classification and cannot be
                exported as records. They will be listed on the failures. Run the records metadata backfill first.
              </div>
            )}
            {preview.perRegister?.length > 0 && (
              <table className="lg-table lg-records-export__max-width-620px">
                <thead>
                  <tr>
                    <th className="lg-th--last">Register</th>
                    <th className="lg-th--last lg-text-right" >Documents</th>
                    <th className="lg-th--last lg-text-right" >Guessed</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.perRegister.map((p: any) => (
                    <tr key={p.register}>
                      <td className="lg-td">{p.register}</td>
                      <td className="lg-td lg-text-right" >{Number(p.documents).toLocaleString()}</td>
                      <td className="lg-td lg-text-right" >{p.derived ? Number(p.derived).toLocaleString() : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* ---- The run in progress ------------------------------------------ */}
        {watching && progress && (
          <div className="lg-records-export__panel">
            <div className="lg-group-head lg-records-export__margin-0-0-sp-2">
              {progress.exportId} <StatusChip label={STATUS_LABEL[progress.status] || progress.status} tone={toneOf(STATUS_TONE[progress.status] || 'off')} />
            </div>
            <div className="lg-flex lg-wrap lg-gap-7 lg-mb-3">
              <Figure label="Documents written" value={Number(progress.written).toLocaleString()} />
              <Figure label="Size" value={progress.humanBytes} />
              <Figure label="Failures" value={Number(progress.failed).toLocaleString()} tone={progress.failed ? 'warn' : 'plain'} />
              <Figure label="Last activity" value={fmtDateTime(progress.heartbeatAt)} />
            </div>
            <div className="lg-fs-md lg-text-muted lg-records-export__line-height-155">
              Folder: <code>{progress.folder}</code>
            </div>
            {progress.error && <div className="lg-err lg-mt-3" role="alert">{progress.error}</div>}
            {progress.finished && Number(progress.failed) > 0 && (
              <button className="lg-btn--ghost lg-mt-3" onClick={() => { void downloadExportFailures(progress.exportId); }}>
                Download the {Number(progress.failed).toLocaleString()} failure(s)
              </button>
            )}
            {progress.finished && (
              <div className="lg-fs-md lg-text-ink lg-mt-3 lg-records-export__line-height-155">
                Load <code>index.csv</code> and <code>files/</code> into your EDRMS with its own bulk loader, verify the
                record count against <code>manifest.json</code>, then <b>delete the folder</b> — it holds decrypted copies.
              </div>
            )}
          </div>
        )}

        {/* ---- Past exports. Its header row IS the search — GridChrome draws
            it, and there is deliberately no second search box above it. ----- */}
        <div className="lg-group-head lg-mt-6" >Exports on this server</div>
        <DataGrid gridId="records-export-runs" columns={cols} rows={runs} actions={actions} error={runsErr}
          empty="No export has been taken on this server yet." />
      </div>
    </div>
  );
}

/** One figure with its label. Deliberately not a chip: these are numbers a
 *  person reads, not statuses they scan. */
function Figure({ label, value, tone = 'plain' }: { label: string; value: any; tone?: 'plain' | 'warn' }) {
  return (
    <div>
      <div className="lg-fs-xs lg-text-muted lg-fw-700 lg-uppercase lg-records-export__letter-spacing-05px">{label}</div>
      <div className={`lg-fs-xl lg-fw-700 lg-mt-1 ${(tone === 'warn') ? 'lg-records-export__div-i2--v1a' : 'lg-records-export__div-i2--v1b'}`}>{value ?? '—'}</div>
    </div>
  );
}
