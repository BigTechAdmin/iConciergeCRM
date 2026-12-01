import { useEffect, useState } from 'react';
import { api } from './api';
import { EmailDialog } from './EmailDialog';
import './styles/screens/batch5.css';

/**
 * Documents generated against a property from the council's template library.
 * Create from a template (fields merged), edit the text, save, and print.
 */
export function PropertyDocuments({ propertyId }: { propertyId: string }) {
  const [rows, setRows] = useState<any[]>([]);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; category: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<any | null>(null); // {id, title, body, status}
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [emailId, setEmailId] = useState<string | null>(null);

  async function load() { try { setRows(await api.propertyDocuments(propertyId)); } catch (e: any) { setError(e.message || String(e)); } }
  /* Swallowed: an empty template list reads as a council with no document
     templates, on the picker that chooses one. */
  useEffect(() => { load(); api.documentTemplates().then(setTemplates).catch((e: any) => setError(`The document templates could not be loaded, so none can be chosen. ${e?.message || String(e)}`.trim())); /* eslint-disable-next-line */ }, [propertyId]);

  async function createFromTemplate() {
    setBusy(true); setError(null);
    try {
      const r = await api.createDocument({ propertyId, templateId: templateId || undefined });
      setPicking(false); setTemplateId('');
      await load(); await openEdit(r.id);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  async function openEdit(id: string) {
    setError(null);
    try { const d = await api.document(id); setEditing({ id: d.id, title: d.title || '', body: d.body || '', status: d.status }); }
    catch (e: any) { setError(e.message || String(e)); }
  }
  async function saveDoc(finalise = false) {
    if (!editing) return;
    setBusy(true); setError(null);
    try {
      await api.updateDocument(editing.id, { title: editing.title, body: editing.body, status: finalise ? 'final' : editing.status });
      setEditing(null); await load();
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  async function del(id: string) { setError(null); try { await api.deleteDocument(id); setConfirmId(null); await load(); } catch (e: any) { setError(e.message || String(e)); } }

  if (editing) {
    return (
      <div>
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-mb-3"><label className="lg-label">Title</label><input className="lg-input" value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} /></div>
        <label className="lg-label">Document</label>
        <textarea className="lg-input lg-property-documents__textarea" value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
        <div className="lg-hint lg-mt-1">Merge fields were filled in from the property. Edit freely, then save.</div>
        <div className="lg-flex lg-justify-between lg-mt-3">
          <button className="lg-btn--ghost" onClick={() => setEditing(null)}>Back</button>
          <div className="lg-flex lg-gap-2">
            <button className="lg-btn--ghost" disabled={busy} onClick={() => saveDoc(false)}>{busy ? 'Saving…' : 'Save draft'}</button>
            <button className="lg-btn" disabled={busy} onClick={() => saveDoc(true)}>Save as final</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {!picking && <button className="lg-btn" onClick={() => setPicking(true)}>＋ Create from template</button>}
      {picking && (
        <div className="lg-p-4 lg-property-documents__box">
          <label className="lg-label">Template</label>
          <select className="lg-input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            <option value="">— blank document —</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}{t.category ? ` (${t.category})` : ''}</option>)}
          </select>
          {templates.length === 0 && <div className="lg-hint">No templates yet — add them under Administration → Document Templates.</div>}
          <div className="lg-flex lg-justify-end lg-gap-2 lg-mt-2">
            <button className="lg-btn--ghost" onClick={() => setPicking(false)}>Cancel</button>
            <button className="lg-btn" disabled={busy} onClick={createFromTemplate}>{busy ? 'Creating…' : 'Create & edit'}</button>
          </div>
        </div>
      )}

      {/* "Letters and notices written from a template" — NOT "Documents on this
          property", which is what this said.

          The Documents tab of a property carries three lists: the documents
          generated from a template (this one), the files somebody attached to
          the property row, and the property's whole records file. Two of the
          three were headed with the SAME words. In the read-only drawer the
          upload box between them is hidden, so an officer saw

              DOCUMENTS ON THIS PROPERTY   →  No documents yet.
              DOCUMENTS ON THIS PROPERTY   →  9-poplar-survey.pdf

          one immediately under the other, with nothing on the screen to say
          which list was which or why they disagreed. On a screen whose whole
          purpose this quarter has been "the file and the tabs must never report
          different numbers", two identical headings over different counts is
          the exact confusion the file view exists to end. */}
      <div className="lg-group-head lg-mt-4">Letters and notices written from a template</div>
      <table className="lg-w-full lg-collapse lg-fs-md">
        <thead><tr>{['Title', 'From template', 'Status', 'Updated', ''].map((h) => <th key={h} className="lg-text-left lg-text-muted lg-fw-600 lg-property-documents__head-cell">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((d) => (
            <>
              <tr key={d.id}>
                <td className="lg-property-documents__cell">{d.title || 'Untitled'}</td>
                <td className="lg-property-documents__cell">{d.templateName || '—'}</td>
                <td className="lg-property-documents__cell">{d.status === 'final' ? 'Final' : 'Draft'}</td>
                <td className="lg-property-documents__cell">{(d.updatedAt || '').slice(0, 10)}</td>
                <td className="lg-nowrap lg-text-right lg-property-documents__cell">
                  <button className="lg-btn--sm lg-mr-2" onClick={() => openEdit(d.id)}>Edit</button>
                  <button className="lg-btn--sm lg-mr-2" onClick={() => window.open(api.documentPrintUrl(d.id), '_blank')}>Print</button>
                  <button className="lg-btn--sm lg-mr-2" onClick={() => setEmailId(d.id)}>Email</button>
                  {confirmId === d.id
                    ? <><span className="lg-fs-sm lg-text-danger lg-mr-2">Delete?</span><button className="lg-btn--sm lg-mr-2" onClick={() => setConfirmId(null)}>No</button><button className="lg-btn--sm lg-text-white lg-property-documents__btn" onClick={() => del(d.id)}>Yes</button></>
                    : <button className="lg-btn--sm" onClick={() => setConfirmId(d.id)}>Delete</button>}
                </td>
              </tr>
              {emailId === d.id && (
                <tr key={d.id + '-email'}><td colSpan={5} className="lg-p-0">
                  <EmailDialog title={d.title || 'Document'} defaultSubject={d.title || 'Document'}
                    onSend={(dto) => api.emailDocument(d.id, dto)} onClose={() => setEmailId(null)} />
                </td></tr>
              )}
            </>
          ))}
          {rows.length === 0 && <tr><td colSpan={5} className="lg-text-muted lg-property-documents__cell">No documents yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
