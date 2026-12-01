import { useEffect, useRef, useState } from 'react';
import { Flag, FLAG_CODES } from './Flag';
import { api } from './api';
import { readCsvFile } from './csv-encoding.mjs';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm } from './Dialog';
import { fmtDate, useFlash } from './ui';

/* =============================================================================
 * LANGUAGES (Administration, build 22).
 *
 * Which languages staff and residents can choose; translating everything now
 * rather than as screens are opened; correcting any translation (a correction
 * always wins over the AI); and recording that a speaker has reviewed a
 * language. Translations are made by the AI provider set up in AI Intake
 * Settings, and only the product's own wording is ever sent: never a name, an
 * address or anything a person typed.
 * ===========================================================================*/
export function LanguagesAdmin({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.i18nAdminLanguages().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!rows.some((r) => r.prefillStatus === 'running')) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [rows]);
  const act = async (fn: () => Promise<any>, msg: string) => { try { await fn(); setFlash(msg); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  /* Build 58: export a language's translations as a file, or import one. */
  const fileRef = useRef<HTMLInputElement>(null);
  const importFor = useRef<string | null>(null);
  const exportPack = async (r: any) => {
    try {
      const p = await api.i18nAdminExportPack(r.code);
      const blob = new Blob([JSON.stringify(p, null, 1)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${r.code}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      setFlash(`${p.count} ${r.name} translations exported to ${r.code}.json.`);
    } catch (e: any) { setErr(String(e?.message || e)); }
  };
  const importFile = async (f?: File) => {
    const code = importFor.current; importFor.current = null; if (fileRef.current) fileRef.current.value = '';
    if (!f || !code) return;
    /* readCsvFile decides the character set rather than assuming UTF-8 (see csv-encoding.mjs). */
    try { const pack = JSON.parse((await readCsvFile(f)).text); const r = await api.i18nAdminImportPack(code, pack); setFlash(`${r.imported} translations imported${r.skipped ? `, ${r.skipped} left as they were (corrected by a person)` : ''}.`); load(); }
    catch (e: any) { setErr(e instanceof SyntaxError ? 'That file is not a translations file.' : String(e?.message || e)); }
  };
  const pct = (r: any) => (r.catalogue ? Math.min(100, Math.round((r.translated / r.catalogue) * 100)) : 0);
  return (<div>
    <ScreenTitleBar {...moduleHeader('Administration', 'Languages')} />
    <div className="lg-certificates__body">
      <p className="lg-fs-md lg-mt-0">Staff and residents can choose any language switched on here, from the sign-in screen, the account menu or My Account. Screens are translated the first time somebody opens them in that language, by the AI provider set up in AI Intake Settings, and the translation is kept. Translate everything now to have a language complete before it is offered. Only the product's own wording is ever sent for translation: never a name, an address or anything a person typed. Arabic is shown right to left.</p>
      {/* Build 58 (Changes v18): translations travel with the build, so a server does not have to translate everything itself. */}
      <p className="lg-fs-md">Translations also come with each release of iConciergeCRM, so a newly deployed server starts with them and nobody has to press Translate everything now on every server. Translate once on one server, then use Export translations there and Import translations on the others (or send the file to be included in the next release). A correction typed by a person is never overwritten by an import.</p>
      {canEdit && <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center">
        <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.i18nAdminPrefillAll(), 'Translating every language that is offered, one after another. Progress shows in the Translated column, and you can leave this screen.')}>Translate every offered language now</button>
        <input ref={fileRef} type="file" accept=".json,application/json" className="lg-sr-only" tabIndex={-1} aria-label="Translation file to import" onChange={(e) => importFile(e.target.files?.[0])} />
      </div>}
      {flashRegion}{err && err !== rows.find((r) => r.catalogueProblem)?.catalogueProblem && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {rows.find((r) => r.catalogueProblem) && <div className="lg-err lg-mb-3" role="alert">{rows.find((r) => r.catalogueProblem).catalogueProblem}</div>}
      <table className="lg-table lg-table--plain"><thead><tr><th>Language</th><th>Offered</th><th>Translated</th><th>Corrected by a person</th><th>Reviewed by a speaker</th><th></th></tr></thead>
        <tbody>{rows.map((r) => (<tr key={r.code}>
          <td><span className="lg-flex lg-items-center lg-gap-2"><Flag code={r.flagCode} /><span>{r.name} <span translate="no">({r.nativeName})</span></span></span>{r.rtl ? <div className="lg-fs-xs lg-text-muted">Right to left</div> : null}
            {canEdit && <label className="lg-flex lg-items-center lg-gap-2 lg-fs-xs lg-text-muted lg-mt-1">Flag
              <select className="lg-input lg-m-0" aria-label={`Flag for ${r.name}`} value={r.flagCode || ''} onChange={(e) => act(() => api.i18nAdminSave(r.code, { flagCode: e.target.value }), `Flag for ${r.name} saved.`)}>
                <option value="" disabled>Choose a flag</option>{FLAG_CODES.map((f) => <option key={f.code} value={f.code}>{f.name}</option>)}
              </select></label>}</td>
          <td><input type="checkbox" aria-label={`Offer ${r.name}`} disabled={!canEdit || r.code === 'en'} checked={!!r.isEnabled} onChange={(e) => act(() => api.i18nAdminSave(r.code, { isEnabled: e.target.checked }), e.target.checked ? `${r.name} is now offered.` : `${r.name} is no longer offered.`)} /></td>
          <td>{r.code === 'en' ? 'Source language' : <>{r.translated} of {r.catalogue} ({pct(r)}%){r.fromPack ? <div className="lg-fs-xs lg-text-muted">{r.fromPack} came with this release</div> : null}{r.prefillStatus === 'running' && <div className="lg-fs-xs">Translating: {r.prefillDone} of {r.prefillTotal}</div>}{r.prefillStatus === 'failed' && <div className="lg-fs-xs lg-text-danger">{r.prefillError}</div>}{r.prefillStatus === 'stopped' && <div className="lg-fs-xs lg-text-muted">{r.prefillError || 'Stopped'}</div>}{r.prefillStatus === 'done' && r.prefillError && <div className="lg-fs-xs lg-text-muted">{r.prefillError}</div>}</>}</td>
          <td>{r.code === 'en' ? '' : r.corrected}</td>
          <td>{r.code === 'en' ? '' : <label className="lg-flex lg-gap-2 lg-items-center"><input type="checkbox" aria-label={`${r.name} reviewed`} disabled={!canEdit} checked={!!r.reviewed} onChange={(e) => act(() => api.i18nAdminSave(r.code, { reviewed: e.target.checked }), e.target.checked ? `${r.name} recorded as reviewed.` : `${r.name} marked as not reviewed.`)} />{r.reviewedAt ? fmtDate(r.reviewedAt) : ''}</label>}</td>
          <td>{r.code !== 'en' && <span className="lg-flex lg-gap-2">
            {canEdit && r.prefillStatus !== 'running' && pct(r) < 100 && <button className="lg-btn--ghost lg-btn--sm" title={!r.catalogue ? 'There is nothing to translate until the list of the product\'s wording is in place: see the message above.' : undefined} disabled={!r.catalogue} onClick={() => act(() => api.i18nAdminPrefill(r.code), `Translating ${r.name}. Progress shows in the Translated column, and you can leave this screen.`)}>Translate everything now</button>}
            {canEdit && r.prefillStatus === 'running' && <button className="lg-btn--ghost lg-btn--sm" onClick={() => act(() => api.i18nAdminStop(r.code), 'Stopped.')}>Stop</button>}
            <button className="lg-btn--ghost lg-btn--sm" onClick={() => setOpen(r)}>Corrections</button>
            {canEdit && r.translated > 0 && <button className="lg-btn--ghost lg-btn--sm" onClick={() => exportPack(r)}>Export translations</button>}
            {canEdit && <button className="lg-btn--ghost lg-btn--sm" onClick={() => { importFor.current = r.code; fileRef.current?.click(); }}>Import translations</button>}
          </span>}</td>
        </tr>))}</tbody></table>
      {open && <Corrections lang={open} canEdit={canEdit} onClose={() => { setOpen(null); load(); }} />}
    </div>
  </div>);
}

function Corrections({ lang, canEdit, onClose }: { lang: any; canEdit: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [q, setQ] = useState(''); const [rows, setRows] = useState<any[]>([]); const [edit, setEdit] = useState<any>(null); const [busy, setBusy] = useState(false);
  const find = () => api.i18nAdminList(lang.code, q).then(setRows).catch((e: any) => form.fail(String(e?.message || e)));
  useEffect(() => { find(); /* eslint-disable-next-line */ }, []);
  const save = async () => { setBusy(true); try { await api.i18nAdminCorrect(lang.code, { sourceText: edit.sourceText, translated: edit.translated }); setEdit(null); find(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } };
  return (
    <Drawer title={`Corrections · ${lang.name}`} width={760} onClose={onClose}
      footer={edit ? <><button className="lg-btn--ghost" onClick={() => setEdit(null)}>Back</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">Save the correction</button></> : <><button className="lg-btn--ghost" onClick={onClose}>Close</button>{canEdit && <button className="lg-btn" onClick={() => setEdit({ sourceText: '', translated: '' })}>Correct a phrase…</button>}</>}>
      {form.banner}
      {!edit && <>
        <div className="lg-flex lg-gap-2 lg-mb-3"><input className="lg-input lg-m-0" aria-label="Find a phrase" placeholder="Find English or translated wording" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') find(); }} /><button className="lg-btn--ghost" onClick={find}>Find</button></div>
        <table className="lg-table lg-table--plain"><thead><tr><th>English</th><th>Translation</th><th>By</th><th></th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}><td>{r.sourceText}</td><td translate="no">{r.translated}</td><td>{r.origin === 'manual' ? 'A person' : 'AI'}</td><td>{canEdit && <button className="lg-btn--ghost lg-btn--sm" onClick={() => setEdit({ sourceText: r.sourceText, translated: r.translated })}>Correct</button>}</td></tr>)}</tbody></table>
        {!rows.length && <p className="lg-text-muted">Nothing found. Phrases appear here once they have been translated.</p>}
      </>}
      {edit && <>
        <p className="lg-text-muted">Copy the English exactly as the screen shows it. Keep any {'{0}'} or {'{1}'}: they stand for values the screen fills in.</p>
        <label className="lg-label" htmlFor={form.id('s')}>English<RequiredMark /></label><textarea {...form.require('s', 'English', edit.sourceText)} className="lg-input" rows={3} value={edit.sourceText} onChange={(e) => setEdit({ ...edit, sourceText: e.target.value })} />
        <label className="lg-label" htmlFor={form.id('t')}>{lang.name}<RequiredMark /></label><textarea {...form.require('t', lang.name, edit.translated)} translate="no" dir={lang.rtl ? 'rtl' : 'ltr'} className="lg-input" rows={3} value={edit.translated} onChange={(e) => setEdit({ ...edit, translated: e.target.value })} />
      </>}
    </Drawer>
  );
}
