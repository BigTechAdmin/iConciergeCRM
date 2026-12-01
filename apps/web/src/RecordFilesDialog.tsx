import { useId } from 'react';
import { useDialog } from './Dialog';
import { FileDocuments } from './FileDocuments';
import './styles/screens/batch2.css';

/* =============================================================================
 * THE DOCUMENTS ON A RECORD, FROM A REGISTER THAT HAS NO DETAIL SCREEN.
 *
 * `FileDocuments` is the one documents panel in this product and it is embedded
 * in a tab on every screen that HAS a tab strip: a property, a customer, a
 * planning application, a permit, a request, an asset, a booking, a position.
 *
 * Finance and procurement do not have one. A supplier bill, a sundry invoice and
 * a contract have no detail screen at all — the register's reference column opens
 * the printed page in a new browser tab — and a purchase order and a journal open
 * as a flat modal with no inner strip. So making finance documents attachable
 * needed somewhere for them to be attached, and the options were to invent a
 * detail screen for each of five registers or to open the existing panel over the
 * register it belongs to.
 *
 * This is the second one, and it is the smaller change rather than the better
 * one. It is honest about that: a records-heavy register wants a real screen, and
 * when one of these grows a detail view this dialog's job is to be deleted and
 * replaced by a Documents tab on it, which is why nothing here is finance-aware.
 * It takes a register and a record id and draws the same panel every other screen
 * draws.
 *
 * `canEdit` can only TIGHTEN. FileDocuments derives whether an upload control is
 * offered from the server's own answer (`d.file.canFile`, which is the owning
 * module's `.edit` permission), and passing `false` here suppresses it on a
 * screen that is read-only for another reason. Passing `true` does not grant
 * anything: a reader who holds only `finance.view` sees the documents and no
 * upload control, because the server says so and this component cannot overrule
 * it.
 * ===========================================================================*/
export function RecordFilesDialog({ register, recordId, title, panelTitle, canEdit, onClose }: {
  register: string;
  recordId: string;
  /** The dialog's heading, which names the record: "Documents on bill BILL000021". */
  title: string;
  /** The panel's own heading inside it, where the default ("Documents on this
   *  file") would be a second, vaguer copy of the title above. */
  panelTitle?: string | null;
  canEdit?: boolean;
  onClose: () => void;
}) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  return (
    <div className="lg-flex lg-items-start lg-justify-center lg-record-files-dialog__layer">
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-record-files-dialog__band" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head lg-text-white lg-fw-600 lg-fs-lg lg-flex lg-justify-between lg-items-center lg-record-files-dialog__band-2">
          <span id={titleId}>{title}</span>
          <button type="button" onClick={onClose} aria-label="Close" title="Close"
            className="lg-text-white lg-fs-lg lg-pointer lg-fw-700 lg-record-files-dialog__btn lg-record-files-dialog__button-i1">×</button>
        </div>
        <div className="lg-p-5">
          <FileDocuments register={register} recordId={recordId} canEdit={canEdit} title={panelTitle ?? null} />
        </div>
      </div>
    </div>
  );
}
