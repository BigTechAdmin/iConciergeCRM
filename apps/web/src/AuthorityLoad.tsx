import { CSSProperties, useState } from 'react';
import { Lead } from './ScreenTabs';
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import { api } from './api';
import { PURPLE, cssVars, cssPx } from './ui';
import { Drawer } from './Drawer';
/* THE PRODUCT'S OWN DIALOG, not the browser's. See Dialog.tsx. */
import { useConfirm, RequiredMark, useDialogForm } from './Dialog';
import './styles/screens/batch5.css';
/* =============================================================================
 * LOADING AN AUTHORITY, WALKED THROUGH.
 *
 * ---- The complaint this exists to answer ------------------------------------
 * "Make it clearer how to load the disposal authorities." The mechanism was
 * built and worked; the screen did not explain itself. A records officer asked
 * to load FA450 was shown a button that navigated away to a data-migration
 * wizard listing forty datasets, one of which was theirs, and nothing anywhere
 * said which of the two published files to fetch, where from, what would happen
 * to the classes already in the register, or what would happen to their own
 * corrections.
 *
 * ---- The walk ----------------------------------------------------------------
 *   1. WHICH FILE, AND WHERE FROM. The two published exports, what each one is,
 *      and how they relate: the classification is what a person FILES INTO, the
 *      schedule is the RULE THAT FOLLOWS from filing there. A scheme with no
 *      schedule behind it sentences nothing.
 *   2. WHAT IT WOULD DO, before a byte is written — how many classes are new,
 *      changed, unchanged, and how many of the council's own corrections are
 *      left alone, plus every row the parser could not read WITH ITS ROW NUMBER
 *      AND THE REASON.
 *   3. LOAD IT, and then the result in the operator's own terms — including
 *      whether disposal is still blocked, and the sentence that has to be there
 *      every time: nothing is destroyed by loading an authority.
 *
 * ---- Why the preview can be trusted -----------------------------------------
 * The preview is not a simulation. The server runs the load — every insert,
 * every trigger leg, every recompute — inside a transaction and ROLLS IT BACK.
 * So the counts are counts of writes that really happened and were then undone,
 * and a preview cannot create an authority, cannot write a class, and cannot
 * unblock disposal. See apps/api/src/disposal/authority-load.service.ts.
 * ===========================================================================*/


function Count({ label, value, tone = 'plain' }: { label: string; value: number; tone?: 'plain' | 'warn' | 'stop' }) {
  return (
    <div className="lg-authority-load__div-i1">
      <div className="lg-fs-2xl lg-fw-700 lg-authority-load__div-i2" style={cssVars({ '--lg-authority-load-i2-color': cssPx(tone === 'stop' ? 'var(--lg-red-600-3)' : tone === 'warn' ? 'var(--lg-orange-700)' : PURPLE) })}>
        {Number(value ?? 0).toLocaleString('en-AU')}
      </div>
      <div className="lg-fs-xs lg-text-muted lg-fw-600 lg-authority-load__count-box">{label}</div>
    </div>
  );
}

export function LoadAuthorityDrawer({ onClose, onLoaded }: { onClose: () => void; onLoaded: () => void }) {
  const [fileName, setFileName] = useState<string>('');
  const [content, setContent] = useState<string>('');
  const form = useDialogForm();
  const [report, setReport] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /* What character set the chosen file turned out to be, when it was not
     UTF-8. Shown rather than decided quietly — see csv-encoding.mjs. */
  const [encodingNote, setEncodingNote] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  const choose = async (f: File | null | undefined) => {
    setReport(null); setErr(null); setDone(false);
    if (!f) { setFileName(''); setContent(''); return; }
    setFileName(f.name);
    /* Decoded from BYTES rather than read as text, so the character set is read
     * off the file instead of assumed to be UTF-8. The published authority
     * exports are Excel "Unicode Text" (UTF-16 with a byte-order mark) and the
     * decoder handles that signature directly; a UTF-16 file with NO mark still
     * arrives with a NUL between every character, and the server's
     * repairUtf16Text detects and repairs that shape. The two compose: this
     * removes the common case, that one catches the rest. */
    try {
      const read = await readCsvFile(f);
      setContent(read.text);
      setEncodingNote(encodingNotice(read));
    } catch {
      setErr('That file could not be read from your computer. Try downloading it again.');
    }
  };

  const run = async (commit: boolean) => {
    setBusy(true); setErr(null);
    try {
      const r = commit ? await api.loadAuthorityFile(fileName, content) : await api.previewAuthorityFile(fileName, content);
      setReport(r);
      if (commit && !r.refusal) { setDone(true); onLoaded(); }
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally { setBusy(false); }
  };

  const kindWord = report?.kind === 'classification' ? 'business classification scheme' : 'schedule of retention classes';
  const blocked = report?.authority?.blocksDisposalAfter;

  return (
    <Drawer width={760} title="Load a retention and disposal authority" onClose={onClose}
      footer={<>
        {form.banner}
        <button className="lg-btn--ghost" onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>
        {!done && (
          <>{form.whyDisabled}<button {...form.saveButton(() => void run(false), { busy })} className="lg-btn--ghost">
            {busy ? 'Reading…' : 'Show me what this would do'}
          </button></>
        )}
        {!done && report && !report.refusal && (
          <button className="lg-btn" disabled={busy}
            onClick={() => { void (async () => {
              if (await ask({
                title: `Load ${report.authority?.number} from ${fileName}?`,
                consequence: 'This writes the classes into the register. Nothing is destroyed by it, and nothing already '
                  + 'sentenced changes class — a record keeps whatever it was given until somebody resentences it.',
                confirmLabel: 'Load it into the register',
              }) === null) return;
              void run(true);
            })(); }}>
            {busy ? 'Loading…' : 'Load it into the register'}
          </button>
        )}
      </>}>
      <div className="lg-drawer-body">
        {/* The product's own confirmation dialog. See Dialog.tsx. */}
        {confirmNode}
        {err && <div className="lg-err" role="alert">{err}</div>}
        {encodingNote && (
          <div role="status" className="lg-fs-md lg-mb-3 lg-authority-load__load-authority-drawer-box">
            {encodingNote}
          </div>
        )}

        {/* ---- 1. Which file, and where from ------------------------------ */}
        <div className="lg-group-head lg-mt-0">1 · Get the file from State Archives</div>
        <Lead>
          NSW State Archives publish every authority on its own page, as <b>two exports</b>. Open the authority's page,
          download the export, and — if it opens in Excel — save it as <b>Unicode Text (*.txt)</b>. Upload it exactly as
          it came: do not rename its columns, do not delete the rows you think you do not need, and do not retype
          anything. An authority is a legal instrument, and a retention period retyped one year short is an unlawful
          destruction that nothing can undo.
        </Lead>
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-3">
          <div className="lg-flex-1 lg-authority-load__load-authority-drawer-box-2 lg-authority-load__div-i3">
            <div className="lg-fw-700 lg-fs-md lg-text-brand">The Schedule</div>
            <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-authority-load__load-authority-drawer-box-3">
              The retention rules: what is kept, for how long, from what event, and what happens at the end.
              This is the file that lets a record fall due. <b>Load this one first.</b>
            </div>
          </div>
          <div className="lg-flex-1 lg-authority-load__load-authority-drawer-box-2 lg-authority-load__div-i3">
            <div className="lg-fw-700 lg-fs-md lg-text-brand">The Classification</div>
            <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-authority-load__load-authority-drawer-box-3">
              The business classification scheme — the named, numbered tree an officer actually <b>files into</b>.
              Each entry points at the schedule class that follows from filing there.
            </div>
          </div>
        </div>
        <div className="lg-authority-load__panel lg-authority-load__panel--plain">
          <b>How the two fit together.</b> Nobody in a council sits down and picks a retention rule; they pick a place to
          file something, and the retention follows. The <b>classification is what a person files into</b>; the
          <b> schedule is the rule that follows from it</b>. An entry in the scheme whose schedule class is not loaded
          sentences <b>nothing</b> — so after a load this screen counts those and names them. The two files may be
          loaded in either order, and iConciergeCRM works out which of the two you have chosen from its columns.
        </div>

        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('file')}>The file you downloaded<RequiredMark /></label>
          {/* A file input IS a field with somewhere to put a cursor, so this goes
              through require() like any other: what is "filled" is the text the
              browser read out of the chosen file. */}
          <input {...form.require('file', 'The file you downloaded', content)} type="file" accept=".txt,.tsv,.csv,text/plain" className="lg-input lg-p-2" onChange={(e) => choose(e.target.files?.[0])} />
          <div className="lg-hint">
            Tab separated, and usually UTF-16 — both are read. Nothing is uploaded to anybody: the file is read in this
            browser and sent to your own council's server.
          </div>
        </div>

        {/* ---- 2. What it would do ---------------------------------------- */}
        <div className="lg-group-head">2 · See what it would do — before anything is written</div>
        {!report && (
          <Lead>
            Choose the file and press <b>Show me what this would do</b>. iConciergeCRM runs the whole load and then undoes it,
            so what you are shown is exactly what will happen — how many classes are new, how many change, how many are
            already right, which of your own corrections are left alone, and every row it could not read with the row
            number and the reason. <b>Nothing is written until you say so.</b>
          </Lead>
        )}

        {report?.refusal && (
          <div className="lg-authority-load__div-i4" role="alert">
            <b>This file was refused, and nothing was read from it.</b>
            <div className="lg-mt-2">{report.refusal}</div>
          </div>
        )}

        {report && !report.refusal && (
          <>
            <div className={`lg-authority-load__panel ${done ? 'lg-authority-load__panel--good' : 'lg-authority-load__panel--plain'}`} role="status">
              <b>
                {done ? 'Loaded. ' : 'Nothing has been written yet. '}
                {report.authority?.number} — {report.authority?.title}
              </b>
              {report.authority?.isNew && <span> · new to the register</span>}
              <div className="lg-mt-1">
                {fileName} reads as the <b>{kindWord}</b>, {Number(report.rows?.total ?? 0).toLocaleString('en-AU')} row(s).
              </div>
            </div>

            {report.kind === 'schedule' && (
              <>
                <div className="lg-flex lg-gap-6 lg-wrap lg-mb-4">
                  <Count label="New classes" value={report.classes.new} />
                  <Count label="Classes that change" value={report.classes.changed} tone={report.classes.changed ? 'warn' : 'plain'} />
                  <Count label="Already the same" value={report.classes.unchanged} />
                  <Count label="Your corrections, left alone" value={report.classes.kept} tone={report.classes.kept ? 'warn' : 'plain'} />
                  <Count label="Rows it could not read" value={report.rows.unreadable} tone={report.rows.unreadable ? 'stop' : 'plain'} />
                </div>
                <div className="lg-flex lg-gap-6 lg-wrap lg-mb-4">
                  <Count label="Disposal classes" value={report.contents?.classes ?? 0} />
                  <Count label="Headings (nothing is sentenced to one)" value={report.contents?.headings ?? 0} />
                  <Count label="Triggers in total" value={report.contents?.legs ?? 0} />
                  <Count label="Run from more than one date" value={report.contents?.multi ?? 0} />
                  <Count label="Measured in months" value={report.contents?.months ?? 0} />
                  <Count label="A person must decide" value={report.contents?.needingReview ?? 0} />
                </div>
              </>
            )}

            {report.kind === 'classification' && report.classification && (
              <div className="lg-flex lg-gap-6 lg-wrap lg-mb-4">
                <Count label="New filing places" value={report.classification.new} />
                <Count label="That change" value={report.classification.changed} />
                <Count label="Already the same" value={report.classification.unchanged} />
                <Count label="Joined to a disposal class" value={report.classification.linked} />
                <Count label="Sentence NOTHING — class not loaded" value={report.classification.unresolved}
                  tone={report.classification.unresolved ? 'stop' : 'plain'} />
              </div>
            )}

            {/* THE ROWS IT COULD NOT READ, WITH THE ROW NUMBER AND THE REASON.
                A count on its own sends somebody to scroll a spreadsheet of 1,016
                rows looking for something they cannot see. */}
            {!!report.unreadable?.length && (
              <>
                <div className="lg-authority-load__div-i4">
                  <b>{report.rows.unreadable.toLocaleString('en-AU')} row(s) could not be read.</b> Loading anyway is
                  allowed and is sometimes right — but the authority is then marked <b>PARTLY LOADED</b>, and a partly
                  loaded authority <b>blocks disposal exactly as an unloaded one does</b>. A class list with holes in it
                  must never authorise a destruction.
                </div>
                <div className="lg-mb-3 lg-authority-load__load-authority-drawer-box-4 lg-authority-load__div-i5">
                  <table className="lg-w-full lg-collapse">
                    <thead><tr><th className="lg-authority-load__th-i8">Row</th><th className="lg-authority-load__th-i9">Class</th><th className="lg-authority-load__th-i10">Why it could not be read</th></tr></thead>
                    <tbody>
                      {report.unreadable.map((u: any, i: number) => (
                        <tr key={i}>
                          <td className="lg-authority-load__cell">{u.line}</td>
                          <td className="lg-authority-load__cell">{u.reference || <span className="lg-empty">—</span>}</td>
                          <td className="lg-authority-load__cell">{u.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {!!report.ragged?.length && (
              <div className="lg-authority-load__div-i11">
                <b>{report.ragged.length} row(s) have a different number of columns from the heading row</b>
                {' '}(rows {report.ragged.slice(0, 12).map((r: any) => r.line).join(', ')}). A period that has moved into
                the wrong column looks exactly like a correct one, so check those rows against the published authority
                before loading.
              </div>
            )}

            {/* THE COUNCIL'S OWN CORRECTIONS. Left alone, and never left unmentioned. */}
            {!!report.classes?.kept && (
              <div className="lg-authority-load__div-i11">
                <b>{report.classes.kept.toLocaleString('en-AU')} class(es) this council has corrected are left exactly as
                they are.</b> A correction of yours is never overwritten by a load. Check these against the new issue
                yourself — the authority may have caught up with your correction, or may now say something different:
                <ul className="lg-p-0 lg-authority-load__load-authority-drawer-list">
                  {report.classes.keptExamples.map((k: any) => (
                    <li key={k.classNo} className="lg-mb-1">
                      <b>{k.classNo}</b>
                      {k.differences?.length
                        ? <> — the file differs on {k.differences.join('; ')}</>
                        : <> — the file says the same thing</>}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!!report.classes?.changedExamples?.length && (
              <div className="lg-authority-load__div-i13">
                <b>What changes.</b>
                <ul className="lg-p-0 lg-authority-load__load-authority-drawer-list">
                  {report.classes.changedExamples.map((k: any) => (
                    <li key={k.classNo} className="lg-mb-1">
                      <b>{k.classNo}</b>{k.differences?.length ? <> — {k.differences.join('; ')}</> : null}
                    </li>
                  ))}
                </ul>
                {report.classes.changed > report.classes.changedExamples.length && (
                  <div className="lg-mt-1">…and {(report.classes.changed - report.classes.changedExamples.length).toLocaleString('en-AU')} more.</div>
                )}
              </div>
            )}

            {!!report.classification?.unresolved && (
              <div className="lg-authority-load__div-i4">
                <b>{report.classification.unresolved.toLocaleString('en-AU')} filing place(s) name a schedule class that
                is not in the register.</b> Filing a record there sentences nothing — no retention period follows, and
                the record is never proposed for disposal at all.{' '}
                {report.classification.unresolvedExamples.map((e: any) => `${e.number} → ${e.scheduleClassNo}`).join(', ')}.
                Load that authority's schedule export and they join themselves.
              </div>
            )}

            <div className={`lg-authority-load__panel ${blocked ? 'lg-authority-load__panel--stop' : 'lg-authority-load__panel--good'}`} role="status">
              <b>{blocked ? 'Disposal stays blocked under this authority.' : 'Disposal is not blocked under this authority.'}</b>
              <div className="lg-mt-1">{report.summary}</div>
            </div>

            {!done && (
              <div className="lg-fs-sm lg-text-muted lg-authority-load__load-authority-drawer-box-3">
                Everything above was worked out by running the load and undoing it. <b>Nothing has been written.</b>{' '}
                Press <b>Load it into the register</b> to do it for real.
              </div>
            )}
          </>
        )}

        {/* ---- 3. What happens after ------------------------------------- */}
        {done && (
          <div className="lg-authority-load__div-i16">
            <b>{report?.authority?.number} is loaded.</b> Its classes are in the register and this council's own
            corrections were left alone. <b>Nothing has been destroyed.</b> A record is only ever destroyed on a
            disposal run that somebody proposed, somebody else authorised, and then executed.
          </div>
        )}
      </div>
    </Drawer>
  );
}
