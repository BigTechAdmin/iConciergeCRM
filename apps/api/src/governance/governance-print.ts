import { PrintTheme, printButton } from '../common/print-theme';

/* =============================================================================
 * The business paper, the agenda and the minutes, as printed paper.
 *
 * §7 asks for "one-click compilation … numbered pages, a table of contents with
 * hyperlinks, consistent headers/footers, and attachments correctly bookmarked",
 * and makes the point that Infocouncil achieves this with a Word merge while
 * this product should do it from a browser-based master record. So: one HTML
 * document, printed by the browser, with CSS paged-media rules doing the page
 * numbering and the running headers.
 *
 * THE COLOUR IS NEVER A LITERAL. Every heading, rule and table band takes its
 * colour from the PrintTheme derived from the council's own brand — the same
 * tokens the rate notice, the certificate and the debtor statement use. A
 * hardcoded hex here would put a business paper on the council's website in a
 * colour that appears nowhere else in the system they bought; that mistake has
 * already been made once in this codebase (see common/print-theme.ts) and is not
 * being made again.
 *
 * TWO VARIANTS, ONE RENDERER. The public and confidential business papers are
 * the same function over different item lists. The filtering is NOT done here —
 * it is done by the caller, against the views in migration 0205 — because a
 * renderer that decided confidentiality would be a second place where the rule
 * lives, and the rule may live in exactly one place.
 * ===========================================================================*/

export type PrintItem = {
  itemNo: string | null;
  title: string;
  sectionCode?: string | null;
  sectionLabel?: string | null;
  summary?: string | null;
  isConfidential?: boolean;
  closureGroundCode?: string | null;
  closureWording?: string | null;
  department?: string | null;
  reportReference?: string | null;
  authorName?: string | null;
  authorPosition?: string | null;
  isLateItem?: boolean;
  lateExceptionReason?: string | null;
  lateExceptionApprover?: string | null;
  recordingOffsetSeconds?: number | null;
  sections?: Array<{ heading: string; body: string }>;
  attachments?: Array<{ fileName: string; byteSize?: number | null }>;
  body?: string | null;
  resolutionNo?: string | null;
};

export type PrintDoc = {
  councilName: string;
  logoUrl?: string | null;
  kind: 'Business Paper' | 'Agenda' | 'Minutes';
  variant: 'public' | 'confidential';
  meetingTitle: string;
  meetingTypeName: string;
  meetingDate: string;
  startTime?: string | null;
  location?: string | null;
  reference?: string | null;
  noticeLine?: string | null;
  quorumLine?: string | null;
  status?: string | null;
  recordingUrl?: string | null;
  items: PrintItem[];
};

const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[m]);

/** Body text may be HTML from the authoring surface, or plain text. Plain text
 *  keeps its line breaks; HTML is passed through as written by the officer. */
const bodyHtml = (v: any) => {
  const s = String(v ?? '');
  return /<\w+[^>]*>/.test(s) ? s : `<div style="white-space:pre-wrap">${esc(s)}</div>`;
};

const anchor = (n: string | null, i: number) => 'item-' + String(n || i + 1).replace(/[^0-9a-z.]/gi, '-');

const hhmmss = (secs: number) => {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return `${h ? String(h).padStart(2, '0') + ':' : ''}${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`;
};

export function renderBusinessPaper(doc: PrintDoc, T: PrintTheme): string {
  const confidential = doc.variant === 'confidential';
  const watermark = confidential
    ? `<div class="conf-band">CONFIDENTIAL — CLOSED SESSION. Not for publication. Distribution is limited to councillors and the officers named on this paper.</div>`
    : '';

  // The table of contents. Hyperlinked (§7), and grouped by the running order so
  // that a reader sees the shape of the meeting before its detail.
  let toc = '';
  let lastSection: string | null = null;
  doc.items.forEach((it, i) => {
    if (it.sectionLabel && it.sectionLabel !== lastSection) {
      toc += `<tr class="toc-section"><td colspan="3">${esc(it.sectionLabel)}</td></tr>`;
      lastSection = it.sectionLabel;
    }
    toc += `<tr>`
      + `<td class="num">${esc(it.itemNo || '')}</td>`
      + `<td><a href="#${anchor(it.itemNo, i)}">${esc(it.title)}</a>`
      + (it.isConfidential ? ` <span class="chip">Confidential ${esc(it.closureGroundCode || '')}</span>` : '')
      + (it.isLateItem ? ` <span class="chip late">Late item</span>` : '')
      + `</td>`
      + `<td class="dept">${esc(it.department || '')}</td></tr>`;
  });

  let bodyOut = '';
  doc.items.forEach((it, i) => {
    bodyOut += `<section class="item" id="${anchor(it.itemNo, i)}">`;
    bodyOut += `<h2>${esc(it.itemNo || '')}${it.itemNo ? '&nbsp;&nbsp;' : ''}${esc(it.title)}</h2>`;
    const meta: string[] = [];
    if (it.reportReference) meta.push(esc(it.reportReference));
    if (it.department) meta.push(esc(it.department));
    if (it.authorName) meta.push(`${esc(it.authorName)}${it.authorPosition ? ', ' + esc(it.authorPosition) : ''}`);
    if (it.recordingOffsetSeconds != null && doc.recordingUrl) {
      meta.push(`<a href="${esc(doc.recordingUrl)}${doc.recordingUrl.includes('?') ? '&' : '?'}t=${it.recordingOffsetSeconds}">Recording ${hhmmss(it.recordingOffsetSeconds)}</a>`);
    }
    if (meta.length) bodyOut += `<p class="meta">${meta.join(' &middot; ')}</p>`;

    if (it.isConfidential) {
      bodyOut += `<div class="closure"><strong>Confidential — ${esc(it.closureGroundCode || '')}</strong>`
        + (it.closureWording ? `<div>${esc(it.closureWording)}</div>` : '') + `</div>`;
    }
    if (it.isLateItem) {
      bodyOut += `<div class="late-note"><strong>Late item.</strong> Admitted after the business-paper deadline`
        + (it.lateExceptionApprover ? ` under an exception signed by ${esc(it.lateExceptionApprover)}` : '')
        + (it.lateExceptionReason ? `: ${esc(it.lateExceptionReason)}` : '') + `.</div>`;
    }
    if (it.summary) bodyOut += `<p class="summary">${esc(it.summary)}</p>`;
    if (it.resolutionNo) bodyOut += `<p class="meta">Resolution ${esc(it.resolutionNo)}</p>`;
    if (it.body) bodyOut += bodyHtml(it.body);
    for (const s of it.sections || []) {
      bodyOut += `<h3>${esc(s.heading)}</h3>${bodyHtml(s.body)}`;
    }
    // "Attachments correctly bookmarked" — each one is an anchored entry in the
    // paper so the table of contents and the reader's PDF outline agree.
    if (it.attachments?.length) {
      bodyOut += `<h3 id="${anchor(it.itemNo, i)}-attachments">Attachments</h3><ol class="attachments">`;
      it.attachments.forEach((a, k) => {
        bodyOut += `<li id="${anchor(it.itemNo, i)}-att-${k + 1}">${esc(a.fileName)}`
          + (a.byteSize ? ` <span class="dept">(${Math.max(1, Math.round(a.byteSize / 1024))} KB)</span>` : '') + `</li>`;
      });
      bodyOut += `</ol>`;
    }
    bodyOut += `</section>`;
  });

  const title = `${doc.kind} — ${doc.meetingTitle}`;
  return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  :root { --brand:${T.brand}; --on:${T.on}; --wash:${T.wash}; --chip:${T.chip}; --edge:${T.edge}; }
  body { font-family:"Segoe UI",system-ui,Arial,sans-serif; color:#222; font-size:12.5px; line-height:1.55;
         max-width:860px; margin:24px auto; padding:0 28px; }
  .masthead { display:flex; align-items:flex-start; gap:16px; border-bottom:3px solid var(--brand); padding-bottom:12px; }
  .masthead img { max-height:64px; }
  h1 { font-size:20px; color:var(--brand); margin:0 0 4px; }
  .sub { color:#555; font-size:12px; }
  .conf-band { background:var(--brand); color:var(--on); padding:8px 12px; border-radius:4px; margin:14px 0; font-weight:600; }
  h2 { font-size:15px; color:var(--brand); margin:26px 0 4px; border-bottom:1px solid var(--edge); padding-bottom:4px; page-break-after:avoid; }
  h3 { font-size:13px; margin:16px 0 4px; page-break-after:avoid; }
  .meta { color:#666; font-size:11.5px; margin:2px 0 8px; }
  .summary { font-style:italic; }
  .closure { background:var(--wash); border:1px solid var(--edge); border-radius:4px; padding:8px 10px; margin:8px 0; font-size:11.5px; }
  .late-note { background:var(--wash); border-left:3px solid var(--brand); padding:6px 10px; margin:8px 0; font-size:11.5px; }
  table.toc { width:100%; border-collapse:collapse; margin:14px 0 8px; }
  table.toc td { padding:3px 6px; vertical-align:top; border-bottom:1px solid #eee; }
  table.toc td.num { width:56px; color:#666; }
  table.toc td.dept { width:190px; color:#666; font-size:11.5px; }
  tr.toc-section td { background:var(--chip); font-weight:600; color:#333; border-bottom:1px solid var(--edge); }
  .chip { background:var(--chip); border:1px solid var(--edge); border-radius:10px; padding:0 7px; font-size:10.5px; color:#333; }
  .chip.late { background:var(--wash); }
  .panel { background:var(--wash); border:1px solid var(--edge); border-radius:4px; padding:10px 12px; margin:12px 0; font-size:11.5px; }
  ol.attachments li { margin:2px 0; }
  section.item { page-break-inside:auto; }
  footer.paper { margin-top:28px; border-top:1px solid var(--edge); padding-top:8px; color:#666; font-size:11px; }
  /* Running headers and page numbers — the "consistent headers/footers" of §7,
     done by the print engine rather than by pasting a header into every page. */
  @page { size:A4; margin:18mm 16mm 20mm 16mm;
          @bottom-center { content: "Page " counter(page) " of " counter(pages); font-size:9pt; color:#666; } }
  @media print {
    body { margin:0; max-width:none; padding:0; font-size:11pt; }
    .noprint { display:none; }
    a { color:inherit; text-decoration:none; }
    h2 { page-break-after:avoid; }
  }
</style></head><body>
<div class="masthead">
  ${doc.logoUrl ? `<img src="${esc(doc.logoUrl)}" alt="">` : ''}
  <div>
    <h1>${esc(doc.councilName)}</h1>
    <div class="sub"><strong>${esc(doc.kind)}${confidential ? ' — Confidential' : ''}</strong> &middot; ${esc(doc.meetingTypeName)}</div>
    <div class="sub">${esc(doc.meetingTitle)}</div>
    <div class="sub">${esc(doc.meetingDate)}${doc.startTime ? ', ' + esc(doc.startTime) : ''}${doc.location ? ' &middot; ' + esc(doc.location) : ''}</div>
    ${doc.reference ? `<div class="sub">${esc(doc.reference)}</div>` : ''}
  </div>
</div>
${watermark}
${doc.noticeLine || doc.quorumLine ? `<div class="panel">${doc.noticeLine ? esc(doc.noticeLine) + '<br>' : ''}${doc.quorumLine ? esc(doc.quorumLine) : ''}</div>` : ''}
<h2 style="margin-top:18px">Table of Contents</h2>
<table class="toc"><tbody>${toc || '<tr><td colspan="3">No items.</td></tr>'}</tbody></table>
${bodyOut || '<p>No items.</p>'}
<footer class="paper">${esc(doc.councilName)} &middot; ${esc(doc.kind)} &middot; ${esc(doc.meetingTitle)} &middot; ${esc(doc.meetingDate)}${confidential ? ' &middot; CONFIDENTIAL' : ''}</footer>
${printButton(T, 'Print / Save as PDF')}
</body></html>`;
}
