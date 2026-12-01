import { useRef } from 'react';
import { api } from './api';
import { PURPLE } from './ui';
import './styles/screens/batch4.css';

/**
 * In-app report viewer. Renders a printable report (served as HTML) inside a
 * contained, centred panel over the current screen — instead of throwing the
 * user into a full-screen browser tab — with a toolbar to download the report as
 * a PDF, print it, export to Excel (CSV), open it in a new tab, or close.
 *
 * "Download PDF" is a REAL PDF, built by the API from the same document
 * (apps/api/src/common/pdf.ts), and it replaces the old "Print / Save as PDF"
 * button, which was the browser's print dialogue and depended on whoever was at
 * the keyboard choosing a printer. The two are different things and the label
 * said they were the same: one produces a file a council can attach to an email
 * or file in its EDRMS, and the other produces whatever that workstation's
 * Chrome happened to be set to.
 */
export function ReportViewer({ title, htmlUrl, csvUrl, onClose }: {
  title: string; htmlUrl: string; csvUrl?: string; onClose: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);

  function print() {
    const w = frame.current?.contentWindow;
    if (w) { w.focus(); w.print(); }
  }

  return (
    <div className="lg-flex lg-items-center lg-justify-center lg-p-6 lg-report-viewer__layer" onClick={onClose}>
      <div className="lg-flex lg-col lg-report-viewer__scroll" onClick={(e) => e.stopPropagation()}>
        <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-report-viewer__panel">
          <div className="lg-fw-700 lg-text-brand lg-fs-lg">{title}</div>
          <div className="lg-flex lg-gap-2 lg-wrap">
            <a href={api.asPdf(htmlUrl)} className="lg-btn--ghost lg-report-viewer__link">Download PDF</a>
            <button className="lg-btn--ghost lg-report-viewer__button" onClick={print}>Print</button>
            {csvUrl && <a href={csvUrl} className="lg-btn--ghost lg-report-viewer__link">Export to Excel</a>}
            <a href={htmlUrl} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-report-viewer__link">↗ New tab</a>
            <button className="lg-btn lg-report-viewer__button-2" onClick={onClose}>Close</button>
          </div>
        </div>
        <iframe ref={frame} src={htmlUrl} title={title} className="lg-flex-1 lg-w-full lg-report-viewer__frame" />
      </div>
    </div>
  );
}
