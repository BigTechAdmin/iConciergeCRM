import { useEffect, useRef, useState } from 'react';
import { readCsvFile } from './csv-encoding.mjs';
import { api } from './api';
import { useFlash } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol } from './DataGrid';
import { MessageTemplates } from './MessageTemplates';
import { IntegrationPointer } from './IntegrationPointer';
import { useConfirm } from './Dialog';
import { ScreenTabs, Lead } from './ScreenTabs';
import { EmailLetterhead } from './EmailLetterhead';
import './styles/screens/batch3.css';

const MERGE_FIELDS = ['today', 'councilName', 'propertyAddress', 'propertyNumber', 'zoning', 'titles', 'owners', 'rateAssessment'];

/**
 * Council document template library. Councils upload or write templates (letters,
 * notices, forms) with {{merge_fields}}; these are then generated against a
 * property (Property → Documents → Create from template), edited and saved.
 */
/**
 * Administration -> Templates.
 *
 * TWO TABLES, ONE SCREEN. Migration 0228 argued against a second template
 * library, and it was right about the thing it was protecting: an officer asked
 * "why does our notice say that" should have ONE place to look. Migration 0259
 * gives the reasons a notice cannot share a table with a letter - it has a
 * subject line, it has a short form for a text message, and it is built from
 * blocks rather than free HTML, so half the columns would be null for each kind
 * and one screen would be asking a records officer to ignore the fields that are
 * not theirs.
 *
 * So the tables are separate and the SCREEN is not. Both are here.
 */
export function TemplatesScreen() {
  const [tab, setTab] = useState<'letters' | 'messages' | 'letterhead'>('letters');
  const tabs = [
    { key: 'letters' as const, label: 'Letters and documents' },
    { key: 'messages' as const, label: 'Notices to residents' },
    /* The letterhead is the third thing a council sets up: what wraps the
       wording above. The account the email is SENT from is an outside system,
       so it is set up in Administration, Integrations (10 November); the
       notices and letterhead tabs say so. */
    { key: 'letterhead' as const, label: 'Letterhead' },
  ];
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration',
        tab === 'letters' ? 'Document Templates'
        : tab === 'messages' ? 'Message Templates'
        : 'Email Letterhead')} />
      <div className="lg-document-templates__templates-screen-box">
        {/* The shared tab strip. Four buttons wearing role="tab" with no tablist
            a screen reader treats as a set and no tabpanel below them is not a
            tab strip: it announces "tab" with no position and no "2 of 4", and
            each one was its own stop in the keyboard tab order. ScreenTabs is
            where that is fixed once — see its header. */}
        <ScreenTabs remember="admin.templates" value={tab} onChange={(k) => setTab(k as typeof tab)}
          tabs={tabs.map((t) => ({
            key: t.key, label: t.label,
            render: () => (
              t.key === 'messages'
                /* The editor's preview points at the letterhead and this is how
                   it gets there. Passed in rather than the editor knowing about
                   tabs: the editor should not have to know what screen it is
                   embedded in. */
                ? <><IntegrationPointer integration="email" name="The email account" note="It is the account these notices go out from." /><MessageTemplates onEditLetterhead={() => setTab('letterhead')} /></>
                : t.key === 'letterhead' ? <><IntegrationPointer integration="email" name="The email account" note="It is the account this letterhead goes out from." /><EmailLetterhead /></>
                  : <DocumentTemplates embedded />
            ),
          }))} />
      </div>
    </div>
  );
}

export function DocumentTemplates({ embedded = false }: { embedded?: boolean } = {}) {
  const [rows, setRows] = useState<any[]>([]);
  /* Kept apart from the flash on purpose. The flash carries what an ACTION
     failed at (a save, a delete, a bad name) and belongs in the banner; this
     one carries the failure of the LIBRARY LOAD and belongs inside the grid,
     where it takes the place of "No templates yet" — otherwise a refused list
     reads as a council with no templates, and someone builds a second copy of
     one that already exists. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  const { ask, node: confirmNode } = useConfirm();
  const [editing, setEditing] = useState<any | null>(null); // {id?, name, category, body, isActive}
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function load() { try { setRows(await api.documentTemplates(true)); setLoadErr(null); } catch (e: any) { setRows([]); setLoadErr(e.message || String(e)); } }
  useEffect(() => { load(); }, []);

  function startNew() { setEditing({ name: '', category: '', body: '', isActive: true }); }
  function startEdit(t: any) { setEditing({ id: t.id, name: t.name, category: t.category || '', body: t.body || '', isActive: t.isActive }); }

  async function save() {
    if (!editing.name.trim()) { setFlash('Give the template a name.', 'fail'); return; }
    setBusy(true); setFlash(null);
    try {
      if (editing.id) await api.updateDocumentTemplate(editing.id, { name: editing.name.trim(), category: editing.category || null, body: editing.body, isActive: editing.isActive });
      else await api.createDocumentTemplate({ name: editing.name.trim(), category: editing.category || undefined, body: editing.body });
      setEditing(null); await load(); setFlash('Template saved.');
    } catch (e: any) { setFlash(e.message || String(e), 'fail'); } finally { setBusy(false); }
  }
  async function del(id: string, name: string) {
    /* The council's own question dialog, which can say the part a browser
       confirm had no room for: the documents already generated from a template
       keep their own wording, so deleting it does not change anything already
       issued. That is the sentence that stops an officer hesitating over a
       delete they are entitled to make. */
    if (await ask({
      title: `Delete the template “${name}”?`,
      consequence: 'It stops being offered when somebody generates a document. Documents already generated from it keep the wording they were generated with, so nothing already issued changes.',
      confirmLabel: 'Delete the template',
      danger: true,
    }) === null) return;
    setFlash(null); try { await api.deleteDocumentTemplate(id); await load(); setFlash('Template deleted.'); } catch (e: any) { setFlash(e.message || String(e), 'fail'); } }
  const cols: GridCol[] = [
    { key: 'name', label: 'Name' },
    { key: 'category', label: 'Category', render: (r) => r.category || '—' },
    { key: 'isActive', label: 'Status', width: 110, render: (r) => r.isActive ? 'Active' : 'Inactive', value: (r) => (r.isActive ? 'Active' : 'Inactive') },
  ];
  const actions = [
    { label: 'Edit', onClick: (r: any) => startEdit(r) },
    { label: 'Delete', onClick: (r: any) => del(r.id, r.name) },
  ];

  async function uploadFile(f: File) {
    setFlash(null);
    const base = { name: f.name.replace(/\.[^.]+$/, ''), category: '', isActive: true };
    const lower = f.name.toLowerCase();
    try {
      let body: string;
      if (lower.endsWith('.docx') || lower.endsWith('.doc')) {
        // Word → HTML via the server (keeps formatting, preserves any {{fields}}).
        const b64 = await fileToBase64(f);
        body = (await api.extractTemplate(b64, f.name)).body;
      } else {
        // Decoded rather than assumed UTF-8 — see csv-encoding.mjs.
        body = (await readCsvFile(f)).text;
      }
      setEditing((e: any) => ({ ...(e || base), body, name: (e?.name || base.name) }));
    } catch (err: any) { setFlash(err.message || String(err), 'fail'); }
  }
  function fileToBase64(file: File): Promise<string> {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(file); });
  }
  function insertField(f: string) { setEditing((e: any) => ({ ...e, body: (e.body || '') + `{{${f}}}` })); }

  const Shell = ({ children }: { children: any }) => embedded
    ? <div>{children}</div>
    : <div className="lg-app"><ScreenTitleBar {...moduleHeader('Administration', 'Document Templates')} />{children}</div>;

  return (
    <Shell>
      {confirmNode}
      {flashRegion}
      <Lead tone="plain" className="lg-document-templates__lead-i1">
        Build a library of documents your council issues against a property — letters, notices, forms. Use merge fields like <code>{'{{propertyAddress}}'}</code> and they fill in automatically when you generate a document. You (or your team) then edit and save the finished document on the property.
      </Lead>

      {editing ? (
        <div className="lg-p-4 lg-document-templates__max-w-900">
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-2"><label className="lg-label">Template name</label><input className="lg-input" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Notice to comply" /></div>
            <div className="lg-flex-1"><label className="lg-label">Category</label><input className="lg-input" value={editing.category} onChange={(e) => setEditing({ ...editing, category: e.target.value })} placeholder="Letter / Notice / Form" /></div>
          </div>
          <div className="lg-flex lg-justify-between lg-items-center lg-document-templates__box">
            <label className="lg-label">Body</label>
            <div>
              <input ref={fileRef} type="file" accept=".docx,.txt,.html,.htm,.md" className="lg-document-templates__input-i2" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadFile(f); }} />
              <button className="lg-btn--sm" onClick={() => fileRef.current?.click()}>Upload (Word / text / HTML)</button>
            </div>
          </div>
          <textarea className="lg-input lg-document-templates__textarea" value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} placeholder="Type or paste the document. Use {{merge_fields}} where property details should go." />
          <div className="lg-hint lg-mt-2" >Insert a merge field: {MERGE_FIELDS.map((f) => <button key={f} className="lg-btn--sm lg-fs-sm lg-document-templates__btn" onClick={() => insertField(f)}>{`{{${f}}}`}</button>)}</div>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-document-templates__label">
            <input type="checkbox" checked={editing.isActive} onChange={(e) => setEditing({ ...editing, isActive: e.target.checked })} /> Active (available when generating documents)
          </label>
          <div className="lg-flex lg-justify-end lg-gap-2">
            <button className="lg-btn--ghost" onClick={() => setEditing(null)}>Cancel</button>
            <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save template'}</button>
          </div>
        </div>
      ) : (
        <div className="lg-document-templates__box-2">
          <DataGrid gridId="doc_templates" columns={cols} rows={rows} actions={actions} error={loadErr}
            createLabel="New template" onCreate={startNew} onRowClick={(r) => startEdit(r)}
            empty="No templates yet. Click “+ New template”." />
        </div>
      )}
    </Shell>
  );
}
