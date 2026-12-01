import { useState } from 'react';
import { Lead } from './ScreenTabs';
import { proc, ensureDownloadTicket } from './api';
import { MUT, brandHex, fmtDate, useFlash, tokenRootCss } from './ui';
import './styles/screens/batch5.css';

/* =============================================================================
 * GETTING THE MAP OUT: THE PICTURE.
 *
 * ================== WHY THIS IS IN THE BROWSER AND NOT THE API ===============
 *
 * The tables, the register and the BPMN are produced by the server, where the
 * data is. The PICTURE is produced here, from the <svg> already on the screen,
 * and that is a deliberate refusal to do it the other way.
 *
 * Drawing the map again on the server would mean a second implementation of the
 * layout - where each box goes, where each arrow bends, how a decision with
 * three outcomes is spread down a lane. Two implementations of a layout agree
 * until the day they do not, and the failure is silent and the wrong way round:
 * a council prints the map for an audit and the PRINTED one is the one that is
 * wrong, because nobody looks at the printed one until it matters.
 *
 * So the exported picture IS the picture: the same DOM node, serialised. There
 * is one layout in this product and you are looking at it.
 *
 * ========================= WHY THE PDF IS A PRINT DIALOG =====================
 *
 * "Print / Save as PDF" is how every other document in this product becomes a
 * PDF - rate notices, s10.7 certificates, remittance advices, the financial
 * statements. It is not a shortcut. A PDF writer in the API would be a new
 * dependency vendored into every delivery and carried through a council's
 * security review, to do something the operating system already does, worse:
 * the browser's own print pipeline gets the fonts right, gets the page size and
 * the margins from the person printing, and lets them choose landscape for a
 * map that is wider than it is tall, which is most of them.
 *
 * What this adds over pressing Ctrl+P on the page is the part that matters for
 * evidence: the printed sheet carries the process, the version number, whether
 * it is published, and the date it was taken. A map in an audit file with no
 * version on it is a piece of paper.
 * ===========================================================================*/

/** What the printed sheet and the file name need to say about this map. */
export type MapIdentity = {
  processCode?: string | null;
  processName: string;
  versionNo?: number | string | null;
  mapKind?: string | null;
  status?: string | null;
  publishedOn?: string | null;
  councilName?: string | null;
};

const slug = (s: string) => String(s || 'process').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

function fileBase(id: MapIdentity): string {
  const v = id.versionNo != null ? `-v${id.versionNo}` : '';
  return `${slug(id.processCode || id.processName)}${v}`;
}

/**
 * Take the live diagram out of the page as a standalone SVG document.
 *
 * Three things have to be added to a cloned in-page <svg> before it is a file
 * anything else will open:
 *
 *   the XML namespaces, which the browser supplies implicitly for inline SVG
 *   and which a standalone file has to carry itself, or Illustrator, Inkscape
 *   and every browser opening it from disk show nothing at all;
 *
 *   the font, written onto the root element. The diagram inherits its font from
 *   a React style attribute on the <svg>, which the clone keeps - but not the
 *   page's own CSS, so anything relying on inheritance from outside the svg
 *   loses it;
 *
 *   a white background rectangle. An SVG has no background, so a map exported
 *   without one is black text on transparency, which is invisible the moment it
 *   is dropped into a dark-themed document or a slide.
 */
function serialiseSvg(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.setAttribute('version', '1.1');
  if (!clone.getAttribute('style')) {
    clone.setAttribute('style', 'font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif');
  }
  const w = clone.getAttribute('width') || '1000';
  const h = clone.getAttribute('height') || '600';
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('x', '0'); bg.setAttribute('y', '0');
  bg.setAttribute('width', w); bg.setAttribute('height', h);
  bg.setAttribute('fill', 'var(--lg-white)');
  clone.insertBefore(bg, clone.firstChild);
  return '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n'
    + new XMLSerializer().serializeToString(clone);
}

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  // Revoked on the next tick rather than immediately: Safari has not always
  // finished reading the blob when click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const esc = (v: any) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Open the map on its own page, sized for paper, and offer it to the printer.
 *
 * A new window rather than printing the app: the app around it is a menu, a
 * toolbar and a builder, and `@media print` rules to hide all of it would be a
 * second set of styling nobody ever looks at until the day it is wrong on
 * paper. A page built for the purpose cannot drift, because it has nothing else
 * on it.
 */
function printMap(svgText: string, id: MapIdentity) {
  const when = fmtDate(new Date());
  const version = id.versionNo != null ? `Version ${id.versionNo}` : 'Draft';
  const state = id.mapKind === 'future' ? 'Future state' : 'Current state';
  const published = id.status === 'published'
    ? `Published${id.publishedOn ? ` ${fmtDate(id.publishedOn)}` : ''}`
    : 'NOT PUBLISHED - this is a draft';

  /* `@page { size: landscape }` because a process map is wider than it is tall
     almost without exception, and a council officer who has to find the
     orientation setting in a print dialog prints it in portrait, at forty per
     cent, once, and then types the process out by hand instead. */
  const html = `<!doctype html><html lang="en-AU"><head><meta charset="utf-8">
<title>${esc(id.processCode ? id.processCode + ' ' : '')}${esc(id.processName)}${id.versionNo != null ? ' v' + esc(id.versionNo) : ''}</title>
<style>
  @page { size: A3 landscape; margin: 12mm; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; color: var(--lg-ink); }
  header { border-bottom: 2px solid var(--lg-ink); padding-bottom: 8px; margin-bottom: 14px; }
  h1 { font-size: 18pt; margin: 0 0 2px; }
  .sub { font-size: 10pt; color: ${MUT}; }
  .draft { color: var(--lg-magenta-650); font-weight: 700; }
  .map { width: 100%; }
  .map svg { max-width: 100%; height: auto; }
  footer { margin-top: 14px; padding-top: 8px; border-top: 1px solid var(--lg-grey-150-3); font-size: 8.5pt; color: ${MUT}; }
  .noprint { margin: 14px 0; }
  .print-btn { background: ${brandHex()}; color: ${brandHex('--lg-brand-on')}; border: none; border-radius: 7px; padding: 9px 16px; font-size: 14px; cursor: pointer; }
  .print-hint { font-size: 12px; color: ${MUT}; margin-left: 10px; }
  @media print { .noprint { display: none; } }
</style></head><body>
<header>
  <h1>${esc(id.processCode ? id.processCode + ' — ' : '')}${esc(id.processName)}</h1>
  <div class="sub">${esc(version)} · ${esc(state)} · <span class="${id.status === 'published' ? '' : 'draft'}">${esc(published)}</span></div>
</header>
<div class="noprint">
  <button onclick="window.print()" class="print-btn">
    Print / Save as PDF
  </button>
  <span class="print-hint">Choose "Save as PDF" as the printer. This line is not printed.</span>
</div>
<div class="map">${svgText.replace(/^<\?xml[^>]*\?>\s*/, '')}</div>
<footer>
  ${esc(id.councilName || '')}${id.councilName ? ' · ' : ''}Taken from iConciergeCRM on ${esc(when)}.
  A process map is only evidence with its version number on it, which is why this sheet carries one.
</footer>
</body></html>`;

  const w = window.open('', '_blank');
  if (!w) return false;          // pop-up blocked; the caller says so
  w.document.write(html.replace('<style>', `<style>${tokenRootCss()}`));
  w.document.close();
  return true;
}

/**
 * The export controls for one map.
 *
 * `getSvg` rather than a ref to the svg: the diagram is rendered by
 * ProcessDiagram and this component sits beside it, so the caller hands over
 * the way to find it. Passing the element itself would mean this re-renders
 * whenever the diagram does.
 */
export function ProcessExportBar({ identity, getSvg, versionId }: {
  identity: MapIdentity;
  getSvg: () => SVGSVGElement | null;
  /** Null on a map that has not been saved: the server-side exports need an id. */
  versionId?: string | null;
}) {
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     `say` kept its name and its call sites; what went was this panel's own
     `note` state, its own timer ref and its own 6 seconds, one of the nine
     different lengths of time the product showed the same kind of sentence for.
     The strip keeps the quiet left-ruled look it already had. */
  const { setFlash, flashRegion } = useFlash('lg-flash--ruled');
  const [showBpmn, setShowBpmn] = useState(false);
  const say = (m: string) => setFlash(m);

  const withSvg = (fn: (text: string) => void) => {
    const svg = getSvg();
    if (!svg) { say('The diagram is not on the screen, so there is nothing to export yet.'); return; }
    fn(serialiseSvg(svg));
  };

  const base = fileBase(identity);

  return (
    <div className="lg-mt-3">
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
        <span className="lg-fs-sm lg-fw-700 lg-text-ink lg-mr-1">Export</span>

        <button className="lg-btn--sm" onClick={() => withSvg((text) => {
          if (!printMap(text, identity)) say('Your browser blocked the print window. Allow pop-ups for this site and try again.');
        })}>PDF</button>

        <button className="lg-btn--sm" onClick={() => withSvg((text) => {
          download(`${base}.svg`, text, 'image/svg+xml');
          say('Saved as an SVG: a drawing, not a picture, so it stays sharp at any size and can be edited in Visio, Illustrator or Inkscape.');
        })}>SVG</button>

        {versionId && (
          <>
            <button className="lg-btn--sm" onClick={() => void ensureDownloadTicket().then(() => {
              window.location.href = proc.versionXlsxUrl(versionId);
            })}>Excel</button>
            <button className="lg-btn--sm" onClick={() => setShowBpmn((x) => !x)} aria-expanded={showBpmn}>BPMN</button>
          </>
        )}
      </div>

      {/* BPMN gets a sentence before the download rather than after it.
          What it does not carry is the one thing somebody will otherwise
          discover by opening the file and finding an empty canvas. */}
      {showBpmn && versionId && (
        <div className="lg-mt-2 lg-p-3 lg-process-export__process-export-bar-box lg-process-export__div-i1">
          <Lead tone="plain" className="lg-process-export__lead-i2">
            BPMN 2.0 is the interchange format every serious modelling tool reads, so this is how a council takes
            its maps somewhere else. The file carries the lanes, the steps and the flow between them, with the
            approvals, the statutory basis and the timings kept as notes on each step.
            <br /><br />
            It does <b>not</b> carry the positions of the boxes. Those are worked out by this screen, and a second
            set invented for the file would be a second layout that disagrees with this one. Every modeller lays a
            diagram-less file out for you when you open it.
          </Lead>
          <button className="lg-btn lg-mt-3" onClick={() => void ensureDownloadTicket().then(() => { window.location.href = proc.versionBpmnUrl(versionId);
          })}>Download the BPMN file</button>
        </div>
      )}

      {flashRegion}
    </div>
  );
}
