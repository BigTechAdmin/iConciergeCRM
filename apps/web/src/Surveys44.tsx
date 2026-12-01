import { useEffect, useState } from 'react';
import { svy44Api, api } from './api';
import { fmtDate, fmtDateTime, useFlash, StatusChip, cssVars, brandHex, tokenHex } from './ui';
import { DataGrid, GridCol, GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { DateInput } from './DateInput';
import { ScreenTabs } from './ScreenTabs';
import { KpiTiles, TrendChart, SERIES } from './DashKit';
import './styles/screens/surveys44.css';

/* =============================================================================
 * CUSTOMER EXPERIENCE SURVEYS AND SUB-BRANDS (build 44: SRV-01, SRV-02,
 * SRV-04, SRV-06 and MKT-06), under Community Engagement.
 *
 * Surveys: the list, a builder with pages, sections, logic, piping and
 * translations, a preview on a phone and a desktop, distribution (link, QR
 * code, invitations, triggers), results with sentiment, and the responses.
 * Sub-brands: each brand's livery and who manages it.
 *
 * This is NOT the five question survey after a request (Service Requests,
 * Customer Survey), and not a consultation's survey (Consultations).
 * ===========================================================================*/

const err = (e: any) => String(e?.message || e);
const QTYPE_LABEL: Record<string, string> = {
  rating: 'Rating scale', nps: 'Net Promoter Score (0 to 10)', single: 'Single choice', multi: 'Multiple choice', matrix: 'Matrix (grid)',
  ranking: 'Ranking', text: 'Free text', date: 'Date', file: 'File upload', location: 'Location pin',
};
const QTYPES = Object.keys(QTYPE_LABEL);
const OPS: Array<[string, string]> = [['eq', 'is'], ['ne', 'is not'], ['gte', 'is at least'], ['lte', 'is at most'], ['gt', 'is more than'], ['lt', 'is less than'], ['includes', 'includes'], ['answered', 'is answered'], ['not_answered', 'is not answered']];
const LANG_NAME: Record<string, string> = { en: 'English', zh: 'Chinese', ar: 'Arabic', vi: 'Vietnamese', el: 'Greek', it: 'Italian', ko: 'Korean', hi: 'Hindi', es: 'Spanish', fil: 'Filipino', ne: 'Nepali', pa: 'Punjabi' };
const lines = (v: any) => (Array.isArray(v) ? v.join('\n') : String(v || ''));
const unlines = (s: string) => String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
function download(name: string, base64: string, type: string) {
  const bin = atob(base64); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  const u = URL.createObjectURL(new Blob([b], { type })); const a = document.createElement('a'); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 30000);
}
let keySeq = 0;
const newKey = () => `new-${Date.now()}-${++keySeq}`;

// ---- The rules, as the public page applies them (the server checks again) ----
type Cond = { q: string; op: string; value?: any };
type Group = { all?: Cond[]; any?: Cond[] } | null | undefined;
const blank = (v: any) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
function holds(c: Cond, a: Record<string, any>) {
  const v = a[c.q];
  if (c.op === 'answered') return !blank(v); if (c.op === 'not_answered') return blank(v);
  if (c.op === 'eq' || c.op === 'includes') return Array.isArray(v) ? v.map(String).includes(String(c.value)) : String(v ?? '') === String(c.value ?? '');
  if (c.op === 'ne') return Array.isArray(v) ? !v.map(String).includes(String(c.value)) : String(v ?? '') !== String(c.value ?? '');
  if (blank(v)) return false; const x = Number(v); const y = Number(c.value); if (Number.isNaN(x) || Number.isNaN(y)) return false;
  return c.op === 'lt' ? x < y : c.op === 'gt' ? x > y : c.op === 'lte' ? x <= y : x >= y;
}
function groupHolds(g: Group, a: Record<string, any>) { if (!g) return true; const all = g.all || []; const any = g.any || []; if (!all.length && !any.length) return true; return all.every((c) => holds(c, a)) && (!any.length || any.some((c) => holds(c, a))); }

/* ============================================================================
 *  SURVEYS SCREEN
 * ==========================================================================*/
export function SurveysScreen({ can }: { can: (p: string) => boolean }) {
  return <ScreenTabs remember="surveys44" tabs={[
    { key: 'surveys', label: 'Surveys', render: () => <SurveyList can={can} /> },
    { key: 'library', label: 'Question Library', render: () => <QuestionLibrary canDesign={can('community.surveys')} /> },
    { key: 'across', label: 'Survey Reporting', render: () => <AcrossSurveys /> },
    { key: 'settings', label: 'Survey Settings', render: () => <SurveySettings canDesign={can('community.surveys')} canSend={can('community.send')} /> },
  ]} />;
}

function SurveyList({ can }: { can: (p: string) => boolean }) {
  const canDesign = can('community.surveys');
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null); const [creating, setCreating] = useState<any | null>(null);
  const [brands, setBrands] = useState<{ scoped: boolean; brands: any[] }>({ scoped: false, brands: [] });
  const form = useDialogForm(); const { setFlash, flashRegion } = useFlash();
  const load = () => svy44Api.list().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); svy44Api.brandOptions().then(setBrands).catch(() => {}); }, []);
  const create = () => svy44Api.save(creating).then((r) => { setCreating(null); setFlash(`${r.reference} created. Add its questions on the Questions tab.`); load(); setOpen(r.id); }).catch((e) => form.fail(err(e)));
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' }, { key: 'title', label: 'Survey' }, { key: 'brand', label: 'Brand', render: (r: any) => r.brand || 'Council' },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.status} tone={r.status === 'open' ? 'good' : r.status === 'draft' ? 'progress' : 'neutral'} />, value: (r: any) => r.status },
    { key: 'questions', label: 'Questions', align: 'right' }, { key: 'responses', label: 'Responses', align: 'right' }, { key: 'invited', label: 'Invited', align: 'right' },
    { key: 'responseMode', label: 'Responses are', render: (r: any) => (r.responseMode === 'authenticated' ? 'Signed in' : 'Anonymous') },
    { key: 'closesOn', label: 'Closes', render: (r: any) => (r.closesOn ? fmtDate(r.closesOn) : '') },
  ];
  const actions: GridAction[] = [
    { label: 'Copy', hide: () => !canDesign, onClick: (r: any) => svy44Api.copy(r.id).then((x) => { setFlash(`Copied as ${x.reference}.`); load(); }).catch((e) => setProblem(err(e))) },
  ];
  return (
    <div>{flashRegion}
      <p className="lg-fs-md lg-text-muted">A survey of any length, sent by link, QR code, email, SMS or after a service. The short survey after a request is finalised is set up under Service Requests; a consultation's survey belongs to its consultation.</p>
      <DataGrid gridId="surveys44:list" columns={cols} rows={rows} error={problem} onRowClick={(r) => setOpen(r.id)} actions={actions}
        createLabel={canDesign ? 'New survey' : undefined} onCreate={canDesign ? () => setCreating({ layout: 'paged', showProgress: true, responseMode: 'anonymous', subBrandId: brands.scoped ? brands.brands[0]?.id : null }) : undefined}
        empty="No survey yet. A new survey starts as a draft with one empty page." />
      {creating && <Drawer title="New survey" onClose={() => setCreating(null)} width={560} footer={<><button type="button" className="lg-btn--ghost" onClick={() => setCreating(null)}>Cancel</button><button {...form.saveButton(create)} className="lg-btn">Create</button></>}>
        {form.banner}
        <label className="lg-label" htmlFor={form.id('t')}>Title<RequiredMark /></label>
        <input {...form.require('t', 'A title', creating.title)} className="lg-input" value={creating.title || ''} onChange={(e) => setCreating({ ...creating, title: e.target.value })} />
        <BrandPicker brands={brands} value={creating.subBrandId} onChange={(v) => setCreating({ ...creating, subBrandId: v })} />
      </Drawer>}
      {open && <SurveyEditor id={open} can={can} brands={brands} onClose={() => { setOpen(null); load(); }} />}
    </div>
  );
}

function BrandPicker({ brands, value, onChange, disabled }: { brands: { scoped: boolean; brands: any[] }; value: any; onChange: (v: string | null) => void; disabled?: boolean }) {
  if (!brands.brands.length && !value) return null;
  return <div className="lg-mt-2">
    <label className="lg-label" htmlFor="svy-brand">Brand</label>
    <select id="svy-brand" className="lg-input" disabled={disabled} value={value || ''} onChange={(e) => onChange(e.target.value || null)}>
      {!brands.scoped && <option value="">The council</option>}
      {brands.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  </div>;
}

/* ============================================================================
 *  ONE SURVEY
 * ==========================================================================*/
function SurveyEditor({ id, can, brands, onClose }: { id: string; can: (p: string) => boolean; brands: { scoped: boolean; brands: any[] }; onClose: () => void }) {
  const [s, setS] = useState<any | null>(null); const [problem, setProblem] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash(); const confirm = useConfirm();
  const canDesign = can('community.surveys');
  const load = () => svy44Api.get(id).then((r) => { setS(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, [id]);
  const status = (action: string) => {
    const go = () => svy44Api.setStatus(id, action).then(() => { setFlash(action === 'close' ? 'Closed. No more answers are taken; everything given stays.' : 'Open. The link, QR code and invitations now work.'); load(); }).catch((e) => setProblem(err(e)));
    if (action !== 'close') return go();
    confirm.ask({ title: `Close ${s.reference}?`, consequence: 'Nobody can answer from now on, including people part way through. The answers already given stay in the results. You can reopen it.', confirmLabel: 'Close the survey' }).then((ok) => { if (ok !== null) go(); });
  };
  const header = s && canDesign ? <>
    {s.status === 'draft' && <button type="button" className="lg-btn" onClick={() => status('open')}>Open the survey</button>}
    {s.status === 'open' && <button type="button" className="lg-btn--ghost" onClick={() => status('close')}>Close the survey</button>}
    {s.status === 'closed' && <button type="button" className="lg-btn--ghost" onClick={() => status('reopen')}>Reopen</button>}
  </> : null;
  return (
    <Drawer title={s ? `${s.reference} ${s.title}` : 'Survey'} subtitle={s ? `Status: ${s.status}` : undefined} onClose={onClose} width={1180} guided={false} headerActions={header}>
      {confirm.node}{flashRegion}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {s && <ScreenTabs remember="survey44-editor" tabs={[
        { key: 'details', label: 'Details', render: () => <SurveyDetails s={s} brands={brands} canDesign={canDesign} onSaved={(m) => { setFlash(m); load(); }} /> },
        { key: 'questions', label: 'Questions', render: () => <Builder s={s} canDesign={canDesign} onSaved={(m) => { setFlash(m); load(); }} /> },
        { key: 'preview', label: 'Preview', render: () => <Preview s={s} /> },
        { key: 'distribute', label: 'Distribute', render: () => <Distribute s={s} can={can} /> },
        { key: 'results', label: 'Results', render: () => <Results s={s} canDesign={canDesign} /> },
        { key: 'responses', label: 'Responses', render: () => <Responses s={s} /> },
      ]} />}
    </Drawer>
  );
}

function SurveyDetails({ s, brands, canDesign, onSaved }: { s: any; brands: { scoped: boolean; brands: any[] }; canDesign: boolean; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ ...s, languagesText: (s.languages || ['en']).filter((l: string) => l !== 'en').join(', ') });
  const form = useDialogForm();
  const langs: string[] = ['en', ...unlines(String(f.languagesText || '').replace(/,/g, '\n')).map((l) => l.toLowerCase())];
  const setTr = (lang: string, field: string, v: string) => setF({ ...f, translations: { ...(f.translations || {}), [lang]: { ...((f.translations || {})[lang] || {}), [field]: v } } });
  const save = () => svy44Api.save({ ...f, languages: langs }).then(() => onSaved('Saved.')).catch((e) => form.fail(err(e)));
  const ro = !canDesign;
  return (
    <div className="lg-svy44__form">
      {form.banner}
      <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('t')}>Title<RequiredMark /></label><input {...form.require('t', 'A title', f.title)} disabled={ro} className="lg-input" value={f.title || ''} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
      <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('i')}>Introduction, shown before the first question</label><textarea id={form.id('i')} disabled={ro} className="lg-input lg-svy44__ta" value={f.intro || ''} onChange={(e) => setF({ ...f, intro: e.target.value })} /></div>
      <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('th')}>Thank you message</label><textarea id={form.id('th')} disabled={ro} className="lg-input lg-svy44__ta" value={f.thanks || ''} onChange={(e) => setF({ ...f, thanks: e.target.value })} /></div>
      <div><label className="lg-label" htmlFor={form.id('l')}>Layout</label>
        <select id={form.id('l')} disabled={ro} className="lg-input" value={f.layout} onChange={(e) => setF({ ...f, layout: e.target.value })}><option value="paged">One page at a time</option><option value="single">Every question on one page</option></select></div>
      <div><label className="lg-label" htmlFor={form.id('m')}>Responses</label>
        <select id={form.id('m')} disabled={ro} className="lg-input" value={f.responseMode} onChange={(e) => setF({ ...f, responseMode: e.target.value })}><option value="anonymous">Anonymous: nobody's name is kept with their answers</option><option value="authenticated">Signed in: answers are kept with the person and the service they were about</option></select></div>
      <label className="lg-fs-md"><input type="checkbox" disabled={ro} checked={f.showProgress !== false} onChange={(e) => setF({ ...f, showProgress: e.target.checked })} /> Show a progress bar</label>
      <div><label className="lg-label" htmlFor={form.id('c')}>Button colour, if not the brand's</label><input id={form.id('c')} type="color" disabled={ro} className="lg-svy44__colour" value={f.brandColour || brandHex()} onChange={(e) => setF({ ...f, brandColour: e.target.value })} /></div>
      <BrandPicker brands={brands} value={f.subBrandId} onChange={(v) => setF({ ...f, subBrandId: v })} disabled={ro} />
      <div><label className="lg-label" htmlFor={form.id('o')}>Opens</label><DateInput id={form.id('o')} value={f.opensOn ? String(f.opensOn).slice(0, 10) : ''} onChange={(e) => { const v = e.target.value; setF({ ...f, opensOn: v || null }); }} disabled={ro} /></div>
      <div><label className="lg-label" htmlFor={form.id('cl')}>Closes</label><DateInput id={form.id('cl')} value={f.closesOn ? String(f.closesOn).slice(0, 10) : ''} onChange={(e) => { const v = e.target.value; setF({ ...f, closesOn: v || null }); }} disabled={ro} /></div>
      <label className="lg-fs-md"><input type="checkbox" disabled={ro} checked={!!f.inPortal} onChange={(e) => setF({ ...f, inPortal: e.target.checked })} /> Offer it in the resident portal</label>
      <label className="lg-fs-md"><input type="checkbox" disabled={ro} checked={!!f.inApp} onChange={(e) => setF({ ...f, inApp: e.target.checked })} /> Offer it in the resident app</label>
      <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('lg')}>Other languages, by code, separated by commas</label><input id={form.id('lg')} disabled={ro} className="lg-input" value={f.languagesText} onChange={(e) => setF({ ...f, languagesText: e.target.value })} placeholder="zh, ar, vi" />
        <div className="lg-fs-sm lg-text-muted">The respondent chooses the language. Anything not translated is shown in English.</div></div>
      {langs.filter((l) => l !== 'en').map((l) => (
        <fieldset key={l} className="lg-svy44__wide lg-svy44__tr"><legend>{LANG_NAME[l] || l}</legend>
          {(['title', 'intro', 'thanks'] as const).map((fld) => <div key={fld}><label className="lg-label" htmlFor={`tr-${l}-${fld}`}>{fld === 'title' ? 'Title' : fld === 'intro' ? 'Introduction' : 'Thank you message'}</label>
            <input id={`tr-${l}-${fld}`} disabled={ro} className="lg-input" value={((f.translations || {})[l] || {})[fld] || ''} onChange={(e) => setTr(l, fld, e.target.value)} /></div>)}
        </fieldset>
      ))}
      {canDesign && <div className="lg-svy44__wide"><button {...form.saveButton(save)} className="lg-btn">Save the details</button></div>}
    </div>
  );
}

/* ---- The builder ---------------------------------------------------------- */
function Builder({ s, canDesign, onSaved }: { s: any; canDesign: boolean; onSaved: (m: string) => void }) {
  const build = () => s.pages.filter((p: any) => s.questions.some((q: any) => q.pageId === p.id && q.isActive) || s.pages.length === 1 || !s.questions.some((q: any) => q.pageId === p.id))
    .map((p: any) => ({ ...p, key: p.id, questions: s.questions.filter((q: any) => q.pageId === p.id && q.isActive).map((q: any) => ({ ...q })) }));
  const [pages, setPages] = useState<any[]>(build);
  const [editing, setEditing] = useState<{ pi: number; qi: number | null; q: any } | null>(null);
  const [library, setLibrary] = useState<any[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null); const [dirty, setDirty] = useState(false);
  const confirm = useConfirm();
  useEffect(() => { setPages(build()); setDirty(false); }, [s]);
  const change = (p: any[]) => { setPages(p); setDirty(true); };
  const allCodes = pages.flatMap((p) => p.questions.map((q: any) => q.code)).filter(Boolean);
  const langs: string[] = (s.languages || ['en']).filter((l: string) => l !== 'en');
  const save = () => svy44Api.saveStructure(s.id, { pages: pages.map((p) => ({ id: p.id, key: p.key, title: p.title, description: p.description, translations: p.translations, skipRules: p.skipRules || [], questions: p.questions })) })
    .then((r) => { setDirty(false); onSaved(`Questions saved: ${r.questions}.${r.retired ? ` ${r.retired} answered question(s) retired and kept in the results.` : ''}`); }).catch((e) => setProblem(err(e)));
  const move = (pi: number, qi: number, d: number) => { const p = pages.map((x) => ({ ...x, questions: [...x.questions] })); const arr = p[pi].questions; const [q] = arr.splice(qi, 1); arr.splice(qi + d, 0, q); change(p); };
  const remove = (pi: number, qi: number) => {
    const q = pages[pi].questions[qi];
    confirm.ask({ title: `Take "${q.prompt}" out of the survey?`, consequence: q.answers ? `${q.answers} answer(s) have been given. The question is retired, not deleted: its answers stay in the results.` : 'Nobody has answered it, so it is removed when you save.', confirmLabel: 'Take it out' })
      .then((ok) => { if (ok === null) return; const p = pages.map((x) => ({ ...x, questions: [...x.questions] })); p[pi].questions.splice(qi, 1); change(p); });
  };
  const addPage = () => change([...pages, { key: newKey(), title: '', description: '', skipRules: [], questions: [] }]);
  const putQuestion = (q: any) => {
    if (!editing) return;
    const p = pages.map((x) => ({ ...x, questions: [...x.questions] }));
    if (editing.qi === null) p[editing.pi].questions.push(q); else p[editing.pi].questions[editing.qi] = q;
    change(p); setEditing(null);
  };
  const fromLibrary = (pi: number) => svy44Api.library().then((l) => { setLibrary(l.filter((x: any) => x.isActive)); setEditing({ pi, qi: null, q: null }); }).catch((e) => setProblem(err(e)));
  const codesBefore = (pi: number, qi: number | null) => pages.flatMap((p, i) => (i < pi ? p.questions : i === pi ? p.questions.slice(0, qi === null ? p.questions.length : qi) : [])).filter((q: any) => q.code);
  return (
    <div>{confirm.node}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <p className="lg-fs-md lg-text-muted">Write a later question's wording with an earlier answer in it by putting the earlier question's code in double braces, for example "Why did you give a score of {'{{'}Q1{'}}'}?".</p>
      {pages.map((p, pi) => (
        <section key={p.key} className="lg-svy44__page" aria-label={`Page ${pi + 1}`}>
          <div className="lg-svy44__page-head">
            <h3>Page {pi + 1}</h3>
            {canDesign && pages.length > 1 && !p.questions.length && <button type="button" className="lg-btn--ghost" onClick={() => change(pages.filter((_, i) => i !== pi))}>Remove this empty page</button>}
          </div>
          <div className="lg-svy44__form">
            <div><label className="lg-label" htmlFor={`pt-${p.key}`}>Page heading</label><input id={`pt-${p.key}`} disabled={!canDesign} className="lg-input" value={p.title || ''} onChange={(e) => change(pages.map((x, i) => (i === pi ? { ...x, title: e.target.value } : x)))} /></div>
            <div><label className="lg-label" htmlFor={`pd-${p.key}`}>Words under the heading</label><input id={`pd-${p.key}`} disabled={!canDesign} className="lg-input" value={p.description || ''} onChange={(e) => change(pages.map((x, i) => (i === pi ? { ...x, description: e.target.value } : x)))} /></div>
            {langs.map((l) => <div key={l} className="lg-svy44__wide lg-svy44__inline-tr"><span className="lg-fs-sm lg-text-muted">{LANG_NAME[l] || l}</span>
              <input aria-label={`Page ${pi + 1} heading in ${LANG_NAME[l] || l}`} disabled={!canDesign} className="lg-input" value={((p.translations || {})[l] || {}).title || ''} onChange={(e) => change(pages.map((x, i) => (i === pi ? { ...x, translations: { ...(x.translations || {}), [l]: { ...((x.translations || {})[l] || {}), title: e.target.value } } } : x)))} /></div>)}
          </div>
          <ol className="lg-svy44__qlist">
            {p.questions.map((q: any, qi: number) => (
              <li key={q.id || q.key || qi} className="lg-svy44__q">
                <div className="lg-svy44__q-main">
                  {q.section && <div className="lg-fs-sm lg-text-muted">Section: {q.section}</div>}
                  <div><b>{q.code || 'New'}</b> {q.prompt} {q.required && <span className="lg-fs-sm lg-text-muted">(required)</span>}</div>
                  <div className="lg-fs-sm lg-text-muted">{QTYPE_LABEL[q.qtype]}{q.showIf ? ', shown only when earlier answers say so' : ''}{q.answers ? `, ${q.answers} answer(s)` : ''}</div>
                </div>
                {canDesign && <div className="lg-svy44__q-actions">
                  <button type="button" className="lg-btn--ghost" onClick={() => setEditing({ pi, qi, q: { ...q } })} aria-label={`Edit ${q.prompt}`}>Edit</button>
                  <button type="button" className="lg-btn--ghost" title="It is already first on the page" disabled={qi === 0} onClick={() => move(pi, qi, -1)} aria-label={`Move ${q.prompt} up`}>Up</button>
                  <button type="button" className="lg-btn--ghost" title="It is already last on the page" disabled={qi === p.questions.length - 1} onClick={() => move(pi, qi, 1)} aria-label={`Move ${q.prompt} down`}>Down</button>
                  <button type="button" className="lg-btn--ghost" onClick={() => remove(pi, qi)} aria-label={`Take ${q.prompt} out`}>Take out</button>
                </div>}
              </li>
            ))}
            {!p.questions.length && <li className="lg-text-muted lg-fs-md">No question on this page yet.</li>}
          </ol>
          {canDesign && <div className="lg-flex lg-gap-2">
            <button type="button" className="lg-btn--ghost" onClick={() => setEditing({ pi, qi: null, q: { qtype: 'rating', scaleMax: 5, required: false, options: [], matrixRows: [] } })}>Add a question</button>
            <button type="button" className="lg-btn--ghost" onClick={() => fromLibrary(pi)}>Add from the library</button>
          </div>}
          <SkipRules page={p} pi={pi} pages={pages} codes={codesBefore(pi, null)} disabled={!canDesign} onChange={(rules) => change(pages.map((x, i) => (i === pi ? { ...x, skipRules: rules } : x)))} />
        </section>
      ))}
      {canDesign && <div className="lg-flex lg-gap-2 lg-mt-3">
        <button type="button" className="lg-btn--ghost" onClick={addPage}>Add a page</button>
        <button type="button" className="lg-btn" onClick={save}>Save the questions</button>
        {dirty && <span className="lg-fs-md lg-text-muted" role="status">Changes not saved yet.</span>}
      </div>}
      {editing && editing.q && <QuestionDrawer q={editing.q} langs={langs} earlier={codesBefore(editing.pi, editing.qi)} taken={allCodes.filter((c) => c !== editing.q.code)} onClose={() => setEditing(null)} onDone={putQuestion} />}
      {editing && !editing.q && library && <Drawer title="Add from the question library" onClose={() => setEditing(null)} width={720} guided={false}>
        <DataGrid gridId="surveys44:pick-library" error={null} rows={library} columns={[{ key: 'category', label: 'Category' }, { key: 'prompt', label: 'Question' }, { key: 'qtype', label: 'Type', render: (r: any) => QTYPE_LABEL[r.qtype] }]}
          onRowClick={(r: any) => setEditing({ ...editing, q: { qtype: r.qtype, prompt: r.prompt, help: r.help, options: r.options, matrixRows: r.matrixRows, scaleMax: r.scaleMax, lowLabel: r.lowLabel, highLabel: r.highLabel, translations: r.translations, libraryId: r.id, required: false } })}
          empty="The library is empty. Add questions to it on the Question Library tab." />
      </Drawer>}
    </div>
  );
}

function CondRows({ group, codes, onChange, disabled, label }: { group: Group; codes: any[]; onChange: (g: Group) => void; disabled?: boolean; label: string }) {
  const mode: 'all' | 'any' = group?.any?.length ? 'any' : 'all';
  const conds: Cond[] = (group?.[mode] || []) as Cond[];
  const set = (c: Cond[], m = mode) => onChange(c.length ? { [m]: c } as any : null);
  return (
    <fieldset className="lg-svy44__conds"><legend>{label}</legend>
      {conds.length > 1 && <label className="lg-fs-md">Match <select className="lg-input lg-svy44__inline" disabled={disabled} value={mode} onChange={(e) => set(conds, e.target.value as any)}><option value="all">every condition</option><option value="any">any condition</option></select></label>}
      {conds.map((c, i) => (
        <div key={i} className="lg-svy44__cond">
          <select aria-label={`Condition ${i + 1} question`} className="lg-input" disabled={disabled} value={c.q} onChange={(e) => set(conds.map((x, k) => (k === i ? { ...x, q: e.target.value } : x)))}>
            {codes.map((q: any) => <option key={q.code} value={q.code}>{q.code}: {String(q.prompt).slice(0, 50)}</option>)}
          </select>
          <select aria-label={`Condition ${i + 1} test`} className="lg-input" disabled={disabled} value={c.op} onChange={(e) => set(conds.map((x, k) => (k === i ? { ...x, op: e.target.value } : x)))}>
            {OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          {!['answered', 'not_answered'].includes(c.op) && <input aria-label={`Condition ${i + 1} value`} className="lg-input" disabled={disabled} value={c.value ?? ''} onChange={(e) => set(conds.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))} />}
          {!disabled && <button type="button" className="lg-btn--ghost" onClick={() => set(conds.filter((_, k) => k !== i))} aria-label={`Remove condition ${i + 1}`}>Remove</button>}
        </div>
      ))}
      {!disabled && (codes.length
        ? <button type="button" className="lg-btn--ghost" onClick={() => set([...conds, { q: codes[codes.length - 1].code, op: 'eq', value: '' }])}>Add a condition</button>
        : <p className="lg-fs-sm lg-text-muted">There is no earlier question to depend on. A condition can only look at questions asked before this point.</p>)}
    </fieldset>
  );
}

function SkipRules({ page, pi, pages, codes, onChange, disabled }: { page: any; pi: number; pages: any[]; codes: any[]; onChange: (r: any[]) => void; disabled?: boolean }) {
  const rules: any[] = page.skipRules || [];
  if (!rules.length && disabled) return null;
  const later = pages.slice(pi + 1);
  return (
    <div className="lg-svy44__skip">
      <div className="lg-fs-md lg-fw-600">After this page</div>
      {rules.map((r, i) => (
        <div key={i} className="lg-svy44__rule">
          <CondRows group={r.when} codes={codes} disabled={disabled} label={`Rule ${i + 1}: when`} onChange={(g) => onChange(rules.map((x, k) => (k === i ? { ...x, when: g } : x)))} />
          <label className="lg-fs-md">go to <select className="lg-input lg-svy44__inline" disabled={disabled} value={r.goto} onChange={(e) => onChange(rules.map((x, k) => (k === i ? { ...x, goto: e.target.value } : x)))}>
            {later.map((p, k) => <option key={p.key} value={p.key}>Page {pi + k + 2}{p.title ? `: ${p.title}` : ''}</option>)}
            <option value="end">the end of the survey</option>
          </select></label>
          {!disabled && <button type="button" className="lg-btn--ghost" onClick={() => onChange(rules.filter((_, k) => k !== i))}>Remove rule</button>}
        </div>
      ))}
      {!disabled && codes.length > 0 && <button type="button" className="lg-btn--ghost" onClick={() => onChange([...rules, { when: { all: [{ q: codes[codes.length - 1].code, op: 'eq', value: '' }] }, goto: later[0]?.key || 'end' }])}>Skip ahead when an answer says so</button>}
      {!rules.length && <span className="lg-fs-sm lg-text-muted"> Otherwise the next page follows.</span>}
    </div>
  );
}

function QuestionDrawer({ q: start, langs, earlier, taken, onClose, onDone }: { q: any; langs: string[]; earlier: any[]; taken: string[]; onClose: () => void; onDone: (q: any) => void }) {
  const [q, setQ] = useState<any>({ ...start, optionsText: lines(start.options), rowsText: lines(start.matrixRows) });
  const form = useDialogForm();
  const choice = ['single', 'multi', 'ranking', 'matrix'].includes(q.qtype);
  const setTr = (l: string, fld: string, v: any) => setQ({ ...q, translations: { ...(q.translations || {}), [l]: { ...((q.translations || {})[l] || {}), [fld]: v } } });
  const done = () => {
    if (!String(q.prompt || '').trim()) return form.fail('The question needs wording.');
    if (q.code && taken.includes(q.code)) return form.fail(`Another question already has the code ${q.code}.`);
    const options = unlines(q.optionsText); const matrixRows = unlines(q.rowsText);
    if (choice && options.length < 2) return form.fail(q.qtype === 'matrix' ? 'Give at least two columns.' : 'Give at least two answers to choose from.');
    if (q.qtype === 'matrix' && !matrixRows.length) return form.fail('Give at least one row.');
    const { optionsText, rowsText, ...rest } = q;
    onDone({ ...rest, options, matrixRows, key: q.key || q.id || newKey() });
  };
  return (
    <Drawer title={start.prompt ? 'Edit the question' : 'Add a question'} onClose={onClose} width={760} guided={false}
      footer={<><button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(done)} className="lg-btn">Done</button></>}>
      {form.banner}
      <div className="lg-svy44__form">
        <div><label className="lg-label" htmlFor={form.id('ty')}>Type</label>
          <select id={form.id('ty')} className="lg-input" value={q.qtype} title={start.answers ? 'It has answers, so its type cannot change' : undefined} disabled={!!start.answers} onChange={(e) => setQ({ ...q, qtype: e.target.value })}>
            {QTYPES.map((t) => <option key={t} value={t}>{QTYPE_LABEL[t]}</option>)}
          </select></div>
        <div><label className="lg-label" htmlFor={form.id('cd')}>Code (for logic, piping and the report)</label><input id={form.id('cd')} className="lg-input" value={q.code || ''} onChange={(e) => setQ({ ...q, code: e.target.value.replace(/[^A-Za-z0-9_]/g, '') })} placeholder="Given when saved" /></div>
        <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('p')}>Question<RequiredMark /></label><textarea {...form.require('p', 'The question', q.prompt)} className="lg-input lg-svy44__ta" value={q.prompt || ''} onChange={(e) => setQ({ ...q, prompt: e.target.value })} /></div>
        <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('h')}>Help text</label><input id={form.id('h')} className="lg-input" value={q.help || ''} onChange={(e) => setQ({ ...q, help: e.target.value })} /></div>
        <div><label className="lg-label" htmlFor={form.id('s')}>Section heading (starts a section here)</label><input id={form.id('s')} className="lg-input" value={q.section || ''} onChange={(e) => setQ({ ...q, section: e.target.value })} /></div>
        <label className="lg-fs-md"><input type="checkbox" checked={!!q.required} onChange={(e) => setQ({ ...q, required: e.target.checked })} /> An answer is required</label>
        {q.qtype === 'rating' && <div><label className="lg-label" htmlFor={form.id('mx')}>Points on the scale</label><input id={form.id('mx')} type="number" min={3} max={10} className="lg-input" value={q.scaleMax || 5} onChange={(e) => setQ({ ...q, scaleMax: Number(e.target.value) })} /></div>}
        {(q.qtype === 'rating' || q.qtype === 'nps') && <>
          <div><label className="lg-label" htmlFor={form.id('lo')}>Words at the low end</label><input id={form.id('lo')} className="lg-input" value={q.lowLabel || ''} onChange={(e) => setQ({ ...q, lowLabel: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('hi')}>Words at the high end</label><input id={form.id('hi')} className="lg-input" value={q.highLabel || ''} onChange={(e) => setQ({ ...q, highLabel: e.target.value })} /></div>
        </>}
        {choice && <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('op')}>{q.qtype === 'matrix' ? 'Columns, one per line' : q.qtype === 'ranking' ? 'Items to put in order, one per line' : 'Answers to choose from, one per line'}</label><textarea id={form.id('op')} className="lg-input lg-svy44__ta" value={q.optionsText} onChange={(e) => setQ({ ...q, optionsText: e.target.value })} /></div>}
        {q.qtype === 'matrix' && <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('rw')}>Rows, one per line</label><textarea id={form.id('rw')} className="lg-input lg-svy44__ta" value={q.rowsText} onChange={(e) => setQ({ ...q, rowsText: e.target.value })} /></div>}
        <div className="lg-svy44__wide"><CondRows group={q.showIf} codes={earlier} label="Show this question only when" onChange={(g) => setQ({ ...q, showIf: g })} /></div>
        {langs.map((l) => (
          <fieldset key={l} className="lg-svy44__wide lg-svy44__tr"><legend>{LANG_NAME[l] || l}</legend>
            <div><label className="lg-label" htmlFor={`qt-${l}-p`}>Question</label><input id={`qt-${l}-p`} className="lg-input" value={((q.translations || {})[l] || {}).prompt || ''} onChange={(e) => setTr(l, 'prompt', e.target.value)} /></div>
            <div><label className="lg-label" htmlFor={`qt-${l}-h`}>Help text</label><input id={`qt-${l}-h`} className="lg-input" value={((q.translations || {})[l] || {}).help || ''} onChange={(e) => setTr(l, 'help', e.target.value)} /></div>
            {choice && <div><label className="lg-label" htmlFor={`qt-${l}-o`}>{q.qtype === 'matrix' ? 'Columns' : 'Answers'}, one per line, in the same order</label><textarea id={`qt-${l}-o`} className="lg-input lg-svy44__ta" value={lines(((q.translations || {})[l] || {}).options)} onChange={(e) => setTr(l, 'options', unlines(e.target.value))} /></div>}
            {q.qtype === 'matrix' && <div><label className="lg-label" htmlFor={`qt-${l}-r`}>Rows, one per line, in the same order</label><textarea id={`qt-${l}-r`} className="lg-input lg-svy44__ta" value={lines(((q.translations || {})[l] || {}).matrixRows)} onChange={(e) => setTr(l, 'matrixRows', unlines(e.target.value))} /></div>}
            {(q.qtype === 'rating' || q.qtype === 'nps') && <>
              <div><label className="lg-label" htmlFor={`qt-${l}-lo`}>Low end</label><input id={`qt-${l}-lo`} className="lg-input" value={((q.translations || {})[l] || {}).lowLabel || ''} onChange={(e) => setTr(l, 'lowLabel', e.target.value)} /></div>
              <div><label className="lg-label" htmlFor={`qt-${l}-hi`}>High end</label><input id={`qt-${l}-hi`} className="lg-input" value={((q.translations || {})[l] || {}).highLabel || ''} onChange={(e) => setTr(l, 'highLabel', e.target.value)} /></div>
            </>}
          </fieldset>
        ))}
      </div>
    </Drawer>
  );
}

/* ---- Preview on a phone and a desktop -------------------------------------- */
function Preview({ s }: { s: any }) {
  const [device, setDevice] = useState<'phone' | 'desktop'>('phone');
  const [lang, setLang] = useState('en');
  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [pageIdx, setPageIdx] = useState(0);
  const tr = (o: any, f: string, base: any) => (lang !== 'en' && o?.[lang]?.[f] != null && o[lang][f] !== '' ? o[lang][f] : base);
  const pages = s.pages.map((p: any) => ({ ...p, questions: s.questions.filter((q: any) => q.pageId === p.id && q.isActive) })).filter((p: any) => p.questions.length);
  const byCode: Record<string, any> = {}; pages.forEach((p: any) => p.questions.forEach((q: any) => { byCode[q.code] = q; }));
  const pipe = (t: string) => String(t || '').replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_m, c) => { const v = answers[c]; return v == null ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? (v.address || '') : String(v); });
  const nextOf = (i: number) => { for (const r of pages[i]?.skipRules || []) if (groupHolds(r.when, answers)) { if (r.goto === 'end') return -1; const k = pages.findIndex((p: any) => p.id === r.goto); if (k >= 0) return k; } return i + 1 < pages.length ? i + 1 : -1; };
  const path: number[] = []; for (let at = pages.length ? 0 : -1; at >= 0 && !path.includes(at); at = nextOf(at)) path.push(at);
  const shown = s.layout === 'single' ? path : [pageIdx];
  const set = (c: string, v: any) => setAnswers({ ...answers, [c]: v });
  const st = (s.translations || {})[lang] || {};
  if (!pages.length) return <p className="lg-text-muted">Add a question on the Questions tab to see the preview. Save the questions first: the preview shows what is saved.</p>;
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-2">
        <div role="group" aria-label="Device" className="lg-flex lg-gap-1">
          {(['phone', 'desktop'] as const).map((d) => <button key={d} type="button" aria-pressed={device === d} className={device === d ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => setDevice(d)}>{d === 'phone' ? 'Phone' : 'Desktop'}</button>)}
        </div>
        {(s.languages || []).length > 1 && <label className="lg-fs-md">Language <select className="lg-input lg-svy44__inline" value={lang} onChange={(e) => setLang(e.target.value)}>{s.languages.map((l: string) => <option key={l} value={l}>{LANG_NAME[l] || l}</option>)}</select></label>}
        <button type="button" className="lg-btn--ghost" onClick={() => { setAnswers({}); setPageIdx(0); }}>Start again</button>
        <span className="lg-fs-sm lg-text-muted">Answers here are not kept.</span>
      </div>
      <div className={`lg-svy44__device lg-svy44__device--${device}`} style={cssVars({ '--lg-svy44-c': s.brandColour || 'var(--lg-brand)' })}>
        <div className="lg-svy44__pv-head">{s.title && <b>{st.title || s.title}</b>}</div>
        {s.showProgress && s.layout !== 'single' && path.length > 1 && <div className="lg-svy44__pv-progress"><span>Page {path.indexOf(pageIdx) + 1} of {path.length}</span><progress max={path.length} value={path.indexOf(pageIdx) + 1} /></div>}
        {shown.map((i) => (
          <div key={pages[i].id}>
            {pages[i].title && <h4>{pipe(tr(pages[i].translations, 'title', pages[i].title))}</h4>}
            {pages[i].questions.filter((q: any) => groupHolds(q.showIf, answers)).map((q: any) => <PreviewQuestion key={q.id} q={q} tr={tr} pipe={pipe} value={answers[q.code]} onChange={(v) => set(q.code, v)} />)}
          </div>
        ))}
        {s.layout !== 'single' && <div className="lg-flex lg-justify-between lg-mt-2">
          <button type="button" className="lg-btn--ghost" title="This is the first page" disabled={path.indexOf(pageIdx) <= 0} onClick={() => setPageIdx(path[path.indexOf(pageIdx) - 1])}>Back</button>
          <button type="button" className="lg-btn" title="This is the last page on the way through" disabled={nextOf(pageIdx) < 0} onClick={() => setPageIdx(nextOf(pageIdx))}>Next</button>
        </div>}
      </div>
    </div>
  );
}

function PreviewQuestion({ q, tr, pipe, value, onChange }: { q: any; tr: (o: any, f: string, b: any) => any; pipe: (t: string) => string; value: any; onChange: (v: any) => void }) {
  const prompt = pipe(tr(q.translations, 'prompt', q.prompt)); const help = tr(q.translations, 'help', q.help);
  const labels: string[] = tr(q.translations, 'options', q.options || []); const rowLabels: string[] = tr(q.translations, 'matrixRows', q.matrixRows || []);
  const name = `pv-${q.id}`;
  const legend = <legend className="lg-fw-600">{prompt} <span className="lg-fs-sm lg-text-muted">{q.required ? '(required)' : '(optional)'}</span></legend>;
  if (q.qtype === 'rating' || q.qtype === 'nps') {
    const lo = q.qtype === 'nps' ? 0 : 1; const hi = q.qtype === 'nps' ? 10 : q.scaleMax || 5;
    return <fieldset className="lg-svy44__pvq">{legend}{help && <p className="lg-fs-sm lg-text-muted">{help}</p>}
      <div className="lg-svy44__scale">{Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((n) => <label key={n}><input type="radio" name={name} checked={value === n} onChange={() => onChange(n)} /><span>{n}</span></label>)}</div>
      <div className="lg-svy44__ends"><span>{tr(q.translations, 'lowLabel', q.lowLabel)}</span><span>{tr(q.translations, 'highLabel', q.highLabel)}</span></div></fieldset>;
  }
  if (q.qtype === 'single' || q.qtype === 'multi') {
    const arr: string[] = Array.isArray(value) ? value : value ? [value] : [];
    return <fieldset className="lg-svy44__pvq">{legend}{help && <p className="lg-fs-sm lg-text-muted">{help}</p>}
      {(q.options || []).map((o: string, i: number) => <label key={o} className="lg-svy44__choice"><input type={q.qtype === 'single' ? 'radio' : 'checkbox'} name={name} checked={arr.includes(o)} onChange={(e) => onChange(q.qtype === 'single' ? o : e.target.checked ? [...arr, o] : arr.filter((x) => x !== o))} /> {labels[i] || o}</label>)}</fieldset>;
  }
  if (q.qtype === 'matrix') {
    const v = value || {};
    return <fieldset className="lg-svy44__pvq">{legend}<table className="lg-svy44__matrix"><thead><tr><td />{(q.options || []).map((o: string, i: number) => <th key={o} scope="col">{labels[i] || o}</th>)}</tr></thead>
      <tbody>{(q.matrixRows || []).map((r: string, ri: number) => <tr key={r}><th scope="row">{rowLabels[ri] || r}</th>{(q.options || []).map((o: string, i: number) => <td key={o}><input type="radio" name={`${name}-${ri}`} aria-label={`${rowLabels[ri] || r}: ${labels[i] || o}`} checked={v[r] === o} onChange={() => onChange({ ...v, [r]: o })} /></td>)}</tr>)}</tbody></table></fieldset>;
  }
  if (q.qtype === 'ranking') {
    const order: string[] = Array.isArray(value) && value.length ? value : [...(q.options || [])];
    const mv = (i: number, d: number) => { const a = [...order]; [a[i], a[i + d]] = [a[i + d], a[i]]; onChange(a); };
    return <fieldset className="lg-svy44__pvq">{legend}<ol>{order.map((o, i) => <li key={o} className="lg-svy44__rank">{labels[(q.options || []).indexOf(o)] || o}
      <button type="button" className="lg-btn--ghost" title="Already first" disabled={i === 0} onClick={() => mv(i, -1)} aria-label={`Move ${o} up`}>Up</button>
      <button type="button" className="lg-btn--ghost" title="Already last" disabled={i === order.length - 1} onClick={() => mv(i, 1)} aria-label={`Move ${o} down`}>Down</button></li>)}</ol></fieldset>;
  }
  const id = `pvf-${q.id}`;
  return <div className="lg-svy44__pvq"><label className="lg-label" htmlFor={id}>{prompt} <span className="lg-fs-sm lg-text-muted">{q.required ? '(required)' : '(optional)'}</span></label>{help && <p className="lg-fs-sm lg-text-muted">{help}</p>}
    {q.qtype === 'text' && <textarea id={id} className="lg-input lg-svy44__ta" value={value || ''} onChange={(e) => onChange(e.target.value)} />}
    {q.qtype === 'date' && <DateInput id={id} type="date" className="lg-input" value={value || ''} onChange={(e: any) => onChange(e.target.value)} />}
    {q.qtype === 'file' && <input id={id} type="file" accept="image/png,image/jpeg,application/pdf" className="lg-input" onChange={(e) => onChange(e.target.files?.[0] ? { name: e.target.files[0].name } : null)} />}
    {q.qtype === 'location' && <><button type="button" className="lg-btn--ghost">Use my current location</button><input id={id} className="lg-input lg-mt-1" placeholder="Or type the address" value={value?.address || ''} onChange={(e) => onChange({ address: e.target.value })} /></>}
  </div>;
}

/* ---- Distribution ----------------------------------------------------------- */
function Distribute({ s, can }: { s: any; can: (p: string) => boolean }) {
  const [d, setD] = useState<any | null>(null); const [inv, setInv] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null);
  const [segments, setSegments] = useState<any[]>([]); const [sendForm, setSendForm] = useState<any>({ channel: 'email', segmentIds: [], addresses: '' });
  const [trig, setTrig] = useState<any | null>(null); const [choices, setChoices] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash(); const confirm = useConfirm();
  const canSend = can('community.send'); const canDesign = can('community.surveys');
  const load = () => Promise.all([svy44Api.distribution(s.id), svy44Api.invitations(s.id)]).then(([a, b]) => { setD(a); setInv(b); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); api.commSegments().then(setSegments).catch(() => {}); svy44Api.triggerChoices().then(setChoices).catch(() => {}); }, [s.id]);
  const qr = (f: 'png' | 'svg') => svy44Api.qr(s.id, f).then((r) => download(r.filename, r.contentBase64, r.contentType)).catch((e) => setProblem(err(e)));
  const invite = () => {
    const n = sendForm.segmentIds.length;
    confirm.ask({ title: `Send ${sendForm.channel === 'sms' ? 'SMS' : 'email'} invitations?`, consequence: `To everyone on ${n} list(s) who has agreed to hear from the council by ${sendForm.channel === 'sms' ? 'text' : 'email'}${sendForm.addresses.trim() ? ', and the addresses typed in' : ''}. Each person gets their own link, and nobody already invited is invited again. On a test system nothing leaves: each invitation is recorded as withheld.`, confirmLabel: 'Send the invitations' })
      .then((ok) => { if (ok === null) return; svy44Api.invite(s.id, { channel: sendForm.channel, segmentIds: sendForm.segmentIds, addresses: unlines(sendForm.addresses.replace(/,/g, '\n')) })
        .then((r) => { setFlash(`${r.sent} sent, ${r.withheld} withheld, ${r.failed} failed, ${r.skipped} skipped (already invited, or not a valid address).`); load(); }).catch((e) => setProblem(err(e))); });
  };
  const saveTrig = () => svy44Api.saveTrigger(s.id, trig).then(() => { setTrig(null); setFlash('Trigger saved. It looks at what happens from now on.'); load(); }).catch((e) => setProblem(err(e)));
  if (!d) return problem ? <div className="lg-err" role="alert">{problem}</div> : <p>Loading.</p>;
  return (
    <div>{flashRegion}{confirm.node}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {s.status !== 'open' && <div className="lg-banner" role="status">The survey is {s.status}. Links and invitations work once it is open.</div>}
      <div className="lg-svy44__cards">
        <section className="lg-svy44__card"><h3>Public link</h3>
          {d.responseMode === 'authenticated' ? <p className="lg-fs-md">This survey is answered signed in, so the public link explains how to answer rather than showing the questions. Use invitations, the portal or the app.</p>
            : <><p className="lg-svy44__link">{d.link}</p><p className="lg-fs-sm lg-text-muted">Put it on the website or in a newsletter. Embed it in a page with:</p><code className="lg-svy44__code">{d.embed}</code></>}
        </section>
        <section className="lg-svy44__card"><h3>QR code</h3><p className="lg-fs-md">For posters, counters and letters. Answers that come from it are counted as QR in the results.</p>
          <div className="lg-flex lg-gap-2"><button type="button" className="lg-btn--ghost" onClick={() => qr('png')}>Download PNG</button><button type="button" className="lg-btn--ghost" onClick={() => qr('svg')}>Download SVG (for print)</button></div></section>
        <section className="lg-svy44__card"><h3>Portal and app</h3><p className="lg-fs-md">{d.inPortal || d.inApp ? `Offered in the ${[d.inPortal && 'portal', d.inApp && 'app'].filter(Boolean).join(' and ')}.` : 'Not offered in the portal or the app. Tick them on the Details tab.'}</p></section>
      </div>
      {canSend && <section className="lg-svy44__card lg-mt-3"><h3>Invite people</h3>
        <div className="lg-svy44__form">
          <div><label className="lg-label" htmlFor="inv-ch">By</label><select id="inv-ch" className="lg-input" value={sendForm.channel} onChange={(e) => setSendForm({ ...sendForm, channel: e.target.value })}><option value="email">Email</option><option value="sms">SMS</option></select></div>
          <fieldset className="lg-svy44__wide"><legend className="lg-label">Lists</legend>
            <div className="lg-flex lg-wrap lg-gap-2">{segments.filter((g) => g.isActive !== false).map((g) => <label key={g.id} className="lg-fs-md"><input type="checkbox" checked={sendForm.segmentIds.includes(g.id)} onChange={(e) => setSendForm({ ...sendForm, segmentIds: e.target.checked ? [...sendForm.segmentIds, g.id] : sendForm.segmentIds.filter((x: string) => x !== g.id) })} /> {g.name}{g.brand ? ` (${g.brand})` : ''}</label>)}</div>
          </fieldset>
          <div className="lg-svy44__wide"><label className="lg-label" htmlFor="inv-ad">Or type addresses, one per line</label><textarea id="inv-ad" className="lg-input lg-svy44__ta" value={sendForm.addresses} onChange={(e) => setSendForm({ ...sendForm, addresses: e.target.value })} /></div>
        </div>
        <button type="button" className="lg-btn" title="Open the survey and choose a list or type an address first" disabled={s.status !== 'open' || (!sendForm.segmentIds.length && !sendForm.addresses.trim())} onClick={invite}>Send the invitations</button>
      </section>}
      <h3 className="lg-mt-3">After a service</h3>
      <p className="lg-fs-md lg-text-muted">Invite the person a request, booking, permit or form was for, when it happens. Sampling sends to a share of them; the cap means nobody is asked by any survey more than once in that many days. Triggers run only when switched on in Survey Settings.</p>
      <DataGrid gridId="surveys44:triggers" rows={d.triggers} error={null}
        columns={[{ key: 'eventLabel', label: 'When' }, { key: 'channel', label: 'By', render: (r: any) => (r.channel === 'app' ? 'The app' : r.channel === 'sms' ? 'SMS' : 'Email') }, { key: 'samplePercent', label: 'Sample', render: (r: any) => `${r.samplePercent}%` },
          { key: 'capDays', label: 'Not again for', render: (r: any) => (r.capDays ? `${r.capDays} days` : 'No cap') }, { key: 'invited', label: 'Invited', align: 'right' }, { key: 'isActive', label: 'On', render: (r: any) => (r.isActive ? 'Yes' : 'No') }, { key: 'lastRunAt', label: 'Last looked', render: (r: any) => (r.lastRunAt ? fmtDateTime(r.lastRunAt) : 'Not yet') }]}
        onRowClick={canDesign ? (r) => setTrig({ ...r }) : undefined} actions={[{ label: 'Edit', hide: () => !canDesign, onClick: (r: any) => setTrig({ ...r }) }]}
        createLabel={canDesign ? 'Add a trigger' : undefined} onCreate={canDesign ? () => setTrig({ event: 'request_finalised', channel: 'email', samplePercent: 100, capDays: 90, isActive: true, filterIds: [] }) : undefined}
        empty="No trigger. Invitations go only when sent from here." />
      {trig && <Drawer title={trig.id ? 'Edit the trigger' : 'Add a trigger'} onClose={() => setTrig(null)} width={620} guided={false} footer={<><button type="button" className="lg-btn--ghost" onClick={() => setTrig(null)}>Cancel</button><button type="button" className="lg-btn" onClick={saveTrig}>Save</button></>}>
        <div className="lg-svy44__form">
          <div className="lg-svy44__wide"><label className="lg-label" htmlFor="tg-e">When</label><select id="tg-e" className="lg-input" value={trig.event} onChange={(e) => setTrig({ ...trig, event: e.target.value, filterIds: [] })}>{Object.entries(choices?.events || {}).map(([k, l]) => <option key={k} value={k}>{String(l)}</option>)}</select></div>
          <fieldset className="lg-svy44__wide"><legend className="lg-label">Only for these (none ticked means all)</legend>
            <div className="lg-svy44__ticks">{(choices?.[trig.event] || []).map((c: any) => <label key={c.id} className="lg-fs-md"><input type="checkbox" checked={(trig.filterIds || []).includes(c.id)} onChange={(e) => setTrig({ ...trig, filterIds: e.target.checked ? [...(trig.filterIds || []), c.id] : (trig.filterIds || []).filter((x: string) => x !== c.id) })} /> {c.name}</label>)}</div></fieldset>
          <div><label className="lg-label" htmlFor="tg-c">By</label><select id="tg-c" className="lg-input" value={trig.channel} onChange={(e) => setTrig({ ...trig, channel: e.target.value })}><option value="email">Email</option><option value="sms">SMS</option><option value="app">A notice in the app</option></select></div>
          <div><label className="lg-label" htmlFor="tg-s">Sample (per cent)</label><input id="tg-s" type="number" min={1} max={100} className="lg-input" value={trig.samplePercent} onChange={(e) => setTrig({ ...trig, samplePercent: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor="tg-cap">Do not ask the same person again for (days)</label><input id="tg-cap" type="number" min={0} max={730} className="lg-input" value={trig.capDays} onChange={(e) => setTrig({ ...trig, capDays: e.target.value })} /></div>
          <label className="lg-fs-md"><input type="checkbox" checked={trig.isActive !== false} onChange={(e) => setTrig({ ...trig, isActive: e.target.checked })} /> On</label>
        </div>
      </Drawer>}
      <h3 className="lg-mt-3">Invitations</h3>
      <DataGrid gridId="surveys44:invitations" rows={inv} error={null}
        columns={[{ key: 'createdAt', label: 'Made', render: (r: any) => fmtDateTime(r.createdAt) }, { key: 'channel', label: 'By' }, { key: 'to', label: 'To' }, { key: 'trigger', label: 'Trigger' },
          { key: 'status', label: 'Status', render: (r: any) => <StatusChip label={r.status} tone={r.status === 'responded' ? 'good' : r.status === 'sent' ? 'progress' : r.status === 'withheld' ? 'warning' : r.status === 'failed' ? 'bad' : 'neutral'} />, value: (r: any) => r.status },
          { key: 'reminders', label: 'Reminders', align: 'right' }, { key: 'error', label: 'Why not sent' }]}
        actions={[{ label: 'Copy the reason', hide: (r: any) => !r.error, onClick: (r: any) => { void navigator.clipboard?.writeText(r.error); } }]}
        empty="Nobody has been invited yet." />
    </div>
  );
}

/* ---- Results ----------------------------------------------------------------- */
function Filters({ options, value, onChange }: { options: any; value: any; onChange: (v: any) => void }) {
  if (!options) return null;
  const sel = (k: string, label: string, list: string[]) => (list?.length ? <div><label className="lg-label" htmlFor={`f-${k}`}>{label}</label><select id={`f-${k}`} className="lg-input" value={value[k] || ''} onChange={(e) => onChange({ ...value, [k]: e.target.value || undefined })}><option value="">All</option>{list.map((x) => <option key={x} value={x}>{x}</option>)}</select></div> : null);
  const demo = (options.demographics || []).find((d: any) => d.code === value.demoCode);
  return (
    <div className="lg-svy44__filters">
      {sel('service', 'Service', options.service)}{sel('requestType', 'Request type', options.requestType)}{sel('team', 'Team', options.team)}
      {sel('suburb', 'Suburb', options.suburb)}{sel('ward', 'Ward', options.ward)}{sel('channel', 'Channel', options.channel)}
      <div><label className="lg-label" htmlFor="f-from">From</label><DateInput id="f-from" value={value.from || ''} onChange={(e) => { const v = e.target.value; onChange({ ...value, from: v || undefined }); }} /></div>
      <div><label className="lg-label" htmlFor="f-to">To</label><DateInput id="f-to" value={value.to || ''} onChange={(e) => { const v = e.target.value; onChange({ ...value, to: v || undefined }); }} /></div>
      {options.demographics?.length > 0 && <div><label className="lg-label" htmlFor="f-dq">Answered</label><select id="f-dq" className="lg-input" value={value.demoCode || ''} onChange={(e) => onChange({ ...value, demoCode: e.target.value || undefined, demoValue: undefined })}><option value="">Any question</option>{options.demographics.map((d: any) => <option key={d.code} value={d.code}>{d.code}: {String(d.prompt).slice(0, 40)}</option>)}</select></div>}
      {demo && <div><label className="lg-label" htmlFor="f-dv">With</label><select id="f-dv" className="lg-input" value={value.demoValue || ''} onChange={(e) => onChange({ ...value, demoValue: e.target.value || undefined })}><option value="">Any answer</option>{(demo.options || []).map((o: string) => <option key={o} value={o}>{o}</option>)}</select></div>}
    </div>
  );
}

function Bars({ rows }: { rows: Array<{ label: string; count: number }> }) {
  const max = Math.max(1, ...rows.map((r) => r.count)); const total = rows.reduce((a, r) => a + r.count, 0);
  return <ul className="lg-svy44__bars">{rows.map((r) => <li key={r.label}><span className="lg-svy44__bar-label">{r.label}</span>
    <span className="lg-svy44__bar-track"><span className="lg-svy44__bar" style={cssVars({ '--lg-svy44-w': `${Math.round((r.count / max) * 100)}%` })} /></span>
    <span className="lg-svy44__bar-n">{r.count}{total ? ` (${Math.round((r.count / total) * 100)}%)` : ''}</span></li>)}</ul>;
}

function Results({ s, canDesign }: { s: any; canDesign: boolean }) {
  const [f, setF] = useState<any>({}); const [d, setD] = useState<any | null>(null); const [problem, setProblem] = useState<string | null>(null);
  const [text, setText] = useState<{ q: any; data: any } | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => svy44Api.dashboard(s.id, f).then((r) => { setD(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, [s.id, JSON.stringify(f)]);
  const analyse = () => svy44Api.analyse(s.id).then((r) => { setFlash(`${r.analysed} comment(s) scored: ${r.ai} by the council's AI provider${r.model ? ` (${r.model})` : ''}, ${r.lexicon} by the on-platform lexicon.${r.note ? ` ${r.note}` : ''}`); load(); }).catch((e) => setProblem(err(e)));
  const exp = (format: string) => svy44Api.exportResponses(s.id, { ...f, format }).then((r) => download(r.filename, r.contentBase64, r.contentType)).catch((e) => setProblem(err(e)));
  const openText = (q: any) => svy44Api.textAnswers(s.id, q.id, f).then((data) => setText({ q, data })).catch((e) => setProblem(err(e)));
  if (!d) return problem ? <div className="lg-err" role="alert">{problem}</div> : <p>Loading.</p>;
  const c = d.counts;
  return (
    <div>{flashRegion}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <Filters options={d.filters} value={f} onChange={setF} />
      <KpiTiles items={[
        { label: 'Responses', value: c.complete, context: `${c.started} started` },
        { label: 'Response rate', value: c.responseRate == null ? 'No invitations' : `${c.responseRate}%`, context: `${c.responded} of ${c.invited} invited` },
        { label: 'Completion rate', value: c.completionRate == null ? 'None started' : `${c.completionRate}%`, context: `${c.abandoned} left part way` },
        { label: 'Net Promoter Score', value: d.nps == null ? 'No NPS question' : d.nps },
        { label: 'Average time', value: c.averageSeconds ? `${Math.max(1, Math.round(c.averageSeconds / 60))} min` : 'None yet' },
      ]} />
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap">
        <button type="button" className="lg-btn--ghost" onClick={() => exp('xlsx')}>Export to Excel</button>
        <button type="button" className="lg-btn--ghost" onClick={() => exp('csv')}>Export to CSV</button>
        {canDesign && <button type="button" className="lg-btn--ghost" onClick={analyse}>Score the comments</button>}
        <span className="lg-fs-sm lg-text-muted lg-svy44__engines">Comments scored by the AI provider: {d.sentimentEngines.ai}. By the on-platform lexicon: {d.sentimentEngines.lexicon}. Not yet scored: {d.sentimentEngines.pending}.</span>
      </div>
      {d.trend.length > 1 && <section className="lg-svy44__card"><h3>Over time</h3>
        <TrendChart series={d.trend} xKey="month" lines={[{ key: 'responses', color: SERIES.blue, label: 'Responses' }, ...(d.trend.some((t: any) => t.nps != null) ? [{ key: 'nps', color: SERIES.orange, label: 'NPS' }] : []), ...(d.trend.some((t: any) => t.averageRating != null) ? [{ key: 'averageRating', color: SERIES.aqua, label: 'Average rating' }] : [])]} /></section>}
      {d.byChannel.length > 0 && <section className="lg-svy44__card lg-mt-3"><h3>By channel</h3><Bars rows={d.byChannel} /></section>}
      {d.questions.map((q: any) => (
        <section key={q.id} className="lg-svy44__card lg-mt-3">
          <h3>{q.code}: {q.prompt}{q.retired ? ' (retired)' : ''}</h3>
          <p className="lg-fs-sm lg-text-muted">{QTYPE_LABEL[q.qtype]}, answered by {q.answered}.{q.average != null ? ` Average ${q.average}.` : ''}{q.nps != null ? ` NPS ${q.nps}: ${q.promoters} promoters, ${q.passives} passives, ${q.detractors} detractors.` : ''}</p>
          {q.distribution && q.qtype !== 'ranking' && <Bars rows={q.distribution} />}
          {q.qtype === 'ranking' && <ol>{q.distribution.map((r: any) => <li key={r.label}>{r.label}: average position {r.averagePosition ?? 'none'}</li>)}</ol>}
          {q.grid && <table className="lg-table"><thead><tr><th scope="col">Row</th>{q.grid[0]?.cells.map((x: any) => <th key={x.col} scope="col">{x.col}</th>)}</tr></thead><tbody>{q.grid.map((r: any) => <tr key={r.row}><th scope="row">{r.row}</th>{r.cells.map((x: any) => <td key={x.col} className="lg-td">{x.count}</td>)}</tr>)}</tbody></table>}
          {q.sentiment && <><p className="lg-fs-md">Positive {q.sentiment.positive}, neutral {q.sentiment.neutral}, negative {q.sentiment.negative}{q.sentiment.averageScore != null ? `, average score ${q.sentiment.averageScore}` : ''}. {q.sentiment.analysed < q.answered ? `${q.answered - q.sentiment.analysed} not scored yet.` : ''}</p>
            <button type="button" className="lg-btn--ghost" onClick={() => openText(q)}>Read the comments and themes</button></>}
          {q.earliest && <p className="lg-fs-md">From {fmtDate(q.earliest)} to {fmtDate(q.latest)}.</p>}
        </section>
      ))}
      {text && <Drawer title={`${text.q.code}: comments`} onClose={() => setText(null)} width={820} guided={false}>
        {text.data.themes.length > 0 && <><h3>Themes</h3><DataGrid gridId="surveys44:themes" error={null} rows={text.data.themes} columns={[{ key: 'theme', label: 'Theme' }, { key: 'count', label: 'Comments', align: 'right' }, { key: 'averageScore', label: 'Average sentiment', align: 'right' }]} actions={[{ label: 'Filler', hide: () => true, onClick: () => {} }]} /></>}
        <h3>Comments</h3>
        <DataGrid gridId="surveys44:comments" error={null} rows={text.data.rows} columns={[{ key: 'submittedAt', label: 'When', render: (r: any) => fmtDate(r.submittedAt) }, { key: 'text', label: 'Comment' },
          { key: 'sentiment', label: 'Sentiment', render: (r: any) => (r.sentiment ? `${r.sentiment} (${r.score})` : 'Not scored') }, { key: 'themes', label: 'Themes', render: (r: any) => (r.themes || []).join(', ') },
          { key: 'engine', label: 'Scored by', render: (r: any) => (r.engine === 'ai' ? `AI provider${r.model ? `, ${r.model}` : ''}` : r.engine === 'lexicon' ? 'On-platform lexicon' : '') }]}
          actions={[{ label: 'Filler', hide: () => true, onClick: () => {} }]} empty="No comments under these filters. They appear here as people answer this free-text question." />
      </Drawer>}
    </div>
  );
}

function Responses({ s }: { s: any }) {
  const [f, setF] = useState<any>({}); const [d, setD] = useState<any | null>(null); const [problem, setProblem] = useState<string | null>(null); const [open, setOpen] = useState<any | null>(null);
  const [opts, setOpts] = useState<any>(null);
  useEffect(() => { svy44Api.responses(s.id, f).then((r) => { setD(r); setProblem(null); }).catch((e) => setProblem(err(e))); }, [s.id, JSON.stringify(f)]);
  useEffect(() => { svy44Api.dashboard(s.id).then((r) => setOpts(r.filters)).catch(() => {}); }, [s.id]);
  const show = (r: any) => svy44Api.response(s.id, r.id).then(setOpen).catch((e) => setProblem(err(e)));
  const fileOf = (a: any) => svy44Api.file(s.id, a.id).then((x) => download(x.filename, x.contentBase64, x.contentType)).catch((e) => setProblem(err(e)));
  const cols: GridCol[] = [{ key: 'submittedAt', label: 'Sent', render: (r: any) => fmtDateTime(r.submittedAt) }, { key: 'channel', label: 'Channel' }, { key: 'language', label: 'Language' },
    { key: 'service', label: 'Service' }, { key: 'requestType', label: 'Request type' }, { key: 'team', label: 'Team' }, { key: 'suburb', label: 'Suburb' },
    { key: 'sourceRef', label: 'About', render: (r: any) => r.sourceRef || (r.sourceKind ? `A ${r.sourceKind} (not kept: anonymous)` : '') },
    ...(d?.responseMode === 'authenticated' ? [{ key: 'respondent', label: 'Respondent' }] : [])];
  return (
    <div>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {d?.responseMode !== 'authenticated' && <p className="lg-fs-md lg-text-muted">This survey is anonymous: no response is kept with a person, or with the record that led to the invitation.</p>}
      <Filters options={opts} value={f} onChange={setF} />
      <DataGrid gridId="surveys44:responses" rows={d?.rows || []} columns={cols} error={null} onRowClick={show} empty="No response under these filters. Each one appears here when somebody finishes the survey." />
      {open && <Drawer title={`Response of ${fmtDateTime(open.submittedAt)}`} onClose={() => setOpen(null)} width={760} guided={false}>
        <dl className="lg-svy44__answers">{open.answers.map((a: any) => <div key={a.id}><dt>{a.code}: {a.prompt}</dt><dd>
          {a.qtype === 'file' ? <button type="button" className="lg-btn--ghost" onClick={() => fileOf(a)}>Download {a.fileName}</button>
            : a.qtype === 'location' ? (a.json?.address || (a.json?.lat != null ? `${a.json.lat}, ${a.json.lng}` : ''))
            : a.qtype === 'matrix' ? Object.entries(a.json || {}).map(([k, v]) => `${k}: ${v}`).join('; ')
            : Array.isArray(a.json) ? a.json.join(', ') : (a.text ?? '')}
          {a.sentiment && <span className="lg-fs-sm lg-text-muted"> Sentiment {a.sentiment} ({a.score}), by {a.engine === 'ai' ? 'the AI provider' : 'the lexicon'}{a.themes?.length ? `; ${a.themes.join(', ')}` : ''}.</span>}
        </dd></div>)}</dl>
      </Drawer>}
    </div>
  );
}

/* ---- Every survey side by side -------------------------------------------------- */
function AcrossSurveys() {
  const [f, setF] = useState<any>({}); const [d, setD] = useState<any | null>(null); const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { svy44Api.across(f).then((r) => { setD(r); setProblem(null); }).catch((e) => setProblem(err(e))); }, [JSON.stringify(f)]);
  return (
    <div>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <Filters options={d?.filters} value={f} onChange={setF} />
      {d?.trend?.length > 1 && <section className="lg-svy44__card"><h3>Responses and NPS by month, every survey</h3><TrendChart series={d.trend} xKey="month" lines={[{ key: 'responses', color: SERIES.blue, label: 'Responses' }, { key: 'nps', color: SERIES.orange, label: 'NPS' }]} /></section>}
      <DataGrid gridId="surveys44:across" rows={d?.surveys || []} error={null}
        columns={[{ key: 'reference', label: 'Reference' }, { key: 'title', label: 'Survey' }, { key: 'brand', label: 'Brand', render: (r: any) => r.brand || 'Council' }, { key: 'status', label: 'Status' },
          { key: 'responses', label: 'Responses', align: 'right' }, { key: 'responseRate', label: 'Response rate', align: 'right', render: (r: any) => (r.responseRate == null ? '' : `${r.responseRate}%`) },
          { key: 'nps', label: 'NPS', align: 'right' }, { key: 'averageRating', label: 'Average rating', align: 'right' }, { key: 'lastResponse', label: 'Last response', render: (r: any) => (r.lastResponse ? fmtDate(r.lastResponse) : '') }]}
        actions={[{ label: 'Filler', hide: () => true, onClick: () => {} }]} empty="No survey has been opened yet. Open one on the Surveys tab and its results appear here." />
    </div>
  );
}

/* ---- The question library ---------------------------------------------------------- */
function QuestionLibrary({ canDesign }: { canDesign: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [problem, setProblem] = useState<string | null>(null); const [open, setOpen] = useState<any | null>(null);
  const form = useDialogForm(); const { setFlash, flashRegion } = useFlash();
  const load = () => svy44Api.library().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  const save = () => svy44Api.saveLibrary({ ...open, options: unlines(open.optionsText ?? lines(open.options)), matrixRows: unlines(open.rowsText ?? lines(open.matrixRows)) })
    .then(() => { setOpen(null); setFlash('Saved to the library.'); load(); }).catch((e) => form.fail(err(e)));
  return (
    <div>{flashRegion}
      <p className="lg-fs-md lg-text-muted">Questions asked in many surveys, written once. A survey takes a copy, so changing the library does not change a survey already built.</p>
      <DataGrid gridId="surveys44:library" rows={rows} error={problem} onRowClick={canDesign ? (r) => setOpen({ ...r }) : undefined}
        columns={[{ key: 'category', label: 'Category' }, { key: 'prompt', label: 'Question' }, { key: 'qtype', label: 'Type', render: (r: any) => QTYPE_LABEL[r.qtype] }, { key: 'usedIn', label: 'Used in', align: 'right' }, { key: 'isActive', label: 'Offered', render: (r: any) => (r.isActive ? 'Yes' : 'No') }]}
        actions={[{ label: 'Filler', hide: () => true, onClick: () => {} }]}
        createLabel={canDesign ? 'Add to the library' : undefined} onCreate={canDesign ? () => setOpen({ qtype: 'rating', scaleMax: 5, isActive: true }) : undefined} empty="The library is empty. Add a question with Add to the library, and it is offered when building any survey." />
      {open && <Drawer title={open.id ? 'Library question' : 'Add to the library'} onClose={() => setOpen(null)} width={640} footer={<><button type="button" className="lg-btn--ghost" onClick={() => setOpen(null)}>Cancel</button><button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
        {form.banner}
        <div className="lg-svy44__form">
          <div><label className="lg-label" htmlFor={form.id('c')}>Category</label><input id={form.id('c')} className="lg-input" value={open.category || ''} onChange={(e) => setOpen({ ...open, category: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('t')}>Type</label><select id={form.id('t')} className="lg-input" value={open.qtype} onChange={(e) => setOpen({ ...open, qtype: e.target.value })}>{QTYPES.map((t) => <option key={t} value={t}>{QTYPE_LABEL[t]}</option>)}</select></div>
          <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('p')}>Question<RequiredMark /></label><textarea {...form.require('p', 'The question', open.prompt)} className="lg-input lg-svy44__ta" value={open.prompt || ''} onChange={(e) => setOpen({ ...open, prompt: e.target.value })} /></div>
          <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('h')}>Help text</label><input id={form.id('h')} className="lg-input" value={open.help || ''} onChange={(e) => setOpen({ ...open, help: e.target.value })} /></div>
          {['single', 'multi', 'ranking', 'matrix'].includes(open.qtype) && <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('o')}>{open.qtype === 'matrix' ? 'Columns' : 'Answers'}, one per line</label><textarea id={form.id('o')} className="lg-input lg-svy44__ta" value={open.optionsText ?? lines(open.options)} onChange={(e) => setOpen({ ...open, optionsText: e.target.value })} /></div>}
          {open.qtype === 'matrix' && <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('r')}>Rows, one per line</label><textarea id={form.id('r')} className="lg-input lg-svy44__ta" value={open.rowsText ?? lines(open.matrixRows)} onChange={(e) => setOpen({ ...open, rowsText: e.target.value })} /></div>}
          {(open.qtype === 'rating' || open.qtype === 'nps') && <>
            <div><label className="lg-label" htmlFor={form.id('lo')}>Low end</label><input id={form.id('lo')} className="lg-input" value={open.lowLabel || ''} onChange={(e) => setOpen({ ...open, lowLabel: e.target.value })} /></div>
            <div><label className="lg-label" htmlFor={form.id('hi')}>High end</label><input id={form.id('hi')} className="lg-input" value={open.highLabel || ''} onChange={(e) => setOpen({ ...open, highLabel: e.target.value })} /></div></>}
          <label className="lg-fs-md"><input type="checkbox" checked={open.isActive !== false} onChange={(e) => setOpen({ ...open, isActive: e.target.checked })} /> Offered when building a survey</label>
        </div>
      </Drawer>}
    </div>
  );
}

/* ---- Settings ------------------------------------------------------------------------- */
function SurveySettings({ canDesign, canSend }: { canDesign: boolean; canSend: boolean }) {
  const [f, setF] = useState<any | null>(null); const [problem, setProblem] = useState<string | null>(null);
  const form = useDialogForm(); const { setFlash, flashRegion } = useFlash();
  useEffect(() => { svy44Api.settings().then((r) => setF({ ...r, wardsText: (r.wards || []).map((w: any) => `${w.suburb}, ${w.ward}`).join('\n'), languagesText: (r.languages || []).filter((l: string) => l !== 'en').join(', ') })).catch((e) => setProblem(err(e))); }, []);
  if (!f) return problem ? <div className="lg-err" role="alert">{problem}</div> : <p>Loading.</p>;
  const save = () => svy44Api.saveSettings({ ...f, languages: unlines(String(f.languagesText || '').replace(/,/g, '\n')), wards: unlines(f.wardsText).map((l) => { const [suburb, ...w] = l.split(','); return { suburb: suburb?.trim(), ward: w.join(',').trim() }; }) })
    .then((r) => { setFlash('Saved.'); setF({ ...f, ...r }); }).catch((e) => form.fail(err(e)));
  const run = (what: 'triggers' | 'reminders') => (what === 'triggers' ? svy44Api.runTriggers() : svy44Api.sendReminders())
    .then((r: any) => setFlash(what === 'triggers' ? (f.triggersEnabled ? `Looked: ${r.checked} found, ${r.invited} invited, ${r.sampledOut} not in the sample, ${r.capped} asked too recently, ${r.noAddress} with no address.` : 'Triggers are switched off, so nothing was looked at.') : `${r.reminded} reminder(s) sent.`)).catch((e) => setProblem(err(e)));
  return (
    <div className="lg-svy44__form">{flashRegion}{form.banner}
      {problem && <div className="lg-err lg-svy44__wide" role="alert">{problem}</div>}
      {f.postServiceSurveyOn && <div className="lg-banner lg-svy44__wide" role="status">The short survey after a request is finalised is switched on under Service Requests. A trigger here on "a service request is finalised" would ask the same people twice; the frequency cap stops a second invitation from here, but not from that survey.</div>}
      <label className="lg-fs-md lg-svy44__wide"><input type="checkbox" disabled={!canDesign} checked={!!f.triggersEnabled} onChange={(e) => setF({ ...f, triggersEnabled: e.target.checked })} /> Send invitations from triggers (after a request, booking, permit or form). Off until a council switches it on.</label>
      <div><label className="lg-label" htmlFor={form.id('rd')}>Remind people who have not answered after (days)</label><input id={form.id('rd')} type="number" min={1} max={60} disabled={!canDesign} className="lg-input" value={f.reminderDays} onChange={(e) => setF({ ...f, reminderDays: e.target.value })} /></div>
      <div><label className="lg-label" htmlFor={form.id('mr')}>Reminders at most</label><input id={form.id('mr')} type="number" min={0} max={3} disabled={!canDesign} className="lg-input" value={f.maxReminders} onChange={(e) => setF({ ...f, maxReminders: e.target.value })} /></div>
      <div><label className="lg-label" htmlFor={form.id('se')}>Scoring comments</label><select id={form.id('se')} disabled={!canDesign} className="lg-input" value={f.sentimentEngine} onChange={(e) => setF({ ...f, sentimentEngine: e.target.value })}>
        <option value="auto">The council's AI provider when it is switched on, otherwise the on-platform lexicon</option><option value="lexicon">Always the on-platform lexicon (nothing is sent anywhere)</option></select>
        <div className="lg-fs-sm lg-text-muted">The AI provider is used only as AI Intake Settings allow, including the rule that data stays in Australia, and every call is in the AI use register. Each score says which engine produced it.</div></div>
      <div><label className="lg-label" htmlFor={form.id('lg')}>Languages offered to translators, by code</label><input id={form.id('lg')} disabled={!canDesign} className="lg-input" value={f.languagesText} onChange={(e) => setF({ ...f, languagesText: e.target.value })} placeholder="zh, ar, vi" /></div>
      <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('w')}>Wards, for the ward filter: one suburb and its ward per line, separated by a comma</label><textarea id={form.id('w')} disabled={!canDesign} className="lg-input lg-svy44__ta" value={f.wardsText} onChange={(e) => setF({ ...f, wardsText: e.target.value })} placeholder="Lockhart, North Ward" />
        <div className="lg-fs-sm lg-text-muted">Nothing else in the product records wards against addresses, so the ward of a response is worked out from its suburb using this list.</div></div>
      <div className="lg-svy44__wide lg-flex lg-gap-2">
        {canDesign && <button {...form.saveButton(save)} className="lg-btn">Save the settings</button>}
        {canSend && <button type="button" className="lg-btn--ghost" onClick={() => run('triggers')}>Look for triggers now</button>}
        {canSend && <button type="button" className="lg-btn--ghost" onClick={() => run('reminders')}>Send reminders now</button>}
      </div>
    </div>
  );
}

/* ============================================================================
 *  SUB-BRANDS
 * ==========================================================================*/
export function SubBrandsScreen({ can }: { can: (p: string) => boolean }) {
  const canBrands = can('community.brands');
  const [d, setD] = useState<{ scoped: boolean; brands: any[] }>({ scoped: false, brands: [] }); const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null); const [staff, setStaff] = useState<any[]>([]); const [logo, setLogo] = useState<string | null>(null);
  const form = useDialogForm(); const { setFlash, flashRegion } = useFlash();
  const load = () => svy44Api.brands().then((r) => { setD(r); setProblem(null); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); if (canBrands) svy44Api.brandStaff().then(setStaff).catch(() => {}); }, []);
  useEffect(() => {
    setLogo(null); if (!open?.id || !open.hasLogo) return undefined;
    let url: string | null = null;
    svy44Api.brandLogo(open.id).then((b) => { url = URL.createObjectURL(b); setLogo(url); }).catch(() => {});
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [open?.id, open?.hasLogo]);
  const save = () => svy44Api.saveBrand(open).then(async (r) => {
    if (open.logoUpload) await svy44Api.saveBrandLogo(r.id, open.logoUpload);
    if (canBrands && !d.scoped && open.adminIds) await svy44Api.saveBrandAdmins(r.id, open.adminIds);
    setOpen(null); setFlash(`${r.name} saved.`); load();
  }).catch((e) => form.fail(err(e)));
  const pickLogo = (file?: File | null) => {
    if (!file) return;
    if (file.size > 512 * 1024) { form.fail('The logo must be a picture of up to 512 KB.'); return; }
    const rd = new FileReader(); rd.onload = () => { const dataBase64 = String(rd.result).split(',')[1]; setOpen((o: any) => ({ ...o, logoUpload: { contentType: file.type, dataBase64 } })); setLogo(String(rd.result)); }; rd.readAsDataURL(file);
  };
  const cols: GridCol[] = [{ key: 'name', label: 'Brand' }, { key: 'code', label: 'Code' }, { key: 'senderName', label: 'Sends as', render: (r: any) => [r.senderName, r.senderAddress].filter(Boolean).join(', ') || 'The council\'s email account' },
    { key: 'admins', label: 'Managed by', render: (r: any) => (r.admins || []).map((a: any) => a.name).join(', ') || 'Officers who manage every brand' },
    { key: 'segments', label: 'Lists', align: 'right' }, { key: 'campaigns', label: 'Mail-outs', align: 'right' }, { key: 'surveys', label: 'Surveys', align: 'right' }, { key: 'isActive', label: 'In use', render: (r: any) => (r.isActive ? 'Yes' : 'No') }];
  return (
    <div>{flashRegion}
      <p className="lg-fs-md lg-text-muted">The council's other brands, such as an aquatic centre or a gallery. Each has its own logo, colours, email header and footer, sender and templates. An officer named as a brand's manager sees only that brand's lists, mail-outs and surveys.</p>
      {d.scoped && <div className="lg-banner" role="status">You manage {d.brands.map((b) => b.name).join(' and ')}, so only {d.brands.length === 1 ? 'that brand is' : 'those brands are'} listed, and you see only {d.brands.length === 1 ? 'its' : 'their'} lists, mail-outs and surveys.</div>}
      <DataGrid gridId="subbrands44:list" rows={d.brands} columns={cols} error={problem} onRowClick={canBrands ? (r) => setOpen({ ...r, adminIds: (r.admins || []).map((a: any) => a.userId) }) : undefined}
        actions={[{ label: 'Filler', hide: () => true, onClick: () => {} }]}
        createLabel={canBrands && !d.scoped ? 'Add a brand' : undefined} onCreate={canBrands && !d.scoped ? () => setOpen({ isActive: true, templates: [], adminIds: [] }) : undefined}
        empty="No sub-brand. Everything goes out under the council's own letterhead." />
      {open && <Drawer title={open.id ? open.name : 'Add a brand'} onClose={() => setOpen(null)} width={820} footer={<><button type="button" className="lg-btn--ghost" onClick={() => setOpen(null)}>Cancel</button><button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
        {form.banner}
        <div className="lg-svy44__form">
          <div><label className="lg-label" htmlFor={form.id('n')}>Name<RequiredMark /></label><input {...form.require('n', 'A name', open.name)} className="lg-input" value={open.name || ''} onChange={(e) => setOpen({ ...open, name: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('cd')}>Short code</label><input id={form.id('cd')} className="lg-input" disabled={!!open.id} value={open.code || ''} onChange={(e) => setOpen({ ...open, code: e.target.value.toUpperCase() })} placeholder="GALLERY" /></div>
          <div><label className="lg-label" htmlFor={form.id('pc')}>Main colour</label><input id={form.id('pc')} type="color" className="lg-svy44__colour" value={open.primaryColour || brandHex()} onChange={(e) => setOpen({ ...open, primaryColour: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('ac')}>Accent colour</label><input id={form.id('ac')} type="color" className="lg-svy44__colour" value={open.accentColour || tokenHex('--lg-orange-550')} onChange={(e) => setOpen({ ...open, accentColour: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('sn')}>Sender name</label><input id={form.id('sn')} className="lg-input" value={open.senderName || ''} onChange={(e) => setOpen({ ...open, senderName: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('sa')}>Sender address</label><input id={form.id('sa')} type="email" className="lg-input" value={open.senderAddress || ''} onChange={(e) => setOpen({ ...open, senderAddress: e.target.value })} />
            <div className="lg-fs-sm lg-text-muted">With Microsoft 365, the council's app registration must be allowed to send as this mailbox.</div></div>
          <div><label className="lg-label" htmlFor={form.id('rt')}>Replies go to</label><input id={form.id('rt')} type="email" className="lg-input" value={open.replyTo || ''} onChange={(e) => setOpen({ ...open, replyTo: e.target.value })} /></div>
          <div><label className="lg-label" htmlFor={form.id('ws')}>Website</label><input id={form.id('ws')} className="lg-input" value={open.website || ''} onChange={(e) => setOpen({ ...open, website: e.target.value })} /></div>
          <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('lg')}>Logo (PNG, JPEG or SVG, up to 512 KB)</label><input id={form.id('lg')} type="file" accept="image/png,image/jpeg,image/svg+xml" className="lg-input" onChange={(e) => pickLogo(e.target.files?.[0])} /></div>
          <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('eh')}>Email header (simple formatting only; pictures and scripts are taken out)</label><textarea id={form.id('eh')} className="lg-input lg-svy44__ta" value={open.emailHeader || ''} onChange={(e) => setOpen({ ...open, emailHeader: e.target.value })} /></div>
          <div className="lg-svy44__wide"><label className="lg-label" htmlFor={form.id('ef')}>Email footer</label><textarea id={form.id('ef')} className="lg-input lg-svy44__ta" value={open.emailFooter || ''} onChange={(e) => setOpen({ ...open, emailFooter: e.target.value })} /></div>
          <fieldset className="lg-svy44__wide"><legend className="lg-label">Message templates</legend>
            {(open.templates || []).map((t: any, i: number) => <div key={i} className="lg-svy44__tpl">
              <input aria-label={`Template ${i + 1} name`} className="lg-input" placeholder="Name" value={t.name || ''} onChange={(e) => setOpen({ ...open, templates: open.templates.map((x: any, k: number) => (k === i ? { ...x, name: e.target.value } : x)) })} />
              <input aria-label={`Template ${i + 1} subject`} className="lg-input" placeholder="Subject" value={t.subject || ''} onChange={(e) => setOpen({ ...open, templates: open.templates.map((x: any, k: number) => (k === i ? { ...x, subject: e.target.value } : x)) })} />
              <textarea aria-label={`Template ${i + 1} body`} className="lg-input lg-svy44__ta" placeholder="Body" value={t.body || ''} onChange={(e) => setOpen({ ...open, templates: open.templates.map((x: any, k: number) => (k === i ? { ...x, body: e.target.value } : x)) })} />
              <button type="button" className="lg-btn--ghost" onClick={() => setOpen({ ...open, templates: open.templates.filter((_: any, k: number) => k !== i) })}>Remove template {i + 1}</button>
            </div>)}
            <button type="button" className="lg-btn--ghost" onClick={() => setOpen({ ...open, templates: [...(open.templates || []), { name: '', subject: '', body: '' }] })}>Add a template</button>
          </fieldset>
          {!d.scoped && <fieldset className="lg-svy44__wide"><legend className="lg-label">Managed only by (these officers then see this brand and nothing else)</legend>
            <div className="lg-svy44__ticks">{staff.map((u) => <label key={u.id} className="lg-fs-md"><input type="checkbox" checked={(open.adminIds || []).includes(u.id)} onChange={(e) => setOpen({ ...open, adminIds: e.target.checked ? [...(open.adminIds || []), u.id] : (open.adminIds || []).filter((x: string) => x !== u.id) })} /> {u.name}</label>)}</div>
          </fieldset>}
          <label className="lg-fs-md"><input type="checkbox" checked={open.isActive !== false} onChange={(e) => setOpen({ ...open, isActive: e.target.checked })} /> In use</label>
        </div>
        <h3>How an email looks</h3>
        <div className="lg-svy44__email" style={cssVars({ '--lg-svy44-p': open.primaryColour || 'var(--lg-brand)', '--lg-svy44-a': open.accentColour || 'var(--lg-orange-550)' })}>
          <div className="lg-svy44__email-head">{logo ? <img src={logo} alt={`${open.name || 'Brand'} logo`} /> : <b>{open.name || 'Brand name'}</b>}</div>
          <div className="lg-svy44__email-rule" />
          <div className="lg-svy44__email-body"><p>{open.emailHeader ? 'Your header appears here.' : ''}</p><p>The message goes here.</p></div>
          <div className="lg-svy44__email-foot">{open.emailFooter ? 'Your footer appears here.' : open.name || 'Brand name'}. From {open.senderName || open.name || 'the brand'}{open.senderAddress ? ` <${open.senderAddress}>` : ''}.</div>
        </div>
      </Drawer>}
    </div>
  );
}

