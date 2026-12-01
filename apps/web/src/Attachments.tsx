import { useEffect, useRef, useState } from 'react';
import { DIcon } from './DashKit';
import { api } from './api';
import { useConfirm } from './Dialog';
import './styles/screens/batch5.css';

export const fileToBase64 = (file: File): Promise<string> => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).replace(/^data:[^;]+;base64,/, ''));
  r.onerror = rej;
  r.readAsDataURL(file);
});
const fmtSize = (n: number) => n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const ACCEPT = 'image/*,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt';

export type StagedDoc = { fileName: string; contentType: string; dataBase64: string; byteSize: number; docType?: string };

/**
 * WHERE A NEW DOCUMENT CAN GO ON A FILE.
 *
 * A development application is a FILE, and a document raised on it belongs
 * against the thing that raised it: the referral response against the referral,
 * the survey against the lodgement requirement that asked for it. Attaching
 * everything to the application row would lose that the moment it was saved —
 * and "which referral was this the answer to" is precisely the question somebody
 * asks four years later.
 *
 * So the uploader is given the file's parts and offers them. It stays ONE
 * uploader: the same base64 POST, the same 15 MB limit, the same refusal of
 * active content, the same records description on the way in. A second uploader
 * for parts would have been a second chance to skip one of those.
 */
export type AttachTarget = { entityCode: string; recordId: string; label: string };

/** Upload any staged docs against a freshly-created record. Call this from the
 *  parent's save handler once the new record id is known. */
export async function flushStagedDocs(entityCode: string, recordId: string, staged: StagedDoc[]) {
  for (const d of staged || []) {
    try { await api.attachmentUpload({ entityCode, recordId, fileName: d.fileName, contentType: d.contentType, dataBase64: d.dataBase64, docType: d.docType }); }
    catch { /* keep going — one bad file shouldn't lose the rest */ }
  }
}

/**
 * Upload / list / download / remove documents against a record.
 *
 * Two modes:
 *  - saved record (recordId set): files upload immediately and list live.
 *  - new record (no recordId yet): files are STAGED client-side via
 *    `staged`/`onStagedChange`; the parent uploads them after it saves the record
 *    (see `flushStagedDocs`). This lets you attach documents while first filling
 *    out a form, without a "save first" step.
 *
 * `targets` and `hideList` are what let the FILE view (FileDocuments.tsx) use
 * this component rather than growing an uploader of its own: the file draws its
 * own list — grouped by what raised each document, with each one's records
 * classification beside it — so this contributes only the control that adds one,
 * pointed at whichever part of the file the officer chose.
 */
export function Attachments({ entityCode, recordId, docType, canEdit = true, compact, staged, onStagedChange,
                              targets, hideList, onUploaded }: {
  entityCode: string; recordId?: string; docType?: string; canEdit?: boolean; compact?: boolean;
  staged?: StagedDoc[]; onStagedChange?: (list: StagedDoc[]) => void;
  /** The parts of the file a document may be attached to. The first is normally
   *  the file itself. Omitted entirely on a record with no parts, and then the
   *  control looks exactly as it always has. */
  targets?: AttachTarget[];
  /** The caller draws the list. See FileDocuments.tsx. */
  hideList?: boolean;
  /** Told after a successful upload, so a caller drawing its own list can reload
   *  it. Without this the file view would show a stale list after an upload —
   *  which reads as an upload that failed. */
  onUploaded?: () => void;
}) {
  const [list, setList] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* The product's own question dialog rather than the browser's. A browser
     confirm cannot be described to a screen reader, cannot say what the
     consequence is in more than one line, and puts the one irreversible
     decision on this panel in a grey box outside the page. */
  const { ask, node: confirmNode } = useConfirm();
  const staging = !recordId;
  /** Which part of the file the next upload goes on. Keyed by entity+id, because
   *  a file can have several referrals and they are not interchangeable. */
  const [target, setTarget] = useState<string>('');
  /* Swallowed: an empty attachment list reads as a record with nothing on it,
     which on a file somebody is about to act on is the wrong answer. */
  const load = () => { if (recordId && !hideList) api.recordAttachments(entityCode, recordId).then((r) => { setList(r); setErr(null); }).catch((e: any) => setErr(`The attachments could not be loaded, so none are listed. ${e?.message || String(e)}`.trim())); };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [entityCode, recordId, hideList]);

  const chosen = (targets || []).find((t) => `${t.entityCode}|${t.recordId}` === target)
    ?? (targets || [])[0] ?? null;

  /* DRAG AND DROP (the Lockhart demonstration, 12 November: "can you drag and
     drop an invoice into a purchase requisition?"). A file dropped on the
     upload row is taken exactly as if it had been chosen with the button, so
     it goes through the same checks and the same part chosen above. */
  const [dragOver, setDragOver] = useState(false);
  const dropProps = canEdit ? {
    onDragOver: (e: any) => { if (Array.from(e.dataTransfer?.types || []).includes('Files')) { e.preventDefault(); setDragOver(true); } },
    onDragLeave: () => setDragOver(false),
    onDrop: (e: any) => { e.preventDefault(); setDragOver(false); const files = e.dataTransfer?.files; if (files?.length) onPick({ target: { files, value: '' } }); },
  } : {};
  async function onPick(e: any) {
    const files: FileList = e.target.files;
    if (!files?.length) return;
    setBusy(true); setErr(null);
    try {
      if (staging) {
        const additions: StagedDoc[] = [];
        for (const file of Array.from(files)) {
          const dataBase64 = await fileToBase64(file);
          additions.push({ fileName: file.name, contentType: file.type || 'application/octet-stream', dataBase64, byteSize: file.size, docType });
        }
        onStagedChange?.([...(staged || []), ...additions]);
      } else {
        // The chosen part, or the record itself when the caller offered no parts.
        const ec = chosen?.entityCode ?? entityCode;
        const rid = chosen?.recordId ?? recordId!;
        for (const file of Array.from(files)) {
          const dataBase64 = await fileToBase64(file);
          await api.attachmentUpload({ entityCode: ec, recordId: rid, fileName: file.name, contentType: file.type || 'application/octet-stream', dataBase64, docType });
        }
        await load();
        onUploaded?.();
      }
    } catch (ex: any) { setErr(ex.message || String(ex)); } finally { setBusy(false); e.target.value = ''; }
  }
  async function remove(id: string) {
    const doc = list.find((a: any) => a.id === id);
    if (await ask({
      title: 'Remove this document?',
      consequence: `${doc?.fileName || 'The file'} is taken off this record and deleted from the document store. There is no way to get it back.`,
      confirmLabel: 'Remove it',
      danger: true,
    }) === null) return;
    try { await api.attachmentRemove(id); await load(); onUploaded?.(); } catch (ex: any) { setErr(ex.message || String(ex)); } }
  function removeStaged(i: number) { onStagedChange?.((staged || []).filter((_, ix) => ix !== i)); }

  const rows = staging
    ? (staged || []).map((d, i) => ({ key: `s${i}`, fileName: d.fileName, byteSize: d.byteSize, docType: d.docType, isImage: (d.contentType || '').startsWith('image/'), pending: true, i }))
    : list.map((a) => ({ key: a.id, id: a.id, fileName: a.fileName, byteSize: Number(a.byteSize), docType: a.docType, isImage: a.isImage, pending: false }));

  return (
    <div>
      {confirmNode}
      {err && <div className="lg-err lg-mb-2" role="alert">{err}</div>}
      {!hideList && rows.length > 0 && <div className={`${(compact) ? 'lg-attachments__div-i1--v1a' : 'lg-attachments__div-i1--v1b'}`}>
        {rows.map((a: any) => (
          <div key={a.key} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-attachments__box">
            <span className="lg-text-muted lg-inline-flex"><DIcon k={a.isImage ? 'image' : 'doc'} size={15} /></span>
            {a.pending
              ? <span className="lg-flex-1">{a.fileName}</span>
              : <a href={api.attachmentDownloadUrl(a.id)} target="_blank" rel="noreferrer" className="lg-flex-1 lg-text-brand lg-attachments__link">{a.fileName}</a>}
            {a.pending && <span className="lg-fs-xs lg-fw-600 lg-attachments__text">attach on save</span>}
            {a.docType && <span className="lg-text-muted">{a.docType}</span>}
            <span className="lg-text-muted">{fmtSize(Number(a.byteSize))}</span>
            {canEdit && <button aria-label={`Remove ${a.fileName}`} onClick={() => a.pending ? removeStaged(a.i) : remove(a.id)} className="lg-pointer lg-text-danger lg-fs-md lg-attachments__btn"><span aria-hidden="true">✕</span></button>}
          </div>
        ))}
      </div>}
      {canEdit && <div className={`lg-flex lg-items-center lg-gap-2 lg-wrap lg-attachments__drop${dragOver ? ' lg-attachments__drop--over' : ''}`} {...dropProps}>
        {/* The part this document is raised on. A <label> element, not a
            placeholder: a select named only by the option showing in it
            announces as "combo box" and a screen-reader user has no way to know
            what it decides (WCAG 3.3.2 / 4.1.2). */}
        {!staging && (targets || []).length > 1 && (
          <span className="lg-inline-flex lg-items-center lg-gap-2">
            <label htmlFor="att-target" className="lg-label lg-mb-0 lg-nowrap">Attach to</label>
            <select id="att-target" value={target || `${(targets || [])[0].entityCode}|${(targets || [])[0].recordId}`}
              onChange={(e) => setTarget(e.target.value)}
              className="lg-input lg-mb-0 lg-fs-md lg-attachments__select">
              {(targets || []).map((t) => (
                <option key={`${t.entityCode}|${t.recordId}`} value={`${t.entityCode}|${t.recordId}`}>{t.label}</option>
              ))}
            </select>
          </span>
        )}
        {/* A BUTTON, NOT A LABEL. This was a `<label>` wrapping an
            `<input type="file">` with `display: 'none'`, which is a control only
            a mouse can reach: a label is not in the tab order and an input that
            is not displayed is not focusable, so there was no tab stop, nothing
            for a screen reader to announce and nothing for voice control to say
            (WCAG 2.1.1). It was the twin of the one on the service request form,
            which the comment stripper in db/staffnavtest.js could not see at all;
            this one was only ever in plain sight because the fake comment that
            hid it started twenty lines lower. Every other picker in this app
            already clicks a hidden input from a real control. The style carries
            across unchanged, plus the two declarations a <button> needs so the
            browser does not draw its own chrome over it. */}
        <button type="button" onClick={() => fileRef.current?.click()} className="lg-inline-flex lg-items-center lg-gap-2 lg-pointer lg-text-brand lg-fs-md lg-fw-600 lg-attachments__btn-2 lg-attachments__button-i2">
          <span className="lg-inline-flex" aria-hidden="true">{busy ? '…' : <DIcon k="upload" size={15} />}</span> {busy ? 'Adding…' : 'Upload document'}
        </button>
        <input ref={fileRef} type="file" accept={ACCEPT} multiple onChange={onPick} className="lg-attachments__input-i3" />
        <span className="lg-fs-sm lg-text-muted">{dragOver ? 'Drop the files to attach them' : 'or drag files here'}</span>
      </div>}
      {staging && rows.length > 0 && <div className="lg-fs-sm lg-text-muted lg-mt-2">These files upload automatically when you save the application.</div>}
      {!hideList && !rows.length && !canEdit && <div className="lg-fs-sm lg-text-muted">No documents.</div>}
    </div>
  );
}
