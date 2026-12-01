import { useEffect, useMemo, useState } from 'react';
import { api as core, auth } from './api';
import { previewStaffTheme } from './theme';
import { fmtDateTime, useFlash } from './ui';

/* =============================================================================
 * ADMINISTRATION, COUNCIL IDENTITY, APPEARANCE: the council theme editor
 * (Styling Migration R5).
 *
 * One place where a staff member changes how BOTH apps look, in plain words:
 * "Text", "Cards and panels", "Errors and alerts", "Body text", "Large
 * corners". Each row sets the matching values in the staff app and the
 * resident app together, unless "Different in each app" is ticked. Every
 * token is still reachable under Advanced for somebody who needs one value.
 *
 * Nothing changes for anybody until it is published, and it gets there the
 * way the spec sets out:
 *   Draft      edit freely, see it on this screen straight away (only you see it)
 *   In test    checked for readability; live in the Test environment; a preview
 *              link opens the resident app wearing it; the visual regression
 *              suite runs against it and lists every screen that changed
 *   Approved   by a second person, who accepts each listed difference
 *   Published  live for everybody, numbered, never edited; any earlier version
 *              restores in one step
 * ===========================================================================*/

type Version = {
  id: string; version: number | null; stage: string; tokens: { staff?: Record<string, any>; resident?: Record<string, any> };
  reason: string | null; validation: any; regression: any; authorId: string | null; authorName: string | null; createdAt: string;
  updatedAt: string; approverName: string | null; approvedAt: string | null; publishedByName: string | null; publishedAt: string | null; restoredFrom: string | null;
};
/* Build 61: the status colours a theme cannot change (the server refuses them too; theme.schema.ts PROTECTED_SEMANTIC). */
const FIXED_NAMES = new Set(['--lg-danger', '--lg-danger-text', '--lg-danger-wash', '--lg-success', '--lg-success-wash', '--lg-warning', '--lg-warning-text', '--lg-warning-wash', '--lg-info', '--lg-info-wash',
  'colors.danger', 'colors.dangerBg', 'colors.success', 'colors.successBg', 'colors.warn', 'colors.warnBg', '--lg-magenta-700', 'colors.environment']);
type Concept = { key: string; group: string; label: string; help?: string; staff: string[]; resident: string[]; fixed?: boolean };
type Schema = { concepts: Concept[]; staff: Array<{ name: string; value: string; kind: string }>; resident: Array<{ name: string; value: any; kind: string }> };

const STAGE_LABEL: Record<string, string> = { draft: 'Draft', in_test: 'In test', approved: 'Approved', published: 'Published', superseded: 'Earlier version', withdrawn: 'Withdrawn' };
const api = {
  schema: (): Promise<Schema> => core.themeSchema(),
  list: (): Promise<{ versions: Version[]; events: any[] }> => core.themeVersions(),
  create: (b: any): Promise<Version> => core.themeCreate(b),
  update: (id: string, b: any): Promise<Version> => core.themeUpdate(id, b),
  validate: (tokens: any): Promise<any> => core.themeValidate(tokens),
  act: (id: string, action: string, b: any = {}): Promise<any> => core.themeAct(id, action, b),
};

const isColour = (k: string) => k === 'colour';
const px = (v: any) => Number(String(v).replace(/px$/, ''));

export function ThemeEditor({ canEdit }: { canEdit: boolean }) {
  const [schema, setSchema] = useState<Schema | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [me, setMe] = useState<string | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ staff: Record<string, any>; resident: Record<string, any> }>({ staff: {}, resident: {} });
  const [reason, setReason] = useState('');
  const [split, setSplit] = useState<Record<string, boolean>>({});
  const [check, setCheck] = useState<any>(null);
  const [advanced, setAdvanced] = useState(false);
  const [filter, setFilter] = useState('');
  const [previewOn, setPreviewOn] = useState(false);
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const [restoreReason, setRestoreReason] = useState('');
  const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash();

  const load = async (keep?: string) => {
    const [s, l] = await Promise.all([api.schema(), api.list()]);
    setSchema(s); setVersions(l.versions); setEvents(l.events);
    const pick = keep ? l.versions.find((v) => v.id === keep) : l.versions.find((v) => ['draft', 'in_test', 'approved'].includes(v.stage)) || l.versions.find((v) => v.stage === 'published');
    setSelId(pick?.id || null);
    if (pick) { setDraft({ staff: { ...(pick.tokens?.staff || {}) }, resident: { ...(pick.tokens?.resident || {}) } }); setReason(pick.reason || ''); }
  };
  useEffect(() => { load().catch((e) => setFlash(String(e?.message || e), 'fail')); auth.me().then((u: any) => setMe(u?.id || null)).catch(() => {}); }, []);
  useEffect(() => () => previewStaffTheme(null), []);

  const sel = versions.find((v) => v.id === selId) || null;
  const editable = canEdit && sel?.stage === 'draft';
  const defStaff = useMemo(() => Object.fromEntries((schema?.staff || []).map((t) => [t.name, t.value])), [schema]);
  const defRes = useMemo(() => Object.fromEntries((schema?.resident || []).map((t) => [t.name, t.value])), [schema]);
  const kindStaff = useMemo(() => Object.fromEntries((schema?.staff || []).map((t) => [t.name, t.kind])), [schema]);
  const kindRes = useMemo(() => Object.fromEntries((schema?.resident || []).map((t) => [t.name, t.kind])), [schema]);
  const valS = (n: string) => draft.staff[n] ?? defStaff[n];
  const valR = (n: string) => draft.resident[n] ?? defRes[n];

  // Live readability check as values change (the server is the authority on save).
  useEffect(() => {
    if (!schema) return;
    const t = setTimeout(() => { api.validate(draft).then(setCheck).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [draft, schema]);
  useEffect(() => { if (previewOn) previewStaffTheme({ ...draft.staff }); }, [draft, previewOn]);

  const setStaff = (n: string, v: any) => setDraft((d) => ({ ...d, staff: { ...d.staff, [n]: v } }));
  const setRes = (n: string, v: any) => setDraft((d) => ({ ...d, resident: { ...d.resident, [n]: v } }));

  /* A colour row sets every token it names in both apps (unless split). A size
     row is a percentage of the shipped defaults, so "Body text 110%" keeps the
     scale's steps apart while making all of them larger. */
  const conceptColour = (c: Concept) => (c.staff[0] ? valS(c.staff[0]) : valR(c.resident[0]));
  const conceptScale = (c: Concept) => {
    const n = c.staff[0] || c.resident[0]; const def = c.staff[0] ? px(defStaff[n]) : px(defRes[n]); const cur = c.staff[0] ? px(valS(n)) : px(valR(n));
    return def ? Math.round((cur / def) * 100) : 100;
  };
  const setConceptColour = (c: Concept, v: string, which: 'both' | 'staff' | 'resident' = 'both') => {
    setDraft((d) => {
      const staff = { ...d.staff }; const resident = { ...d.resident };
      if (which !== 'resident') for (const n of c.staff) staff[n] = v;
      if (which !== 'staff') for (const n of c.resident) resident[n] = v;
      return { staff, resident };
    });
  };
  const setConceptScale = (c: Concept, pct: number) => {
    setDraft((d) => {
      const staff = { ...d.staff }; const resident = { ...d.resident };
      for (const n of c.staff) staff[n] = `${Math.round(px(defStaff[n]) * pct / 100)}px`;
      for (const n of c.resident) resident[n] = Math.round(px(defRes[n]) * pct / 100);
      return { staff, resident };
    });
  };

  async function run(f: () => Promise<any>, ok: string, keep?: string | null) {
    setBusy(true); setFlash(null);
    try { const r = await f(); setFlash(ok); await load(keep === undefined ? (r?.id || selId || undefined) : keep || undefined); }
    catch (e: any) { setFlash(String(e?.message || e), 'fail'); }
    finally { setBusy(false); }
  }

  if (!schema) return <div className="lg-p-4 lg-text-muted">{flashRegion}Loading…</div>;
  const published = versions.find((v) => v.stage === 'published');
  const groups = [...new Set(schema.concepts.map((c) => c.group))];
  const failing = (check?.contrast || []).filter((x: any) => !x.ok);
  const regScreens: any[] = sel?.regression?.screens || [];
  const changedScreens = regScreens.filter((s) => s.changedPixels > 0);
  const isAuthor = !!(sel?.authorId && me && sel.authorId === me);

  return (
    <div className="lg-theme">
      {flashRegion}
      <p className="lg-theme__lead">
        How the staff app and the resident app look: colours, text sizes and corners. A change made here is held until it has
        passed the readability checks and the visual regression suite and a second person has approved it. Then it reaches every
        screen in both apps, with no new build or app store release. The council colour itself is on the Brand tab.
      </p>

      <div className="lg-theme__status" role="status">
        <b>Live now:</b> {published ? `version ${published.version}, published ${fmtDateTime(published.publishedAt)} by ${published.publishedByName || 'unknown'}` : 'the shipped defaults (nothing published yet)'}
      </div>

      <div className="lg-theme__layout">
        <section className="lg-theme__main" aria-label="Theme">
          <div className="lg-theme__bar">
            <label className="lg-label" htmlFor="theme-version">Version</label>
            <select id="theme-version" className="lg-input lg-theme__picker" value={selId || ''} onChange={(e) => { const v = versions.find((x) => x.id === e.target.value); setSelId(v?.id || null); if (v) { setDraft({ staff: { ...(v.tokens?.staff || {}) }, resident: { ...(v.tokens?.resident || {}) } }); setReason(v.reason || ''); } }}>
              {!versions.length && <option value="">No versions yet</option>}
              {versions.map((v) => <option key={v.id} value={v.id}>{v.version ? `Version ${v.version}` : 'Unnumbered'} · {STAGE_LABEL[v.stage]} · {fmtDateTime(v.updatedAt)}{v.authorName ? ` · ${v.authorName}` : ''}</option>)}
            </select>
            {canEdit && <button type="button" className="lg-btn" disabled={busy} onClick={() => run(() => api.create({ reason: '' }), 'A new draft has been started from the version that is live now.', null)}>Start a new draft</button>}
          </div>

          {sel && (
            <div className={`lg-theme__stage lg-theme__stage--${sel.stage}`}>
              <b>{STAGE_LABEL[sel.stage]}.</b>{' '}
              {sel.stage === 'draft' && 'Only you see these changes, and only on this screen when "Preview on this screen" is ticked.'}
              {sel.stage === 'in_test' && 'Live in the Test environment. Open the resident app preview, run the regression suite, then a second person approves it.'}
              {sel.stage === 'approved' && `Approved by ${sel.approverName} ${fmtDateTime(sel.approvedAt)}. Publishing makes it live for everybody.`}
              {sel.stage === 'published' && `Live for everybody since ${fmtDateTime(sel.publishedAt)}.`}
              {sel.stage === 'superseded' && 'An earlier published version. It can be restored in one step.'}
              {sel.stage === 'withdrawn' && 'Withdrawn. It was never published.'}
              {sel.authorName && <> Made by {sel.authorName}.</>}
            </div>
          )}

          <label className="lg-flex lg-items-center lg-gap-2 lg-mb-3 lg-fs-md">
            <input type="checkbox" checked={previewOn} onChange={(e) => { setPreviewOn(e.target.checked); if (!e.target.checked) previewStaffTheme(null); }} />
            Preview on this screen (staff app only, only for you, until you leave this page)
          </label>

          {/* Build 61 (design brief 6.7): what a theme can and cannot change, said once. */}
          <p className="lg-theme__fixed-note lg-fs-md">Status colours (errors, warnings, success and information) are fixed to protect their meaning and their contrast, so they look the same in every council and cannot be changed here. Text, muted text and borders can be changed, but only to values that still pass WCAG 2.1 AA on every surface they sit on; the check below says which pair fails. The council colour itself is set on the Brand tab.</p>
          {groups.map((g) => (
            <fieldset key={g} className="lg-theme__group" disabled={!editable || schema.concepts.filter((c) => c.group === g).every((c) => c.fixed)}>
              <legend className="lg-group-head">{g}{schema.concepts.filter((c) => c.group === g).every((c) => c.fixed) && <span className="lg-theme__fixed-tag">Fixed</span>}</legend>
              <table className="lg-table lg-theme__table">
                <colgroup><col className="lg-theme__col-setting" /><col className="lg-theme__col-app" /><col className="lg-theme__col-app" /><col className="lg-theme__col-same" /></colgroup>
                <thead><tr><th className="lg-th--last">Setting</th><th className="lg-th--last">Staff app</th><th className="lg-th--last">Resident app</th><th className="lg-th--last"><span className="lg-visually-hidden">Same in both</span></th></tr></thead>
                <tbody>
                  {schema.concepts.filter((c) => c.group === g).map((c) => {
                    const colourRow = isColour(c.staff[0] ? kindStaff[c.staff[0]] : kindRes[c.resident[0]]);
                    const both = c.staff.length > 0 && c.resident.length > 0;
                    const differs = split[c.key] ?? (both && colourRow && String(valS(c.staff[0])).toLowerCase() !== String(valR(c.resident[0])).toLowerCase());
                    return (
                      <tr key={c.key}>
                        <td className="lg-td"><b>{c.label}</b>{c.help && <div className="lg-hint">{c.help}</div>}</td>
                        {colourRow ? (<>
                          <td className="lg-td">{c.staff.length ? <ColourInput label={`${c.label}, staff app`} value={valS(c.staff[0])} onChange={(v) => setConceptColour(c, v, differs ? 'staff' : 'both')} /> : <span className="lg-text-muted">Not used</span>}</td>
                          <td className="lg-td">{c.resident.length ? <ColourInput label={`${c.label}, resident app`} value={valR(c.resident[0])} onChange={(v) => setConceptColour(c, v, differs ? 'resident' : 'both')} /> : <span className="lg-text-muted">Not used</span>}</td>
                        </>) : (
                          <td className="lg-td" colSpan={2}>
                            <label className="lg-flex lg-items-center lg-gap-2">
                              <input type="range" min={85} max={140} step={5} aria-label={`${c.label} size`} value={conceptScale(c)} onChange={(e) => setConceptScale(c, Number(e.target.value))} />
                              <span className="lg-tabular">{conceptScale(c)}%</span>
                            </label>
                            <div className="lg-hint">Of the shipped size, in both apps. Residents' own text size setting still applies on top.</div>
                          </td>
                        )}
                        <td className="lg-td">{both && colourRow && (
                          <label className="lg-flex lg-items-center lg-gap-1 lg-fs-sm lg-nowrap">
                            <input type="checkbox" checked={!differs} onChange={(e) => { setSplit((s) => ({ ...s, [c.key]: !e.target.checked })); if (e.target.checked) setConceptColour(c, String(valS(c.staff[0]))); }} /> Same in both
                          </label>)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </fieldset>
          ))}

          <button type="button" className="lg-btn lg-btn--ghost lg-mb-3" aria-expanded={advanced} onClick={() => setAdvanced((a) => !a)}>{advanced ? 'Hide' : 'Show'} every setting (Advanced)</button>
          {advanced && (
            <fieldset className="lg-theme__group" disabled={!editable}>
              <legend className="lg-group-head">Every setting</legend>
              <input className="lg-input lg-mb-2" placeholder="Filter, for example danger or fs" aria-label="Filter settings" value={filter} onChange={(e) => setFilter(e.target.value)} />
              <div className="lg-theme__advanced">
                {[...schema.staff.map((t) => ({ app: 'staff' as const, ...t })), ...schema.resident.map((t) => ({ app: 'resident' as const, ...t }))]
                  .filter((t) => !FIXED_NAMES.has(t.name))
                  .filter((t) => !filter || t.name.toLowerCase().includes(filter.toLowerCase()))
                  .slice(0, 400).map((t) => {
                    const v = t.app === 'staff' ? valS(t.name) : valR(t.name);
                    const changed = t.app === 'staff' ? t.name in draft.staff : t.name in draft.resident;
                    const set = (x: any) => (t.app === 'staff' ? setStaff(t.name, x) : setRes(t.name, x));
                    return (
                      <div key={t.app + t.name} className="lg-theme__adv-row">
                        <span className="lg-fs-sm"><span className="lg-text-muted">{t.app === 'staff' ? 'Staff' : 'Resident'}</span> {t.name}{changed && <b> (changed)</b>}</span>
                        {isColour(t.kind) ? <ColourInput label={`${t.app} ${t.name}`} value={String(v)} onChange={set} />
                          : <input className="lg-input lg-theme__num" aria-label={`${t.app} ${t.name}`} value={String(v)} onChange={(e) => set(e.target.value)} />}
                      </div>
                    );
                  })}
              </div>
            </fieldset>
          )}

          <div className="lg-field">
            <label className="lg-label" htmlFor="theme-reason">Why this change</label>
            <textarea id="theme-reason" className="lg-input" disabled={!editable} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example, larger body text after feedback from the customer service team" />
          </div>

          {sel && canEdit && (
            <div className="lg-flex lg-wrap lg-gap-2 lg-mb-4">
              {sel.stage === 'draft' && <>
                <button type="button" className="lg-btn" disabled={busy} onClick={() => run(() => api.update(sel.id, { tokens: draft, reason }), 'Draft saved.')}>Save draft</button>
                <button type="button" className="lg-btn" disabled={busy || failing.length > 0} title={failing.length ? 'Fix the readability problems first' : undefined}
                  onClick={() => run(async () => { await api.update(sel.id, { tokens: draft, reason }); return api.act(sel.id, 'submit'); }, 'Sent to test. Run the regression suite and ask a second person to approve it.')}>Send to test</button>
                <button type="button" className="lg-btn lg-btn--ghost" disabled={busy} onClick={() => setDraft({ staff: {}, resident: {} })}>Reset every value to the shipped default</button>
              </>}
              {sel.stage === 'in_test' && <>
                <button type="button" className="lg-btn lg-btn--ghost" disabled={busy} onClick={() => run(async () => {
                  const r = await api.act(sel.id, 'preview');
                  const base = String(((window as any).__LGERP__ || {}).residentAppUrl || `${location.protocol}//${location.hostname}:8081`).replace(/\/+$/, '');
                  window.open(`${base}/?themePreview=${encodeURIComponent(r.ticket)}`, '_blank', 'noopener');
                  return { id: sel.id };
                }, 'The resident app has opened in a new tab wearing this theme. The link works for an hour.')}>Preview in the resident app</button>
                <button type="button" className="lg-btn lg-btn--ghost" disabled={busy} onClick={() => run(() => api.act(sel.id, 'reopen'), 'Returned to draft.')}>Return to draft</button>
              </>}
              {sel.stage === 'approved' && <button type="button" className="lg-btn" disabled={busy} onClick={() => run(() => api.act(sel.id, 'publish'), 'Published. Both apps change at the next screen each person opens.')}>Publish</button>}
              {['draft', 'in_test', 'approved'].includes(sel.stage) && <button type="button" className="lg-btn lg-btn--danger" disabled={busy} onClick={() => run(() => api.act(sel.id, 'withdraw'), 'Withdrawn.', null)}>Withdraw</button>}
            </div>
          )}

          {sel?.stage === 'in_test' && canEdit && (
            <div className="lg-theme__approve">
              <h3 className="lg-group-head">Approval</h3>
              {!regScreens.length ? (
                <p className="lg-fs-md">The visual regression suite has not been run on this version yet. From the test environment, run <code>node db/theme-regression.mjs --version {sel.id}</code>. It renders the reference screens of both apps with this theme, compares them with the live version, and attaches the result here.</p>
              ) : (<>
                <p className="lg-fs-md">The suite ran {fmtDateTime(sel.regression.ranAt)}. {changedScreens.length} of {regScreens.length} reference screens changed. Look at each one and accept it if the change is what was intended.</p>
                <ul className="lg-theme__screens">
                  {regScreens.map((s) => (
                    <li key={s.app + s.name}>
                      <label className="lg-flex lg-items-center lg-gap-2">
                        {s.changedPixels > 0 ? <input type="checkbox" checked={!!accepted[`${s.app}:${s.name}`]} onChange={(e) => setAccepted((a) => ({ ...a, [`${s.app}:${s.name}`]: e.target.checked }))} /> : <span aria-hidden="true">✓</span>}
                        <span>{s.app === 'staff' ? 'Staff app' : 'Resident app'}, {s.name}: {s.changedPixels > 0 ? `${s.changedPercent}% of the screen changed` : 'no change'}</span>
                      </label>
                      {s.image && s.changedPixels > 0 && <img className="lg-theme__diff" src={s.image} alt={`Differences on ${s.name}, changed areas marked`} />}
                    </li>
                  ))}
                </ul>
              </>)}
              {isAuthor ? <p className="lg-hint">You made this change, so somebody else has to approve it.</p> : (
                <button type="button" className="lg-btn" disabled={busy} onClick={() => run(() => api.act(sel.id, 'approve', { acceptedScreens: Object.keys(accepted).filter((k) => accepted[k]) }), 'Approved. It can now be published.')}>Approve</button>
              )}
            </div>
          )}

          {sel?.stage === 'superseded' && canEdit && (
            <div className="lg-theme__approve">
              <h3 className="lg-group-head">Restore this version</h3>
              <input className="lg-input lg-mb-2" aria-label="Why it is being restored" placeholder="Why it is being restored" value={restoreReason} onChange={(e) => setRestoreReason(e.target.value)} />
              <button type="button" className="lg-btn" disabled={busy} onClick={() => run(() => api.act(sel.id, 'restore', { reason: restoreReason }), 'Restored. Both apps go back to it at the next screen each person opens.')}>Restore it now</button>
            </div>
          )}
        </section>

        <aside className="lg-theme__side" aria-label="Checks and history">
          <h3 className="lg-group-head">Readability (WCAG 2.1 AA)</h3>
          {!check ? <div className="lg-text-muted lg-fs-md">Checking…</div> : failing.length === 0
            ? <div className="lg-text-success lg-fs-md" role="status">Every text and border colour passes.</div>
            : <ul className="lg-theme__fails" role="alert">{failing.map((f: any, i: number) => <li key={i}>{f.app === 'staff' ? 'Staff' : 'Resident'}: {f.what}, {f.ratio}:1 (needs {f.min}:1)</li>)}</ul>}
          <div aria-live="polite">
            {(check?.errors || []).filter((e: string) => !/measures/.test(e)).map((e: string, i: number) => <div key={i} className="lg-err lg-mt-2">{e}</div>)}
          </div>

          <h3 className="lg-group-head">History</h3>
          <ol className="lg-theme__history">
            {events.filter((e) => !sel || e.versionId === sel.id).slice(0, 30).map((e, i) => (
              <li key={i}><b>{e.action}</b> by {e.userName} {fmtDateTime(e.at)}{e.note ? `: ${e.note}` : ''}</li>
            ))}
          </ol>
        </aside>
      </div>
    </div>
  );
}

function ColourInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const ok = /^#[0-9a-f]{6}$/i.test(text);
  return (
    <span className="lg-flex lg-items-center lg-gap-2">
      <input type="color" aria-label={`${label}, colour picker`} value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} onChange={(e) => onChange(e.target.value)} className="lg-theme__swatch" />
      <input className="lg-input lg-theme__hex" aria-label={label} value={text} aria-invalid={!ok || undefined}
        onChange={(e) => { setText(e.target.value); if (/^#[0-9a-f]{6}$/i.test(e.target.value)) onChange(e.target.value.toLowerCase()); }} />
    </span>
  );
}
