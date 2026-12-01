import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useConfirm } from './Dialog';
import { fmtDate, useFlash } from './ui';
import './styles/screens/procurement-documents.css';

/* =============================================================================
 * DOCUMENTS LINKED TO A REQUISITION OR ORDER (build 59, Changes for Claude v19).
 *
 * "When creating requisitions, the system must provide the option to attach
 *  relevant documents, such as quotes, contract etc… Or lookup the documents and
 *  link them if they already exist in a document repository. If Document
 *  Management system integration is enabled, then the attachments must be saved
 *  in the document management system with links to open them when making
 *  requisition enquiries, specifically during the requisition approval step."
 *
 *   LinkedDocuments     on a requisition or order: what is linked, and linking
 *                       an existing document (another procurement document in the
 *                       system, a Content Manager record found by title, or a
 *                       record number or web address typed in)
 *   ApprovalDocuments   in Approvals: every document of the requisition or order
 *                       being decided, attached or linked, with links to open them
 * ===========================================================================*/
const errText = (e: any) => String(e?.message || e || 'That did not work.');

function DocRows({ d, canEdit, onUnlink }: { d: any; canEdit: boolean; onUnlink?: (l: any) => void }) {
  const items = [
    ...(d.attachments || []).map((a: any) => ({ key: `a${a.id}`, name: a.fileName, how: a.edrmsRecordNumber ? `Attached, in Content Manager as ${a.edrmsRecordNumber}` : 'Attached',
      open: a.openUrl || api.attachmentDownloadUrl(a.id), external: !!a.openUrl, when: a.uploadedAt, who: a.uploadedBy })),
    ...(d.links || []).map((l: any) => ({ key: `l${l.id}`, link: l, name: l.title || l.fileName, how: l.edrmsNumber ? `Linked, Content Manager record ${l.edrmsNumber}` : l.url ? 'Linked, web address' : 'Linked, a document already in the system',
      open: l.url || (l.attachmentId ? api.attachmentDownloadUrl(l.attachmentId) : null), external: !!l.url, when: l.linkedAt, who: l.linkedBy, note: l.note })),
  ];
  if (!items.length) return <p className="lg-hint">No documents yet.</p>;
  return (
    <table className="lg-table lg-table--plain lg-procdocs__table">
      <thead><tr><th>Document</th><th>How it is held</th><th>Added</th><th><span className="lg-sr-only">Actions</span></th></tr></thead>
      <tbody>{items.map((x) => <tr key={x.key}>
        <td>{x.open ? <a href={x.open} target="_blank" rel="noopener noreferrer">{x.name}</a> : x.name}{x.note ? <div className="lg-fs-xs lg-text-muted">{x.note}</div> : null}</td>
        <td>{x.how}</td>
        <td>{fmtDate(x.when)}{x.who ? `, ${x.who}` : ''}</td>
        <td>{x.link && canEdit && onUnlink ? <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => onUnlink(x.link)}>Remove the link</button> : null}</td>
      </tr>)}</tbody>
    </table>
  );
}

export function LinkedDocuments({ entityCode, recordId, canEdit = true }: { entityCode: 'purchase_requisition' | 'purchase_order'; recordId: string; canEdit?: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<any>(null);
  const [typed, setTyped] = useState({ edrmsNumber: '', url: '', title: '' });
  const { setFlash, flashRegion } = useFlash('lg-mb-2');
  const confirm = useConfirm();
  const timer = useRef<any>(null);
  const load = () => api.procDocs(entityCode, recordId).then((x) => { setD(x); setErr(null); }).catch((e: any) => setErr(errText(e)));
  useEffect(() => { load(); }, [entityCode, recordId]);
  useEffect(() => {
    clearTimeout(timer.current);
    if (q.trim().length < 2) { setFound(null); return; }
    timer.current = setTimeout(() => { api.procDocSearch(q.trim()).then(setFound).catch((e: any) => setErr(errText(e))); }, 300);
    return () => clearTimeout(timer.current);
  }, [q]);
  const link = async (b: any) => {
    try { await api.procDocLink({ entityCode, recordId, ...b }); setFlash('Document linked.'); setTyped({ edrmsNumber: '', url: '', title: '' }); load(); } catch (e: any) { setErr(errText(e)); }
  };
  const unlink = async (l: any) => {
    if (await confirm.ask({ title: `Remove the link to ${l.title}?`, consequence: 'Only the link is removed. The document itself stays where it is, in the system or in Content Manager.', confirmLabel: 'Remove the link', cancelLabel: 'Keep it' }) === null) return;
    try { await api.procDocUnlink(l.id); setFlash('Link removed.'); load(); } catch (e: any) { setErr(errText(e)); }
  };
  return (
    <section className="lg-procdocs" aria-labelledby={`procdocs-${recordId}`}>
      <h4 id={`procdocs-${recordId}`} className="lg-procdocs__h">Linked documents</h4>
      {confirm.node}
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {d && <p className="lg-hint lg-mt-0">{d.edrmsEnabled
        ? 'A file attached above is filed in Content Manager, and opens from here once it is. A document that already exists can be linked rather than attached again.'
        : 'A document that already exists, in this system or in the council\'s document repository, can be linked here rather than attached again.'}</p>}
      {d && <DocRows d={{ attachments: [], links: d.links }} canEdit={canEdit} onUnlink={unlink} />}
      {canEdit && !finding && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setFinding(true)}>+ Link an existing document</button>}
      {canEdit && finding && <div className="lg-procdocs__find">
        <label className="lg-label">Find a document by its name<input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="For example: quote, contract, or the supplier's name" /></label>
        {found && <ul className="lg-procdocs__hits" aria-label="Documents found">
          {(found.documents || []).map((x: any) => <li key={x.id}><span><b>{x.fileName}</b> <span className="lg-text-muted">in this system, {fmtDate(x.uploadedAt)}</span></span><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => link({ attachmentId: x.id })}>Link it</button></li>)}
          {(found.edrms?.records || []).map((x: any) => <li key={x.uri}><span><b>{x.title}</b> <span className="lg-text-muted">Content Manager {x.number || x.recordNumber}</span></span><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => link({ edrmsNumber: x.number || x.recordNumber, url: x.openUrl || '', title: x.title })}>Link it</button></li>)}
          {!(found.documents || []).length && !(found.edrms?.records || []).length && <li className="lg-hint">Nothing found by that name{found.edrms?.enabled ? ', here or in Content Manager' : ''}.</li>}
          {found.edrms?.problem && <li className="lg-hint">{found.edrms.problem}</li>}
        </ul>}
        <div className="lg-procdocs__typed">
          <label className="lg-label">Or enter a record number<input className="lg-input" value={typed.edrmsNumber} onChange={(e) => setTyped({ ...typed, edrmsNumber: e.target.value })} placeholder="For example D26/12345" /></label>
          <label className="lg-label">or a web address<input className="lg-input" value={typed.url} onChange={(e) => setTyped({ ...typed, url: e.target.value })} placeholder="https://" /></label>
          <label className="lg-label">Title<input className="lg-input" value={typed.title} onChange={(e) => setTyped({ ...typed, title: e.target.value })} placeholder="What the document is" /></label>
          <button type="button" className="lg-btn lg-btn--sm" onClick={() => link(typed)}>Link it</button>
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => { setFinding(false); setQ(''); }}>Done</button>
        </div>
      </div>}
    </section>
  );
}

/** For the approver: every document of the requisition or order being decided. */
export function ApprovalDocuments({ approvalId }: { approvalId: string }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.procApprovalDocs(approvalId).then(setD).catch((e: any) => setErr(errText(e))); }, [approvalId]);
  if (err) return <div className="lg-err" role="alert">The documents could not be loaded. {err}</div>;
  if (!d?.owner) return null;
  return (
    <section className="lg-procdocs" aria-labelledby={`apprdocs-${approvalId}`}>
      <h4 id={`apprdocs-${approvalId}`} className="lg-procdocs__h">Documents on {d.owner.kind.toLowerCase()} {d.owner.number}</h4>
      <DocRows d={d} canEdit={false} />
    </section>
  );
}
