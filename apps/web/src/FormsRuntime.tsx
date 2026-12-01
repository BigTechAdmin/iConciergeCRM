import React, { useEffect, useState } from 'react';
import { fmtDateTime } from './ui';
import { lowcode, ScreenNode, ScreenRule, ScreenSubmission } from './api';
import { DynamicForm } from './DynamicForm';
import { FormInsights, SubmissionStage } from './FormInsights45';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import './styles/screens/batch4.css';

/* =============================================================================
 * FormsRuntime — the staff "Forms" area. Lists every PUBLISHED metadata screen,
 * renders any of them in the web app via DynamicForm, and — the half that was
 * missing — shows what people have actually SENT IN through each one.
 *
 * Until the submissions tab existed, a published form was write-only end to
 * end. A resident could complete "Report a Complaint", be thanked for it, and
 * the council had no screen, endpoint or export anywhere that could read the
 * complaint back. The entries were in the database and unreachable, which is a
 * worse outcome than not offering the form at all.
 * ===========================================================================*/
export function FormsRuntime({ canViewSubmissions = true, canManage = false }: { canViewSubmissions?: boolean; canManage?: boolean }) {
  const [screens, setScreens] = useState<any[] | null>(null);
  const [open, setOpen] = useState<{ key: string; name: string; layout: ScreenNode; rules: ScreenRule[]; version: number } | null>(null);
  const [tab, setTab] = useState<'fill' | 'entries' | 'insights'>('fill');
  const [stages, setStages] = useState<string[]>(['Received', 'In progress', 'Completed']);
  const [entries, setEntries] = useState<ScreenSubmission[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { lowcode.runtimeScreens().then(setScreens).catch((e) => { setError(e.message); setScreens([]); }); }, []);

  const openForm = async (key: string) => {
    setError(null);
    setTab('fill');
    setEntries(null);
    try { const d = await lowcode.runtimeScreen(key); setOpen(d); } catch (e: any) { setError(e.message); }
  };

  const loadEntries = async (key: string) => {
    setTab('entries');
    setError(null);
    try {
      setEntries(await lowcode.submissions(key));
      lowcode.analytics(key).then((a) => setStages(a.form.stages || stages)).catch(() => null);
    }
    catch (e: any) { setError(e.message); setEntries([]); }
  };

  /* ---- The screen heading -------------------------------------------------
     Both views opened with an <h2> and neither had an <h1>. a11y.ts takes the
     document title from `main h1` and returns early when it finds none, so
     opening Forms left the browser tab, the window list and the first thing a
     screen reader announces after the navigation naming the screen you had just
     left. WCAG 2.4.2 (Page Titled), Level A. The form's own name stays an <h2>
     under the bar, so nothing moves on screen. */
  if (open) {
    return (
      <div className="lg-app">
        <ScreenTitleBar {...moduleHeader('Forms', open.name)} />
        <div className="lg-p-6">
          <button onClick={() => setOpen(null)} className="lg-text-brand lg-pointer lg-fw-600 lg-mb-4 lg-forms-runtime__button">← Forms</button>
          <h2 className="lg-text-brand lg-forms-runtime__heading">{open.name}</h2>
          <div className="lg-text-muted lg-fs-sm lg-mb-4">Published v{open.version}</div>
          {error && <div className="lg-text-danger lg-mb-3 lg-forms-runtime__panel" role="alert">{error}</div>}

          {canViewSubmissions && (
            <div className="lg-flex lg-gap-2 lg-mb-4 lg-forms-runtime__box">
              <Tab label="Fill in" on={tab === 'fill'} onClick={() => setTab('fill')} />
              <Tab label="Submissions" on={tab === 'entries'} onClick={() => loadEntries(open.key)} />
              <Tab label="Insights" on={tab === 'insights'} onClick={() => setTab('insights')} />
            </div>
          )}

          {tab === 'fill' || !canViewSubmissions ? (
            <DynamicForm layout={open.layout} rules={open.rules} screenKey={open.key} version={open.version} onSubmitted={() => { /* keep open for another entry */ }} />
          ) : tab === 'insights' ? (
            <FormInsights formKey={open.key} canManage={canManage} />
          ) : (
            <Submissions rows={entries} formKey={open.key} stages={stages} canManage={canManage} onChanged={() => loadEntries(open.key)} />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Forms')} />
      <div className="lg-p-6">
        {error && <div className="lg-text-danger lg-mb-3 lg-forms-runtime__panel" role="alert">{error}</div>}
        {screens === null ? <div className="lg-text-muted">Loading…</div> : screens.length === 0 ? (
          !error && <div className="lg-text-muted">No forms have been published yet. Build one in Form Builder and publish it.</div>
        ) : (
          <div className="lg-grid lg-gap-3 lg-forms-runtime__box-2">
            {screens.map((s) => (
              /* A `<div onClick>` meant a published form could be opened only
                 with a mouse, WCAG 2.1.1 Keyboard, Level A. A <button> flushed
                 of its own chrome looks identical and is reachable by Tab. */
              <button type="button" key={s.key} onClick={() => openForm(s.key)} className="lg-p-4 lg-pointer lg-flex lg-justify-between lg-items-center lg-gap-3 lg-text-left lg-w-full lg-forms-runtime__button-2">
                <span>
                  <span className="lg-block lg-fw-700">{s.name}</span>
                  <span className="lg-block lg-text-muted lg-fs-sm">{s.key} · {s.screenType}</span>
                </span>
                <span className="lg-text-brand lg-fw-600">Open →</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Tab({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={`lg-pointer lg-fs-base lg-forms-runtime__tab-button lg-forms-runtime__button-i1 ${(on) ? 'lg-forms-runtime__button-i1--v1a' : 'lg-forms-runtime__button-i1--v1b'}`}>{label}</button>
  );
}

/** Every entry sent in through this form, newest first. Each answer is shown
 *  against the LABEL the person saw when they filled it in, so a form that has
 *  since been redesigned still reads correctly against its older entries. */
function Submissions({ rows, formKey, stages, canManage, onChanged }: { rows: ScreenSubmission[] | null; formKey: string; stages: string[]; canManage: boolean; onChanged: () => void }) {
  if (rows === null) return <div className="lg-text-muted">Loading…</div>;
  if (!rows.length) return <div className="lg-text-muted">Nothing has been submitted through this form yet.</div>;
  return (
    <div className="lg-grid lg-gap-3 lg-forms-runtime__submissions-box">
      {rows.map((r) => (
        <div key={r.id} className="lg-p-4 lg-forms-runtime__submissions-card">
          <div className="lg-flex lg-justify-between lg-gap-3 lg-mb-3 lg-fs-md lg-text-muted">
            <span><strong className="lg-forms-runtime__submissions-strong">{r.submittedBy}</strong>{r.customerEmail ? ` · ${r.customerEmail}` : ''} · {r.submittedByKind}</span>
            <span>{fmtDateTime(r.submittedAt)} · v{r.version}</span>
          </div>
          {r.answers.length === 0 ? <div className="lg-text-muted lg-fs-md">No answers recorded.</div> : (
            <table className="lg-w-full lg-collapse lg-fs-md">
              <tbody>
                {r.answers.map((a) => (
                  <tr key={a.key}>
                    <td className="lg-text-muted lg-forms-runtime__submissions-cell">{a.label}</td>
                    <td className="lg-pre-wrap lg-forms-runtime__submissions-cell-2">{a.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <SubmissionStage formKey={formKey} row={r} stages={stages} canManage={canManage} onChanged={onChanged} />
        </div>
      ))}
    </div>
  );
}
