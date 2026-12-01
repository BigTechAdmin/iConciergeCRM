import { useRef, useState } from 'react';
import { readCsvFile } from './csv-encoding.mjs';
import { api, proc } from './api';
import { useDialogForm, RequiredMark } from './Dialog';
import './styles/screens/batch4.css';

/* =============================================================================
 * PROCESS MAPPING, WITH HELP - the screens.
 *
 * Three panels, and one idea running through all of them: the model fills in a
 * DRAFT and a person decides. Nothing here publishes, nothing here touches a
 * published version, and every panel ends by telling the staff member what it
 * could not do rather than quietly leaving it out.
 *
 * The records panel is the one that is different on purpose. It does not write
 * anything at all: it hands back suggestions and a records officer accepts them
 * one at a time. A classification number is the field on this map with a legal
 * consequence attached - get it wrong and the record is destroyed on the wrong
 * date - so an "apply all" button would be the wrong affordance even though it
 * would be the convenient one.
 * ===========================================================================*/

function errText(e: any): string {
  const m = e?.message || String(e || '');
  return m.replace(/^\d+\s*/, '') || 'Something went wrong.';
}

function Notes({ notes }: { notes: string[] }) {
  if (!notes?.length) return null;
  return (
    <div className="lg-p-3 lg-mt-3 lg-process-ai-panels__notes-card">
      <div className="lg-fw-700 lg-fs-md lg-mb-1 lg-process-ai-panels__notes-box">
        What it could not do, and what it assumed
      </div>
      <ul className="lg-m-0 lg-pl-5 lg-fs-md lg-process-ai-panels__notes-list">
        {notes.map((n, i) => <li key={i}>{n}</li>)}
      </ul>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * 1 AND 2. DRAW THE MAP, FROM A DESCRIPTION OR FROM THE PROCEDURE
 * ------------------------------------------------------------------------- */
export function AiDraftPanel({ version, onReload }: { version: any; onReload: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [source, setSource] = useState<'description' | 'procedure'>('description');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<any | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const stepCount = (version.steps || []).length;

  async function readFile(f: File) {
    setErr(null);
    const lower = f.name.toLowerCase();
    try {
      if (lower.endsWith('.docx') || lower.endsWith('.doc')) {
        /* The SAME Word reader the document templates use. A second one here
           would be a second thing to keep working. */
        const b64 = await new Promise<string>((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(String(r.result).split(',')[1] || '');
          r.onerror = rej; r.readAsDataURL(f);
        });
        const html = (await api.extractTemplate(b64, f.name)).body || '';
        const el = document.createElement('div');
        el.innerHTML = html;
        setText((el.textContent || '').replace(/\n{3,}/g, '\n\n').trim());
      } else {
        // Decoded rather than assumed UTF-8 — see csv-encoding.mjs.
        setText((await readCsvFile(f)).text);
      }
      setSource('procedure');
    } catch (e: any) { setErr(errText(e)); }
  }

  async function run(replace: boolean) {
    setBusy(true); setErr(null); setResult(null);
    try {
      const r = await proc.aiDraft(version.id, { text, replace, source });
      setResult(r); setConfirmReplace(false); onReload();
    } catch (e: any) {
      const m = errText(e);
      if (/already has \d+ step/i.test(m)) { setConfirmReplace(true); setErr(m); }
      else setErr(m);
    } finally { setBusy(false); }
  }

  if (!open) {
    return (
      <div className="lg-mb-4">
        <button className="lg-btn--ghost" onClick={() => setOpen(true)}>
          {stepCount ? 'Redraw this map with AI' : 'Draft this map with AI'}
        </button>
        <span className="lg-hint lg-ml-3" >
          Describe the process, or paste in the procedure you already have.
        </span>
      </div>
    );
  }

  return (
    <div className="lg-p-4 lg-mb-4 lg-process-ai-panels__ai-draft-panel-card">
      <div className="lg-flex lg-justify-between lg-items-start lg-mb-2">
        <div className="lg-fw-700 lg-text-ink lg-fs-base">Draft this map</div>
        <button className="lg-btn--sm lg-process-ai-panels__ai-draft-panel-button" onClick={() => setOpen(false)}>Close</button>
      </div>
      <p className="lg-fs-md lg-text-muted lg-process-ai-panels__ai-draft-panel-para">
        This fills in the <b>draft</b>. It cannot publish, and it cannot touch the version the council is
        reading now. What comes back is a first cut to correct, not a map to accept: check the lanes, the
        approvals and the durations before anybody relies on it.
      </p>

      <div className="lg-flex lg-gap-2 lg-mb-2 lg-wrap">
        <button className={source === 'description' ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => setSource('description')}>
          Describe it
        </button>
        <button className={source === 'procedure' ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => setSource('procedure')}>
          I have a written procedure
        </button>
        <input ref={fileRef} type="file" accept=".docx,.doc,.txt,.md,.html,.htm" className="lg-process-ai-panels__input-i1"
               onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); }} />
        <button className="lg-btn--sm" onClick={() => fileRef.current?.click()}>Upload it (Word or text)</button>
      </div>

      <textarea
        className="lg-input lg-process-ai-panels__ai-draft-panel-textarea"
        value={text} onChange={(e) => setText(e.target.value)}
        placeholder={source === 'procedure'
          ? 'Paste the procedure here, or upload it above.'
          : 'Who does what, in what order, and what has to be approved. For example: "A resident lodges a '
            + 'development application at the counter. Customer Service checks the fee has been paid and '
            + 'creates the file. A planner assesses it against the LEP; anything over $500,000 also goes to '
            + 'the Manager Development Services. If information is missing we write to the applicant and wait."'} />
      <div className="lg-hint">
        The more the description says about <b>who</b> does each step and <b>what has to be approved</b>, the
        less you will have to correct afterwards.
      </div>

      {err ? (
        <div role="alert" className="lg-p-3 lg-fs-md lg-process-ai-panels__ai-draft-panel-panel">
          {err}
        </div>
      ) : null}

      <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap">
        {confirmReplace ? (
          <>
            <button className="lg-btn lg-process-ai-panels__ai-draft-panel-button-2" disabled={busy} onClick={() => run(true)}>
              Yes, replace the {stepCount} step{stepCount === 1 ? '' : 's'} on this draft
            </button>
            <button className="lg-btn--ghost" onClick={() => { setConfirmReplace(false); setErr(null); }}>Keep what is there</button>
          </>
        ) : (
          <button className="lg-btn" disabled={busy || text.trim().length < 40} onClick={() => run(false)}>
            {busy ? 'Drafting…' : 'Draft the map'}
          </button>
        )}
      </div>

      {result ? (
        <div className="lg-mt-3">
          <div className="lg-p-3 lg-fs-md lg-process-ai-panels__ai-draft-panel-card-2">
            Drafted {result.steps} step{result.steps === 1 ? '' : 's'} across {result.lanes} lane
            {result.lanes === 1 ? '' : 's'}, with {result.transitions} arrow{result.transitions === 1 ? '' : 's'}.
            Nothing is published: this is your draft to correct.
          </div>
          <Notes notes={result.notes || []} />
        </div>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * 3. THE RECORDS, AND THE CLASS EACH ONE BELONGS TO
 * ------------------------------------------------------------------------- */
export function AiRecordsPanel({ version, onReload }: { version: any; onReload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [out, setOut] = useState<any | null>(null);
  const [added, setAdded] = useState<Record<number, boolean>>({});

  async function suggest() {
    setBusy(true); setErr(null); setAdded({});
    try { setOut(await proc.aiRecords(version.id)); }
    catch (e: any) { setErr(errText(e)); } finally { setBusy(false); }
  }

  async function accept(i: number, s: any, cls: any) {
    setErr(null);
    try {
      await proc.saveStepRecord(version.id, {
        stepId: s.stepId, recordName: s.recordName, action: s.action,
        classificationNumber: cls?.number || null, isEvidence: s.isEvidence,
      });
      setAdded((a) => ({ ...a, [i]: true }));
      onReload();
    } catch (e: any) { setErr(errText(e)); }
  }

  return (
    <div className="lg-mt-4">
      <button className="lg-btn--ghost" disabled={busy} onClick={suggest}>
        {busy ? 'Working…' : 'Suggest the records with AI'}
      </button>
      <span className="lg-hint lg-ml-3" >
        What each step creates, and which class it belongs to. Nothing is added until you say so.
      </span>

      {err ? (
        <div role="alert" className="lg-p-3 lg-mt-3 lg-fs-md lg-process-ai-panels__ai-records-panel-panel">
          {err}
        </div>
      ) : null}

      {out ? (
        <div className="lg-mt-3 lg-p-4 lg-mb-4 lg-process-ai-panels__ai-draft-panel-card">
          <div className="lg-fw-700 lg-text-ink lg-fs-base lg-mb-1">
            {out.suggestions.length} suggestion{out.suggestions.length === 1 ? '' : 's'}
          </div>
          <p className="lg-fs-md lg-text-muted lg-process-ai-panels__ai-draft-panel-para">
            <b>The class never comes from the AI.</b> It proposes what the record is; the number is then looked
            up in the disposal authorities loaded on this system, and only a class that is actually in one can
            appear below. A retention period beside a number is that authority's own.
            {out.unclassified ? ` ${out.unclassified} of these found no matching class, and are offered without one.` : ''}
          </p>
          <Notes notes={out.notes || []} />

          <table className="lg-table lg-mt-3" >
            <thead><tr>
              <th className="lg-th--last">Step</th>
              <th className="lg-th--last">Record</th>
              <th className="lg-th--last">Class, and what it means</th>
              <th className="lg-th--last"></th>
            </tr></thead>
            <tbody>
              {out.suggestions.map((s: any, i: number) => (
                <tr key={i}>
                  <td className="lg-td">
                    {s.stepRef}. {s.stepName}
                    {s.stepAlreadyHasRecords
                      ? <div className="lg-fs-sm lg-process-ai-panels__notes-box">This step already has records mapped.</div>
                      : null}
                  </td>
                  <td className="lg-td">
                    <div className="lg-fw-600">{s.recordName}</div>
                    <div className="lg-fs-sm lg-text-muted">{s.action}{s.isEvidence ? ' · evidence' : ''}</div>
                  </td>
                  <td className="lg-td">
                    {!s.classCandidates.length ? (
                      <span className="lg-text-muted">No class in the loaded authorities matched. Add it by hand.</span>
                    ) : s.classCandidates.map((c: any, n: number) => (
                      <div key={c.number} className="lg-mb-1">
                        <span className={`lg-fs-md lg-process-ai-panels__ai-records-panel-text ${(n === 0) ? 'lg-process-ai-panels__span-i2--v1a' : 'lg-process-ai-panels__span-i2--v1b'}`}>{c.number}</span>
                        {' '}{c.name}
                        <span className="lg-text-muted lg-fs-sm">
                          {c.retentionYears != null ? ` · keep ${c.retentionYears} year${c.retentionYears === 1 ? '' : 's'}` : ''}
                          {c.disposalAction ? `, then ${String(c.disposalAction).replace(/_/g, ' ')}` : ''}
                        </span>
                        {added[i] ? null : (
                          <button className="lg-btn--sm lg-ml-2 lg-fs-sm lg-process-ai-panels__ai-records-panel-button"
                                  onClick={() => accept(i, s, c)}>Use this one</button>
                        )}
                      </div>
                    ))}
                  </td>
                  <td className="lg-td">
                    {added[i]
                      ? <span className="lg-fw-600 lg-fs-md lg-process-ai-panels__ai-records-panel-text-2">Added</span>
                      : <button className="lg-btn--sm" onClick={() => accept(i, s, null)}>Add without a class</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * 4. THE FUTURE STATE
 * ------------------------------------------------------------------------- */
export function AiFutureStatePanel({ processId, reviews, onReload }: {
  processId: string; reviews: any[]; onReload: () => void;
}) {
  const withFindings = (reviews || []).filter((r) => String(r.findings || '').trim());
  const [reviewId, setReviewId] = useState<string>(withFindings[0]?.id || '');
  const form = useDialogForm();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<any | null>(null);

  if (!reviews?.length) return null;

  async function run() {
    setBusy(true); setErr(null); setResult(null);
    try { setResult(await proc.aiFutureState(processId, reviewId)); onReload(); }
    catch (e: any) { setErr(errText(e)); } finally { setBusy(false); }
  }

  return (
    <div className="lg-mt-4 lg-p-4 lg-mb-4 lg-process-ai-panels__ai-draft-panel-card">
      <div className="lg-fw-700 lg-text-ink lg-fs-base lg-mb-1">Draft the future state</div>
      <p className="lg-fs-md lg-text-muted lg-process-ai-panels__ai-draft-panel-para">
        Takes the map as it was when the review looked at it, plus what the review found, and drafts what the
        process could look like instead. It is a <b>draft proposal</b>: every change it makes is listed so the
        committee paper writes itself, and nothing reaches the published map until somebody publishes it.
        A step marked mandatory is never removed.
      </p>
      {!withFindings.length ? (
        <div className="lg-fs-md lg-process-ai-panels__notes-box">
          No review on this process has findings recorded yet. Write down what the review found first: the
          future state is drawn from the findings, and one drawn from nothing is a guess.
        </div>
      ) : (
        <>
          <label className="lg-label" htmlFor={form.id('reviewId')}>From which review<RequiredMark /></label>
          <select {...form.require('reviewId', 'From which review', reviewId)} className="lg-input lg-process-ai-panels__select-i3" value={reviewId} onChange={(e) => setReviewId(e.target.value)}>
            {withFindings.map((r) => <option key={r.id} value={r.id}>{r.code} {r.title}</option>)}
          </select>
          {form.banner}
          <div>
            <button {...form.saveButton(run, { busy })} className="lg-btn">
              {busy ? 'Drafting…' : 'Draft the future state'}
            </button>
            {form.whyDisabled}
          </div>
        </>
      )}

      {err ? (
        <div role="alert" className="lg-p-3 lg-mt-3 lg-fs-md lg-process-ai-panels__ai-records-panel-panel">
          {err}
        </div>
      ) : null}

      {result ? (
        <div className="lg-mt-3">
          <div className="lg-p-3 lg-fs-md lg-process-ai-panels__ai-draft-panel-card-2">
            A future-state draft has been created with {result.steps} step{result.steps === 1 ? '' : 's'}. Open the
            Map tab to see it beside the current state, and the comparison will tell you what the change is worth.
          </div>
          <Notes notes={result.notes || []} />
        </div>
      ) : null}
    </div>
  );
}
