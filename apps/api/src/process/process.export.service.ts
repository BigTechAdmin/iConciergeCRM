import { Injectable } from '@nestjs/common';
import { ProcessService } from './process.service';
import { buildXlsx, type Sheet } from '../common/xlsx';
import { csvCell } from '../migration/csv';

/* =============================================================================
 * GETTING A PROCESS MAP OUT OF LGERP.
 *
 * ===================== WHAT AN EXPORT IS ACTUALLY FOR ========================
 *
 * Three different people ask for one, and they are not asking for the same
 * thing:
 *
 *   THE AUDITOR wants the map as EVIDENCE, on a date, with the version number
 *   and the approver on it. They want a document: a PDF or a printed page.
 *
 *   THE MANAGER wants the register as a TABLE, to sort and filter and count
 *   things the screen does not count. They want a spreadsheet.
 *
 *   THE NEXT SYSTEM wants the map as DATA, because a council that maps two
 *   hundred processes here must be able to take them somewhere else. That is
 *   BPMN, and it is the one that stops this product being a place work goes in
 *   and never comes out of.
 *
 * ================== WHY THE PICTURE IS NOT DRAWN IN HERE =====================
 *
 * The SVG and the PDF are produced in the BROWSER, from the diagram already on
 * the screen, and not by this service.
 *
 * That is a deliberate refusal. Drawing the map a second time on the server
 * would mean a second implementation of the layout — where every box goes,
 * where every arrow bends, how a decision with three outcomes is spread — and
 * two implementations of a layout agree until the day they do not. The failure
 * would be silent and it would be the bad way round: the council prints the map
 * for an audit and the PRINTED one is the one that is wrong, because nobody
 * looks at the printed one until it matters.
 *
 * So the exported picture is the picture on the screen, serialised. There is
 * one layout in this product and you can see it.
 *
 * ======================= WHAT THE BPMN DELIBERATELY OMITS ====================
 *
 * The BPMN this writes is SEMANTIC: the participants, the lanes, the flow nodes
 * and the sequence flows. It carries no BPMNDI diagram interchange — no
 * coordinates — because the coordinates are decided by the browser layout above
 * and inventing a second set here would be the same mistake in XML.
 *
 * Every modeller worth importing into (Camunda, Bizagi, Signavio, Visio's BPMN
 * stencil) lays out a diagram-less file on open. The screen says so before the
 * download, rather than letting somebody discover it.
 * ===========================================================================*/

type Row = Record<string, any>;

/** How a step in this product maps onto a BPMN element. The mapping is stated
 *  once, here, because it is the part a reader will want to check. */
const BPMN_ELEMENT: Record<string, string> = {
  start: 'startEvent',
  end: 'endEvent',
  /* A decision is an exclusive gateway: one way out, chosen. This product has
     no parallel gateway because its builder cannot express one, and emitting
     `parallelGateway` for something a council drew as a decision would be a
     claim the map does not make. */
  decision: 'exclusiveGateway',
  /* An approval IS a task performed by a person, and BPMN has no "approval".
     userTask is the honest element, and the approver and the limit travel as
     documentation on it rather than being dropped. */
  approval: 'userTask',
  task: 'userTask',
  /* A wait is a step where nothing happens until something else does, which is
     exactly an intermediate catch event. */
  wait: 'intermediateCatchEvent',
  system: 'serviceTask',
  subprocess: 'callActivity',
};

const esc = (v: any): string => String(v ?? '')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/**
 * Text going inside an XML COMMENT, which is a different problem from text going
 * inside an element, and one that escaping makes worse rather than better.
 *
 * XML forbids `--` anywhere inside a comment. Escaping does not help: `-->` run
 * through `esc` becomes `--&gt;`, which still carries the two hyphens. So a
 * council that named a process "Rates -- notices and receipts", or typed an
 * arrow into one, produced a BPMN file that NO parser would open. Not Camunda,
 * not Bizagi, not Signavio, not xmllint, not a browser.
 *
 * The whole purpose of this export is that a council which maps two hundred
 * processes here can take them somewhere else, so a file nobody can open is the
 * feature not existing - and it failed for some councils, on some processes,
 * which is the hardest kind of failure to hear about.
 *
 * Entities are not expanded inside a comment either, so this deliberately does
 * NOT escape: `&amp;` written into a comment is read as those five characters,
 * not as an ampersand. Strip what XML cannot carry, collapse hyphen runs, and
 * never end on a hyphen (which would meet the closing `--`). That is the job.
 */
const cmt = (v: any): string => String(v ?? '')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/-{2,}/g, '-')
  .replace(/-+$/, '');

/** A BPMN id has to be an XML NCName: it cannot start with a digit and cannot
 *  contain most punctuation. A uuid starts with a digit about six times in ten,
 *  so every id is prefixed rather than hoping. */
const bid = (prefix: string, id: string) => `${prefix}_${String(id).replace(/[^A-Za-z0-9_-]/g, '')}`;

const minutes = (n: any): string => {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  if (v < 60) return `${v} min`;
  const h = Math.floor(v / 60), m = v % 60;
  if (h < 24) return m ? `${h}h ${m}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
};

@Injectable()
export class ProcessExportService {
  constructor(private readonly svc: ProcessService) {}

  /* =========================================================================
   * THE REGISTER
   * ======================================================================= */

  /** The columns, in one place, so the CSV and the spreadsheet cannot drift
   *  apart into two different answers to "export the register". */
  private registerColumns(): Array<{ header: string; width?: number; get: (r: Row) => any }> {
    return [
      { header: 'Code', width: 14, get: (r) => r.code },
      { header: 'Process', width: 42, get: (r) => r.name },
      { header: 'Purpose', width: 60, get: (r) => r.purpose },
      { header: 'Business unit', width: 26, get: (r) => r.org_unit_name },
      { header: 'Owner', width: 26, get: (r) => r.owner_position_title },
      { header: 'Status', width: 14, get: (r) => r.status },
      { header: 'Criticality', width: 14, get: (r) => r.criticality },
      { header: 'Published version', width: 16, get: (r) => (r.published_version_no != null ? Number(r.published_version_no) : '') },
      { header: 'Draft in progress', width: 16, get: (r) => (r.draft_version_id ? 'Yes' : 'No') },
      { header: 'Classification', width: 18, get: (r) => r.classification_number },
      { header: 'Last reviewed', width: 14, get: (r) => (r.last_reviewed_on ? String(r.last_reviewed_on).slice(0, 10) : '') },
      { header: 'Next review', width: 14, get: (r) => (r.next_review_on ? String(r.next_review_on).slice(0, 10) : '') },
      /* Counted rather than named. "Which single points of failure" is a
         different report and it is on the screen; this column is the one that
         lets a manager sort the register by it, which is what a spreadsheet is
         being asked for. */
      { header: 'Single points of failure', width: 20, get: (r) => Number(r.spof_count || 0) },
      { header: 'Sub-processes', width: 14, get: (r) => Number(r.child_count || 0) },
      { header: 'Retired', width: 12, get: (r) => (r.retired_on ? String(r.retired_on).slice(0, 10) : '') },
    ];
  }

  /**
   * The formula guard, on the CSV side.
   *
   * `xlsx.ts` has carried one since it was written, and the CSV had none at all,
   * which is the wrong way round: quoting a field does NOT stop Excel evaluating
   * it, because a CSV has no cell types and Excel decides what each field is on
   * import. `"=HYPERLINK(...)"` arrives quoted and is still a formula. The CSV
   * is also the likelier of the two downloads.
   *
   * The two exports are deliberately built from one `registerColumns()` so they
   * cannot drift apart into different answers. On this they had.
   *
   * A CSV has nowhere to put the `quotePrefix` style the spreadsheet now uses,
   * so here the apostrophe is unavoidable - which is one more reason the .xlsx
   * is the better of the two and is offered first on the screen. Numbers are
   * exempt, or every negative amount in the register would gain one.
   */
  private csvSafe(v: any): string {
    const s = String(v ?? '');
    return /^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" + s : s;
  }

  async registerCsv(council: string, query: any): Promise<string> {
    const rows = await this.svc.list(council, query || {});
    const cols = this.registerColumns();
    const lines = [cols.map((c) => csvCell(c.header)).join(',')];
    for (const r of rows) lines.push(cols.map((c) => csvCell(this.csvSafe(c.get(r)))).join(','));
    /* A BOM. Excel on a Windows machine set to an Australian locale opens a
       UTF-8 CSV as Windows-1252 unless one is present, which turns every
       apostrophe in "Council's" into a mojibake pair. The councils this ships
       to are all on Windows. */
    return '﻿' + lines.join('\r\n') + '\r\n';
  }

  async registerXlsx(council: string, query: any): Promise<Buffer> {
    const rows = await this.svc.list(council, query || {});
    const cols = this.registerColumns();
    return buildXlsx([{
      name: 'Process register',
      columns: cols.map((c) => ({ header: c.header, width: c.width })),
      rows: rows.map((r) => cols.map((c) => c.get(r))),
    }]);
  }

  /* =========================================================================
   * ONE MAP, AS A SPREADSHEET
   *
   * Four sheets, because a process map is four tables and handing somebody four
   * downloads to staple together is not an export.
   * ======================================================================= */

  async versionXlsx(council: string, versionId: string): Promise<{ bytes: Buffer; filename: string }> {
    const v = await this.svc.getVersion(council, versionId);
    const lanes: Row[] = v.lanes || [];
    const steps: Row[] = v.steps || [];
    const transitions: Row[] = v.transitions || [];
    const records: Row[] = v.records || [];
    const laneName = new Map(lanes.map((l) => [l.id, l.name]));
    const stepLabel = new Map(steps.map((s) => [s.id, `${s.ref || s.seq}. ${s.name}`]));

    const sheets: Sheet[] = [
      {
        name: 'Summary',
        columns: [{ header: 'Field', width: 26 }, { header: 'Value', width: 70 }],
        rows: [
          ['Process code', v.process_code],
          ['Process', v.process_name],
          ['Version', v.version_no != null ? Number(v.version_no) : ''],
          ['Map', v.map_kind === 'future' ? 'Future state' : 'Current state'],
          ['Status', v.status],
          ['Published on', v.published_on ? String(v.published_on).slice(0, 10) : ''],
          ['Steps', steps.length],
          ['Lanes', lanes.length],
          ['Handoffs between lanes', Number(v.handoff_count || 0)],
          ['Decisions', Number(v.decision_count || 0)],
          ['Approvals', Number(v.approval_count || 0)],
          ['Rework steps', Number(v.rework_count || 0)],
          ['Steps that add no value', Number(v.non_value_add_count || 0)],
          ['Hands-on time', minutes(v.work_minutes)],
          ['Elapsed time', minutes(v.elapsed_minutes)],
          /* Exported because it is the number the export is usually FOR: the
             gap between the two above is what a service review argues about. */
          ['Time adding no value', minutes(v.non_value_add_minutes)],
          ['Exported on', new Date().toISOString().slice(0, 10)],
        ],
      },
      {
        name: 'Steps',
        columns: [
          { header: 'Seq', width: 7 }, { header: 'Ref', width: 12 }, { header: 'Step', width: 40 },
          { header: 'Kind', width: 13 }, { header: 'Who', width: 26 }, { header: 'Description', width: 60 },
          { header: 'Hands-on', width: 12 }, { header: 'Elapsed', width: 12 },
          { header: 'Adds value', width: 12 }, { header: 'Rework', width: 10 }, { header: 'Mandatory', width: 11 },
          { header: 'Required by', width: 34 }, { header: 'Approver', width: 26 }, { header: 'Approval limit', width: 15 },
          { header: 'System', width: 22 }, { header: 'Sub-process', width: 26 },
          { header: 'Instructions', width: 60 }, { header: 'Risk', width: 44 }, { header: 'Control', width: 44 },
        ],
        rows: steps.map((s) => [
          Number(s.seq), s.ref, s.name, s.kind, laneName.get(s.lane_id) || '', s.description,
          minutes(s.work_minutes), minutes(s.elapsed_minutes),
          s.is_value_add ? 'Yes' : 'No', s.is_rework ? 'Yes' : 'No', s.is_mandatory ? 'Yes' : 'No',
          s.mandatory_basis, s.approver_position_title,
          s.approval_limit != null ? Number(s.approval_limit) : '',
          s.system_name, s.subprocess_code ? `${s.subprocess_code} ${s.subprocess_name}` : '',
          s.instructions, s.risk_note, s.control_note,
        ]),
      },
      {
        name: 'Flow',
        columns: [
          { header: 'From', width: 44 }, { header: 'When', width: 34 }, { header: 'To', width: 44 },
          { header: 'Crosses a lane', width: 15 },
        ],
        rows: transitions.map((t) => {
          const from = steps.find((s) => s.id === t.from_step_id);
          const to = steps.find((s) => s.id === t.to_step_id);
          /* The handoff column. A handoff is where work changes hands, and it
             is where a process loses days: it is the single most useful thing
             in this sheet and it is not stored anywhere, it is derived. */
          const crosses = !!(from && to && from.lane_id && to.lane_id && from.lane_id !== to.lane_id);
          return [
            stepLabel.get(t.from_step_id) || '', t.condition_label || '',
            stepLabel.get(t.to_step_id) || '', crosses ? 'Yes' : 'No',
          ];
        }),
      },
      {
        name: 'Records',
        columns: [
          { header: 'Step', width: 44 }, { header: 'Record', width: 40 }, { header: 'What happens to it', width: 18 },
          { header: 'Classification', width: 18 }, { header: 'Disposal', width: 34 }, { header: 'Held in', width: 26 },
        ],
        rows: records.map((r) => [
          `${r.step_ref || r.step_seq}. ${r.step_name}`, r.record_name, r.action,
          r.classification_number, r.disposal_note, r.held_in,
        ]),
      },
    ];

    return {
      bytes: buildXlsx(sheets),
      filename: `${String(v.process_code || 'process')}-v${v.version_no ?? 'draft'}.xlsx`,
    };
  }

  /* =========================================================================
   * ONE MAP, AS BPMN 2.0
   * ======================================================================= */

  async versionBpmn(council: string, versionId: string): Promise<{ xml: string; filename: string }> {
    const v = await this.svc.getVersion(council, versionId);
    const lanes: Row[] = v.lanes || [];
    const steps: Row[] = v.steps || [];
    const transitions: Row[] = v.transitions || [];

    const procId = bid('Process', v.id);
    const nodes: string[] = [];

    /* Which flows leave and arrive at each node.
       BPMN allows `incoming`/`outgoing` child elements on a flow node, and
       several importers use them rather than re-deriving from the flows. They
       cost four lines here and they are the difference between a clean import
       and a modeller that draws every node unconnected. */
    const outgoing = new Map<string, string[]>();
    const incoming = new Map<string, string[]>();
    for (const t of transitions) {
      const fid = bid('Flow', t.id);
      (outgoing.get(t.from_step_id) ?? outgoing.set(t.from_step_id, []).get(t.from_step_id)!).push(fid);
      (incoming.get(t.to_step_id) ?? incoming.set(t.to_step_id, []).get(t.to_step_id)!).push(fid);
    }

    for (const s of steps) {
      const el = BPMN_ELEMENT[s.kind] || 'task';
      const id = bid('Step', s.id);
      /* The things BPMN has no attribute for travel as <documentation>, which
         every importer preserves and shows. Dropping them would make the export
         a picture of the map rather than the map: the approval limit and the
         statutory basis are half of why a council wrote the step down. */
      const doc: string[] = [];
      if (s.description) doc.push(String(s.description));
      if (s.instructions) doc.push(`Instructions: ${s.instructions}`);
      if (s.is_mandatory) doc.push(`Mandatory${s.mandatory_basis ? `: ${s.mandatory_basis}` : ''}`);
      if (s.approver_position_title) {
        doc.push(`Approved by: ${s.approver_position_title}`
          + (s.approval_limit != null ? ` (limit ${s.approval_limit})` : ''));
      }
      if (s.system_name) doc.push(`System: ${s.system_name}`);
      if (s.risk_note) doc.push(`Risk: ${s.risk_note}`);
      if (s.control_note) doc.push(`Control: ${s.control_note}`);
      if (s.work_minutes) doc.push(`Hands-on time: ${minutes(s.work_minutes)}`);
      if (s.elapsed_minutes) doc.push(`Elapsed time: ${minutes(s.elapsed_minutes)}`);
      if (!s.is_value_add) doc.push('Flagged as adding no value to the customer.');
      if (s.is_rework) doc.push('Flagged as rework.');

      const inner = (doc.length ? `<documentation>${esc(doc.join('\n'))}</documentation>` : '')
        + (incoming.get(s.id) || []).map((f) => `<incoming>${f}</incoming>`).join('')
        + (outgoing.get(s.id) || []).map((f) => `<outgoing>${f}</outgoing>`).join('');

      const ref = s.kind === 'subprocess' && s.subprocess_code
        ? ` calledElement="${esc(bid('Process', String(s.subprocess_id || s.subprocess_code)))}"` : '';
      nodes.push(`    <${el} id="${id}" name="${esc(`${s.ref ? s.ref + ' ' : ''}${s.name}`)}"${ref}>${inner}</${el}>`);
    }

    const flows = transitions.map((t) =>
      `    <sequenceFlow id="${bid('Flow', t.id)}" sourceRef="${bid('Step', t.from_step_id)}" `
      + `targetRef="${bid('Step', t.to_step_id)}"${t.condition_label ? ` name="${esc(t.condition_label)}"` : ''}/>`).join('\n');

    /* The lanes. A step with no lane is left out of every lane rather than
       being put in the first one: BPMN allows a flow node to belong to no lane,
       and quietly assigning it would be this export inventing who does the
       work. */
    const laneSet = lanes.length
      ? `    <laneSet id="${bid('LaneSet', v.id)}">\n`
        + lanes.map((l) => {
          const members = steps.filter((s) => s.lane_id === l.id)
            .map((s) => `        <flowNodeRef>${bid('Step', s.id)}</flowNodeRef>`).join('\n');
          return `      <lane id="${bid('Lane', l.id)}" name="${esc(l.name)}">\n${members}\n      </lane>`;
        }).join('\n')
        + `\n    </laneSet>\n`
      : '';

    const when = new Date().toISOString();
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!--
  ${cmt(v.process_code)} ${cmt(v.process_name)} - version ${cmt(v.version_no)} (${v.map_kind === 'future' ? 'future state' : 'current state'})
  Exported from LGERP on ${when}.

  This file carries the PROCESS, not a drawing of it: participants, lanes, flow
  nodes and sequence flows, with no BPMNDI diagram interchange. There are no
  coordinates in here because the positions are worked out by the screen that
  drew the map, and a second set invented at export time would be a second
  layout that disagrees with the first one. Open it in a modeller and it will
  lay the diagram out for you.
-->
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
             xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
             id="${bid('Definitions', v.id)}"
             targetNamespace="http://lgerp.local/process"
             exporter="LGERP" exporterVersion="1">
  <collaboration id="${bid('Collaboration', v.id)}">
    <participant id="${bid('Participant', v.id)}" name="${esc(v.process_name)}" processRef="${procId}"/>
  </collaboration>
  <process id="${procId}" name="${esc(v.process_name)}" isExecutable="false">
${laneSet}${nodes.join('\n')}
${flows}
  </process>
</definitions>
`;
    return { xml, filename: `${String(v.process_code || 'process')}-v${v.version_no ?? 'draft'}.bpmn` };
  }
}
