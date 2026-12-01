/* =============================================================================
 * THE DISPOSAL CERTIFICATE — what a council files, and what answers a GIPA
 * application for a record that no longer exists.
 *
 * WHY THIS IS A DOCUMENT AND NOT A SCREEN
 * -----------------------------------------------------------------------------
 * After a destruction the bytes are gone and the description is gone. What has
 * to remain is the proof that the destruction was lawful — what was destroyed,
 * under which authority and class, who authorised it and when. `disposal.item`
 * holds that; this renders it into the two forms a council actually uses:
 *
 *   • CSV, because it goes into the council's own records system as evidence and
 *     because a spreadsheet is the only interchange format every council has;
 *   • printable HTML, because a destruction certificate is signed and filed, and
 *     because a person answering a GIPA application needs a page they can attach
 *     to a letter.
 *
 * IT LISTS THE SKIPPED AND THE FAILED TOO. A certificate that showed only the
 * successes would let a council believe a run destroyed a corpus it did not, and
 * the held items are the ones somebody has to come back to when the hold lifts.
 * "Nothing happened to this and here is why" is part of the evidence.
 *
 * THE TITLES ARE IN IT ON PURPOSE. A title carries a property address by design
 * — that is what makes it a usable record — and a register that cannot say WHAT
 * was destroyed does not discharge the obligation it exists for. The certificate
 * is therefore itself a record with a permanent retention, and it says so on its
 * own face rather than leaving somebody to work that out.
 * ===========================================================================*/

const cell = (v: any) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /["\n\r,]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

const esc = (v: any) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const day = (v: any) => (v ? new Date(v).toISOString().slice(0, 10) : '');
const stamp = (v: any) => (v ? new Date(v).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '');

const OUTCOME_LABEL: Record<string, string> = {
  destroyed: 'Destroyed',
  skipped_hold: 'Not destroyed — held',
  skipped_changed: 'Not destroyed — changed since authorisation',
  failed: 'Not destroyed — failed',
  retained: 'Retained',
  transferred: 'Transferred',
};

export interface CertificateRun {
  reference: string; state: string; scopeNote: string | null;
  proposedByName: string | null; proposedAt: any;
  authorisedByName: string | null; authorisedAt: any;
  executedAt: any;
  itemCount: number; destroyedCount: number; heldCount: number; failedCount: number;
}

export interface CertificateItem {
  title: string | null; registerCode: string | null; container: string | null;
  documentDate: any; authorityNumber: string | null; classNo: string | null;
  classDescription: string | null; disposalAction: string | null; dueOn: any;
  byteSize: number | null; checksum: string | null;
  outcome: string | null; outcomeDetail: string | null; executedAt: any;
}

const HEADER = [
  'Run', 'Item', 'Title at disposal', 'Register', 'Container', 'Document date',
  'Authority', 'Class', 'Class description', 'Disposal action', 'Due on',
  'Bytes', 'SHA-256', 'Outcome', 'Detail', 'Actioned at',
];

export function certificateCsv(run: CertificateRun, items: CertificateItem[]): string {
  const lines = [HEADER.join(',')];
  items.forEach((i, n) => {
    lines.push([
      run.reference, n + 1, i.title, i.registerCode, i.container, day(i.documentDate),
      i.authorityNumber, i.classNo, i.classDescription, i.disposalAction, day(i.dueOn),
      i.byteSize ?? '', i.checksum ?? '',
      OUTCOME_LABEL[i.outcome || ''] || i.outcome || 'Not actioned', i.outcomeDetail, stamp(i.executedAt),
    ].map(cell).join(','));
  });
  return lines.join('\n') + '\n';
}

export function certificateHtml(run: CertificateRun, items: CertificateItem[], councilName: string): string {
  const rows = items.map((i, n) => `
      <tr class="${esc(i.outcome || 'pending')}">
        <td class="n">${n + 1}</td>
        <td>${esc(i.title || '(no title recorded)')}</td>
        <td>${esc(i.registerCode || '')}<br><span class="mut">${esc(i.container || '')}</span></td>
        <td>${esc(i.authorityNumber || '')} ${esc(i.classNo || '')}<br><span class="mut">${esc(i.classDescription || '')}</span></td>
        <td>${esc(day(i.dueOn))}</td>
        <td>${i.byteSize ? esc(Number(i.byteSize).toLocaleString('en-AU')) : ''}</td>
        <td class="sum">${esc(i.checksum || '')}</td>
        <td><b>${esc(OUTCOME_LABEL[i.outcome || ''] || 'Not actioned')}</b><br><span class="mut">${esc(i.outcomeDetail || '')}</span></td>
      </tr>`).join('');

  return `<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8">
<title>Disposal certificate ${esc(run.reference)}</title>
<style>
  body { font: 13px/1.45 "Segoe UI", Arial, sans-serif; color: #1b1d21; margin: 24px; }
  h1 { font-size: 20px; margin: 0 0 2px; }
  h2 { font-size: 13px; margin: 22px 0 6px; text-transform: uppercase; letter-spacing: .05em; color: #55585f; }
  .sub { color: #55585f; margin-bottom: 18px; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; }
  th, td { border: 1px solid #d9dbe0; padding: 5px 7px; text-align: left; vertical-align: top; }
  th { background: #f4f5f7; font-weight: 700; }
  td.n { text-align: right; width: 34px; color: #55585f; }
  td.sum { font-family: Consolas, monospace; font-size: 10px; word-break: break-all; max-width: 150px; }
  .mut { color: #6b6f77; }
  .facts { border-collapse: collapse; }
  .facts td { border: 0; padding: 2px 18px 2px 0; }
  .facts td:first-child { color: #55585f; }
  tr.skipped_hold td { background: #fdf6e8; }
  tr.failed td { background: #fdecea; }
  .note { margin-top: 20px; padding: 10px 12px; border: 1px solid #d9dbe0; background: #fafbfc; }
  @media print { body { margin: 0; } .note { break-inside: avoid; } }
</style></head>
<body>
  <h1>Certificate of disposal — ${esc(run.reference)}</h1>
  <div class="sub">${esc(councilName)}</div>

  <table class="facts">
    <tr><td>Scope</td><td>${esc(run.scopeNote || '—')}</td></tr>
    <tr><td>Proposed by</td><td>${esc(run.proposedByName || '—')} on ${esc(stamp(run.proposedAt) || '—')}</td></tr>
    <tr><td>Authorised by</td><td><b>${esc(run.authorisedByName || '—')}</b> on ${esc(stamp(run.authorisedAt) || '—')}</td></tr>
    <tr><td>Executed</td><td>${esc(stamp(run.executedAt) || 'not executed')}</td></tr>
    <tr><td>Records</td><td>${run.itemCount} listed — <b>${run.destroyedCount} destroyed</b>,
        ${run.heldCount} held, ${run.failedCount} failed</td></tr>
  </table>

  <h2>The records</h2>
  <table>
    <thead><tr>
      <th></th><th>Title at disposal</th><th>Register / container</th><th>Authority and class</th>
      <th>Due</th><th>Bytes</th><th>SHA-256</th><th>Outcome</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="note">
    <b>What this document is.</b> It is the evidence that the destructions listed above were lawful: what was
    destroyed, under which retention and disposal authority and class, who authorised it and when. The records
    themselves no longer exist and cannot be produced — this certificate is the answer to an access application
    for any of them.<br><br>
    <b>Keep it permanently.</b> This certificate is itself a record of the council and should be sentenced as one.
    It carries document titles, which identify property addresses and people, because a register that cannot say
    what was destroyed does not discharge the obligation it exists for.<br><br>
    Rows shaded amber were <b>not</b> destroyed because a hold was in force over them; they remain in the system and
    fall due again when the hold is released. Rows shaded red failed and can be retried under the same authorisation.
  </div>
</body></html>`;
}
