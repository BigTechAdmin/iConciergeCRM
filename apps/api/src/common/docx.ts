import { zip } from './xlsx';
import { currentMarking, markingHex } from './marking';

/* =============================================================================
 * A WORD (.docx) DOCUMENT OF A LIST OR REPORT (build 33, CRM compliance pack
 * item 17).
 *
 * The same zip writer the Excel export uses (common/xlsx.ts), so there is one
 * piece of code that writes Office packages, and no new dependency. The
 * document holds the council's masthead, the title, the filters that were
 * applied, the date and the table, with a repeating heading row so a long list
 * still reads on page two. A table wider than five columns is laid out on a
 * landscape page.
 * ===========================================================================*/
export const DOCX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export type DocxTable = { head: string[]; rows: Array<Array<string | number | null>>; align?: Array<'left' | 'right'> };
export type DocxInput = { masthead?: string; title: string; lines?: string[]; table?: DocxTable; emptyText?: string };

const esc = (v: any) => String(v ?? '')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function run(text: string, opts: { bold?: boolean; size?: number; colour?: string; italic?: boolean } = {}) {
  const pr = [opts.bold ? '<w:b/>' : '', opts.italic ? '<w:i/>' : '', opts.colour ? `<w:color w:val="${opts.colour}"/>` : '', opts.size ? `<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>` : ''].join('');
  const parts = String(text ?? '').split('\n');
  return parts.map((p, i) => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(p)}</w:t></w:r>`).join('');
}
function para(text: string, opts: { bold?: boolean; size?: number; colour?: string; italic?: boolean; after?: number; align?: 'left' | 'right' } = {}) {
  const ppr = `<w:pPr><w:spacing w:before="0" w:after="${opts.after ?? 120}"/>${opts.align === 'right' ? '<w:jc w:val="right"/>' : ''}</w:pPr>`;
  return `<w:p>${ppr}${run(text, opts)}</w:p>`;
}

export function buildDocx(input: DocxInput): Buffer {
  const t = input.table;
  const landscape = !!t && t.head.length > 5;
  const pageW = landscape ? 16838 : 11906, pageH = landscape ? 11906 : 16838, margin = 1134;
  const usable = pageW - margin * 2;
  let body = '';
  if (input.masthead) body += para(input.masthead, { bold: true, size: 28, colour: '1F4D78', after: 60 });
  body += para(input.title, { bold: true, size: 32, after: 120 });
  for (const l of input.lines || []) body += para(l, { size: 18, colour: '555555', italic: true, after: 60 });
  body += para('', { after: 60 });
  if (t && t.rows.length) {
    const n = Math.max(1, t.head.length);
    /* Each column as wide as what is in it, within the page. */
    const weights = t.head.map((h, i) => Math.min(40, Math.max(6, String(h).length, ...t.rows.slice(0, 300).map((r) => String(r[i] ?? '').length))));
    const sum = weights.reduce((a, b) => a + b, 0) || n;
    const widths = weights.map((w) => Math.max(600, Math.floor((usable * w) / sum)));
    const cell = (text: any, i: number, head: boolean) => {
      const right = !head && t.align?.[i] === 'right';
      return `<w:tc><w:tcPr><w:tcW w:w="${widths[i]}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="2A878E"/>' : ''}</w:tcPr>`
        + `<w:p><w:pPr><w:spacing w:before="20" w:after="20"/>${right ? '<w:jc w:val="right"/>' : ''}</w:pPr>${run(text == null ? '' : String(text), head ? { bold: true, size: 17, colour: 'FFFFFF' } : { size: 17 })}</w:p></w:tc>`;
    };
    const border = (k: string) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
    body += `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders>`
      + `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>`
      + `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`
      + `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${t.head.map((h, i) => cell(h, i, true)).join('')}</w:tr>`
      + t.rows.map((r) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${t.head.map((_, i) => cell(r[i], i, false)).join('')}</w:tr>`).join('')
      + `</w:tbl>`;
  } else {
    body += para(input.emptyText || 'There are no rows.', { size: 20 });
  }
  /* Build 34 (item 26): the council's security classification in the page header and footer. */
  const marking = currentMarking();
  const hf = (tag: 'hdr' | 'ftr') => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0"/></w:pPr>${marking ? run(marking.label.slice(0, 80), { bold: true, size: 20, colour: markingHex(marking) }) : ''}</w:p></w:${tag}>`;
  const sect = `<w:sectPr>${marking ? '<w:headerReference w:type="default" r:id="rId2"/><w:footerReference w:type="default" r:id="rId3"/>' : ''}<w:pgSz w:w="${pageW}" w:h="${pageH}"${landscape ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}${sect}</w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:lang w:val="en-AU"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${marking ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ''}</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${marking ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : ''}</Relationships>`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(input.title)}</dc:title><dc:creator>${esc(input.masthead || '')}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>`;
  return zip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rels, 'utf8') },
    { name: 'docProps/core.xml', data: Buffer.from(core, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(document, 'utf8') },
    { name: 'word/styles.xml', data: Buffer.from(styles, 'utf8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(docRels, 'utf8') },
    ...(marking ? [{ name: 'word/header1.xml', data: Buffer.from(hf('hdr'), 'utf8') }, { name: 'word/footer1.xml', data: Buffer.from(hf('ftr'), 'utf8') }] : []),
  ]);
}
