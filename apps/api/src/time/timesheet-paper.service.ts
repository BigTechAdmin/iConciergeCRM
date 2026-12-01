import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as QRCode from 'qrcode';
import { TenantService } from '../database/tenant.service';
import { OcrService, imageKind, pdfImages } from '../common/ocr.service';
import { buildPdf, Block, Run } from '../common/pdf';
import { TimeService } from './time.service';

/* =============================================================================
 * PAPER TIMESHEETS (build 46, demo requirements P1 to P5).
 *
 *   P3  A printable timesheet for one person or a whole crew, blank or filled
 *       from what is already entered: every day of the period with start,
 *       finish, break, job or cost centre, work type, and plant with its hours
 *       or kilometres, then boxes for the employee's and supervisor's
 *       signatures. Each page carries a QR code, and the same sheet code is
 *       printed in large characters under it (LGTS-employee number-period start),
 *       which is what the scan reader matches a page by.
 *   P4  Scanned sheets come back as a PDF or images. Each page is read on the
 *       council's own server (common/ocr.service.ts), matched to the employee
 *       and period by its sheet code, and turned into draft cells. A cell the
 *       reader could not make sense of, or read with low confidence, is flagged.
 *       The officer checks the cells beside the image, ticks whether the
 *       supervisor signed, and files it: the timesheet gets the entries and the
 *       scan is filed on it.
 *   P5  The columns, title and footer of the printed sheet are configuration
 *       (Payroll, Timesheet settings), so a council's own layout needs no code.
 *       The same screen chooses whether sheets follow the pay group (one
 *       fortnightly sheet) and whether payroll verifies them after the manager.
 * ===========================================================================*/
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const LAYOUT_COLUMNS: Record<string, string> = {
  date: 'Date', start: 'Start', finish: 'Finish', break: 'Break (min)', job: 'Job or cost centre', workType: 'Work type', location: 'Location',
  plant: 'Plant', plantUnits: 'Plant hours or km', note: 'Note',
};
const DEFAULT_LAYOUT = { title: 'Timesheet', columns: ['date', 'start', 'finish', 'break', 'job', 'workType', 'plant', 'plantUnits'], footer: '', signatures: true };
const hhmm = (m: any) => (m == null ? '' : `${String(Math.floor(Number(m) / 60)).padStart(2, '0')}:${String(Number(m) % 60).padStart(2, '0')}`);
const run = (t: any, style?: 'bold'): Run[] => [{ text: String(t ?? ''), ...(style ? { style } : {}) }];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sheetCode(employeeNumber: string, periodStart: string) { return `LGTS-${String(employeeNumber).replace(/[^A-Za-z0-9]/g, '')}-${periodStart.replace(/-/g, '')}`; }

/** The draft cells of one page from what the reader saw. A row is a date
 *  (dd/mm or dd/mm/yyyy) followed by a start and a finish time, then perhaps a
 *  break in minutes and a job number. */
export function readCells(text: string, periodStart: string, periodDays: number, confidence: number) {
  const start = new Date(periodStart + 'T00:00:00Z');
  const year = start.getUTCFullYear();
  const rows: any[] = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const l = raw.replace(/\s+/g, ' ').trim();
    const m = l.match(/(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?\D+?(\d{1,2})[:.](\d{2})\D+?(\d{1,2})[:.](\d{2})(?:\D+?(\d{1,3}))?(?:\s+([A-Z]{0,4}-?\d{2,8}))?/i);
    if (!m) continue;
    const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : year;
    const date = `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    const s = Number(m[4]) * 60 + Number(m[5]); const f = Number(m[6]) * 60 + Number(m[7]);
    const brk = m[8] != null ? Number(m[8]) : 0;
    const d = new Date(date + 'T00:00:00Z');
    const inPeriod = !isNaN(d.getTime()) && d >= start && d.getTime() <= start.getTime() + (periodDays - 1) * 86400000;
    const flags: string[] = [];
    if (!inPeriod) flags.push('date');
    if (!(f > s) || s > 1440 || f > 1440) flags.push('finish');
    if (brk >= Math.max(1, f - s)) flags.push('break');
    if (confidence < 70) flags.push('confidence');
    rows.push({ workDate: date, startMin: s, endMin: f, breakMin: brk, job: m[9] || null, flags, lowConfidence: flags.length > 0 });
  }
  return rows;
}

@Injectable()
export class TimesheetPaperService {
  constructor(private readonly tenant: TenantService, private readonly ocr: OcrService, private readonly time: TimeService) {}

  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT timesheet_period AS "timesheetPeriod", verify_timesheets AS "verifyTimesheets", timesheet_layout AS layout FROM property.payroll_settings WHERE id=1`);
    const [k] = await this.tenant.query<any>(council, `SELECT k.final_position_id AS "verifierPositionId", p.title AS "verifierPosition" FROM property.approval_kind k LEFT JOIN property.position p ON p.id=k.final_position_id WHERE k.code='timesheet'`);
    return { timesheetPeriod: s?.timesheetPeriod || 'week', verifyTimesheets: !!k?.verifierPositionId, verifierPositionId: k?.verifierPositionId || null, verifierPosition: k?.verifierPosition || null,
      layout: { ...DEFAULT_LAYOUT, ...(s?.layout || {}) }, columns: LAYOUT_COLUMNS };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    if (dto?.timesheetPeriod != null && !['week', 'pay_group'].includes(dto.timesheetPeriod)) throw new BadRequestException('A timesheet covers a week, or the pay group\'s period.');
    let layout: any = null;
    if (dto?.layout) {
      const cols = (Array.isArray(dto.layout.columns) ? dto.layout.columns : []).filter((c: string) => c in LAYOUT_COLUMNS);
      if (!cols.includes('date')) throw new BadRequestException('The printed sheet always has the date column.');
      layout = { title: String(dto.layout.title || 'Timesheet').slice(0, 80), columns: cols.slice(0, 10), footer: String(dto.layout.footer || '').slice(0, 300), signatures: dto.layout.signatures !== false };
    }
    const verifier = dto?.verifyTimesheets === false ? null : dto?.verifierPositionId && UUID.test(dto.verifierPositionId) ? dto.verifierPositionId : undefined;
    if (dto?.verifyTimesheets === true && !verifier) throw new BadRequestException('Choose the payroll position that verifies timesheets.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.payroll_settings SET timesheet_period=COALESCE($1, timesheet_period), timesheet_layout=COALESCE($2::jsonb, timesheet_layout),
                       verify_timesheets=COALESCE($3, verify_timesheets), updated_at=now() WHERE id=1`,
        [dto?.timesheetPeriod ?? null, layout ? JSON.stringify(layout) : null, typeof dto?.verifyTimesheets === 'boolean' ? dto.verifyTimesheets : null]);
      if (verifier !== undefined) await c.query(`UPDATE property.approval_kind SET final_position_id=$1, final_label=COALESCE(final_label, 'Payroll verification'), updated_at=now(), updated_by=$2 WHERE code='timesheet'`, [verifier, user]);
    });
    return this.settings(council);
  }

  /** P3: the sheet for each person (a crew is several), blank or filled in. */
  async print(council: string, dto: any) {
    const ids: string[] = (Array.isArray(dto?.employeeIds) ? dto.employeeIds : [dto?.employeeId]).filter((x: any) => UUID.test(String(x || '')));
    if (!ids.length) throw new BadRequestException('Choose the employee, or the crew, to print for.');
    if (ids.length > 60) throw new BadRequestException('Print up to 60 sheets at a time.');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(dto?.date || '') ? dto.date : new Date().toISOString().slice(0, 10);
    const cfg = await this.settings(council);
    const L = cfg.layout;
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council ORDER BY created_at LIMIT 1`).catch(() => [] as any[]);
    const blocks: Block[] = [];
    let first = true;
    for (const id of ids) {
      const [e] = await this.tenant.query<any>(council,
        `SELECT e.id, e.employee_number, NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS name, p.title AS position, pg.name AS pay_group
           FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id LEFT JOIN property.pay_group pg ON pg.id=e.pay_group_id WHERE e.id=$1`, [id]);
      if (!e) continue;
      const per = await this.tenant.withUser(council, null, (c) => this.time.periodFor(c, id, this.weekEnd(date)));
      const entries = dto?.prefilled === false ? [] : await this.tenant.query<any>(council,
        `SELECT en.work_date::text AS d, en.start_min, en.end_min, en.break_min, en.work_type, en.location, en.note, COALESCE(j.job_number, en.cost_centre_code) AS job,
                (SELECT string_agg(pl.plant_number, ', ') FROM property.timesheet_cost tc JOIN property.plant pl ON pl.id=tc.plant_id WHERE tc.timesheet_entry_id=en.id) AS plant,
                (SELECT string_agg(tc.plant_units::text || CASE WHEN property.plant_basis_on(tc.plant_id, en.work_date)='kilometres' THEN ' km' ELSE ' h' END, ', ') FROM property.timesheet_cost tc WHERE tc.timesheet_entry_id=en.id AND tc.plant_id IS NOT NULL) AS plant_units
           FROM property.timesheet t JOIN property.timesheet_entry en ON en.timesheet_id=t.id LEFT JOIN property.job j ON j.id=en.job_id
          WHERE t.employee_id=$1 AND en.work_date BETWEEN $2::date AND $3::date ORDER BY en.work_date, en.start_min`, [id, per.start, per.end]);
      const code = sheetCode(e.employee_number || e.id.slice(0, 8), per.start);
      const qr: Buffer = await (QRCode as any).toBuffer(`${code}|${e.id}|${per.start}|${per.end}`, { type: 'png', margin: 1, width: 132 });
      if (!first) blocks.push({ kind: 'pagebreak' });
      first = false;
      blocks.push({ kind: 'table', rows: [
        [run('Employee', 'bold'), run(`${e.name || ''} (${e.employee_number || ''})`), run('Period', 'bold'), run(`${per.start} to ${per.end}`)],
        [run('Position', 'bold'), run(e.position || ''), run('Pay group', 'bold'), run(e.pay_group || '')],
      ] });
      blocks.push({ kind: 'image', png: qr, widthPt: 72 });
      blocks.push({ kind: 'para', runs: run(`Sheet code ${code}`, 'bold') });
      const head = L.columns.map((c: string) => LAYOUT_COLUMNS[c]);
      const rows: Run[][][] = [];
      for (let i = 0; i < per.days; i++) {
        const d = new Date(new Date(per.start + 'T00:00:00Z').getTime() + i * 86400000);
        const iso = d.toISOString().slice(0, 10);
        const day = entries.filter((x: any) => x.d === iso);
        const lines = day.length ? day : [null];
        for (const x of lines) {
          rows.push(L.columns.map((c: string) => {
            if (c === 'date') return run(`${DAY[d.getUTCDay()]} ${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`);
            if (!x) return run('');
            return run(({ start: hhmm(x.start_min), finish: hhmm(x.end_min), break: x.break_min ?? '', job: x.job || '', workType: x.work_type || '', location: x.location || '', plant: x.plant || '', plantUnits: x.plant_units || '', note: x.note || '' } as any)[c] ?? '');
          }));
        }
      }
      blocks.push({ kind: 'table', head, rows });
      if (L.signatures) {
        blocks.push({ kind: 'spacer', height: 10 });
        blocks.push({ kind: 'table', rows: [
          [run('Employee signature', 'bold'), run('____________________________'), run('Date', 'bold'), run('______________')],
          [run('Supervisor signature', 'bold'), run('____________________________'), run('Date', 'bold'), run('______________')],
        ] });
      }
      if (L.footer) blocks.push({ kind: 'para', runs: run(L.footer) });
    }
    if (!blocks.length) throw new NotFoundException('None of those employees were found.');
    return { pdf: buildPdf(blocks, { title: L.title || 'Timesheet', masthead: cn?.name || null, footer: 'Return the signed sheet to payroll. The sheet code matches the scan to the right person and period.' }), sheets: ids.length };
  }

  private weekEnd(date: string) { const d = new Date(date + 'T00:00:00Z'); return new Date(d.getTime() + ((7 - d.getUTCDay()) % 7) * 86400000).toISOString().slice(0, 10); }

  /** P4: a scanned file in; each page read, matched and turned into draft cells. */
  async scan(council: string, user: string | null, dto: any) {
    const buf = Buffer.from(String(dto?.dataBase64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (!buf.length) throw new BadRequestException('Choose the scanned timesheet (a PDF or an image).');
    const kind = imageKind(buf);
    if (!kind) throw new BadRequestException('Only a PDF or an image (PNG, JPEG, BMP or WebP) can be read.');
    const pages: Buffer[] = kind === 'pdf' ? pdfImages(buf, 20) : [buf];
    if (!pages.length) throw new BadRequestException('No page images were found in that PDF. Scan it as images, or as a PDF of scanned pages.');
    const [batch] = await this.tenant.query<any>(council, `SELECT gen_random_uuid() AS id`);
    const out: any[] = [];
    let n = 0;
    for (const page of pages) {
      n++;
      let text = '', confidence = 0;
      try { const r = await this.ocr.read(page); text = r.text; confidence = r.confidence; } catch (e: any) { text = ''; confidence = 0; }
      const m = text.replace(/\s+/g, '').match(/LGTS-?([A-Za-z0-9]+?)-?(\d{8})/i);
      let emp: any = null, periodStart: string | null = null;
      if (m) {
        periodStart = `${m[2].slice(0, 4)}-${m[2].slice(4, 6)}-${m[2].slice(6, 8)}`;
        [emp] = await this.tenant.query<any>(council, `SELECT id FROM property.employee WHERE regexp_replace(employee_number,'[^A-Za-z0-9]','','g')=$1 LIMIT 1`, [m[1]]);
      }
      if (!emp && dto?.employeeId && UUID.test(dto.employeeId)) emp = { id: dto.employeeId };
      let days = 7;
      if (emp && periodStart) { const per = await this.tenant.withUser(council, null, (c) => this.time.periodFor(c, emp.id, periodStart!)); periodStart = per.start; days = per.days; }
      const cells = periodStart ? readCells(text, periodStart, days, confidence) : [];
      const [row] = await this.tenant.query<any>(council,
        `INSERT INTO property.timesheet_scan (batch, page_no, file_name, mime, content, employee_id, period_start, matched_by, ocr_text, confidence, cells, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) RETURNING id`,
        [batch.id, n, String(dto?.fileName || 'scan').slice(0, 200), kind === 'pdf' ? 'image/jpeg' : `image/${kind}`, page, emp?.id || null, periodStart,
         m ? 'sheet code' : emp ? 'chosen' : null, text.slice(0, 20000), Math.round(confidence), JSON.stringify(cells), emp && periodStart ? 'read' : 'unmatched', user]);
      out.push({ id: row.id, page: n, matched: !!(emp && periodStart), employeeId: emp?.id || null, periodStart, cells: cells.length, flagged: cells.filter((c: any) => c.lowConfidence).length, confidence: Math.round(confidence) });
    }
    return { batch: batch.id, pages: out };
  }

  scans(council: string, status?: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.batch, s.page_no AS "page", s.file_name AS "fileName", s.status, s.period_start::text AS "periodStart", s.confidence, s.matched_by AS "matchedBy",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS employee, e.employee_number AS "employeeNumber", s.timesheet_id AS "timesheetId",
              jsonb_array_length(s.cells) AS cells, (SELECT count(*)::int FROM jsonb_array_elements(s.cells) x WHERE (x->>'lowConfidence')::boolean) AS flagged, s.created_at AS "createdAt"
         FROM property.timesheet_scan s LEFT JOIN property.employee e ON e.id=s.employee_id
        WHERE ($1::text IS NULL OR s.status=$1) ORDER BY s.created_at DESC, s.page_no LIMIT 300`, [status || null]);
  }

  async scanDetail(council: string, id: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.id, s.status, s.employee_id AS "employeeId", s.period_start::text AS "periodStart", s.cells, s.confidence, s.supervisor_signed AS "supervisorSigned", s.timesheet_id AS "timesheetId",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS employee
         FROM property.timesheet_scan s LEFT JOIN property.employee e ON e.id=s.employee_id WHERE s.id=$1`, [id]);
    if (!s) throw new NotFoundException('That scanned page is not here.');
    return s;
  }
  async scanImage(council: string, id: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT mime, content FROM property.timesheet_scan WHERE id=$1`, [id]);
    if (!s) throw new NotFoundException('That scanned page is not here.');
    return { mime: s.mime || 'image/jpeg', data: Buffer.from(s.content) };
  }

  /** P4: the checked cells become the timesheet's entries, and the scan is filed on it. */
  async file(council: string, user: string | null, id: string, dto: any) {
    const s = await this.scanDetail(council, id);
    const employeeId = dto?.employeeId && UUID.test(dto.employeeId) ? dto.employeeId : s.employeeId;
    const periodStart = /^\d{4}-\d{2}-\d{2}$/.test(dto?.periodStart || '') ? dto.periodStart : s.periodStart;
    if (!employeeId || !periodStart) throw new BadRequestException('Choose the employee and the period this page is for.');
    const cells: any[] = Array.isArray(dto?.cells) ? dto.cells : s.cells || [];
    const per = await this.tenant.withUser(council, null, (c) => this.time.periodFor(c, employeeId, periodStart));
    const created = await this.time.create(council, user, { employeeId, weekEnding: per.end });
    const tsId = created.id;
    const added: string[] = []; const skipped: any[] = [];
    for (const c of cells) {
      if (!c?.workDate || c.startMin == null || c.endMin == null) continue;
      try { await this.time.saveEntry(council, user, tsId, { workDate: c.workDate, startMin: Number(c.startMin), endMin: Number(c.endMin), breakMin: Number(c.breakMin || 0), costCentreCode: c.job || null, note: 'From a scanned timesheet' }); added.push(c.workDate); }
      catch (e: any) { skipped.push({ date: c.workDate, why: String(e?.message || e) }); }
    }
    const img = await this.scanImage(council, id);
    await this.time.addDocument(council, user, tsId, { docType: 'other', filename: `Scanned timesheet page ${id.slice(0, 8)}.${img.mime.includes('png') ? 'png' : 'jpg'}`, contentType: img.mime, dataBase64: img.data.toString('base64') }).catch(() => undefined);
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.timesheet SET captured_from='scan', supervisor_signed=$2, updated_at=now() WHERE id=$1`, [tsId, dto?.supervisorSigned === true]);
      await c.query(`UPDATE property.timesheet_scan SET status='filed', timesheet_id=$2, employee_id=$3, period_start=$4, cells=$5::jsonb, supervisor_signed=$6, updated_at=now() WHERE id=$1`,
        [id, tsId, employeeId, per.start, JSON.stringify(cells), dto?.supervisorSigned === true]);
    });
    return { timesheetId: tsId, added: added.length, skipped, supervisorSigned: dto?.supervisorSigned === true };
  }
}
