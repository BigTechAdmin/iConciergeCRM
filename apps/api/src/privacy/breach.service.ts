import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * THE INFORMATION BREACH REGISTER (WP18.08, migration 0338)
 *
 * One register for the two schemes a council can be under:
 *
 *   wa_pris   Privacy and Responsible Information Sharing Act 2024 (WA),
 *             notifiable information breaches, in force from 1 January 2027.
 *   nsw_mndb  Privacy and Personal Information Protection Act 1998 (NSW),
 *             Part 6A, the Mandatory Notification of Data Breach scheme.
 *
 * The scheme is the council's own jurisdiction unless the officer says
 * otherwise. Both run the same clock: assess within 30 days of first
 * suspecting the breach, then notify the Commissioner and the people affected
 * as soon as practicable if serious harm is likely.
 *
 * The register counts people and names kinds of information. It never holds
 * the names of the people affected; those stay in the records the breach was
 * about, and a register of breaches is not a second copy of the breach.
 * ========================================================================== */

export const SCHEMES: Record<string, { label: string; act: string; commissioner: string; mandatory: boolean; note: string }> = {
  wa_pris: {
    label: 'WA notifiable information breach',
    act: 'Privacy and Responsible Information Sharing Act 2024 (WA)',
    commissioner: 'the Information Commissioner (WA)',
    mandatory: true,
    note: 'Mandatory. Assess the breach promptly; if serious harm is likely, notify the Information Commissioner and the people affected as soon as practicable.',
  },
  nsw_mndb: {
    label: 'NSW mandatory notification of data breach',
    act: 'Privacy and Personal Information Protection Act 1998 (NSW), Part 6A',
    commissioner: 'the NSW Privacy Commissioner',
    mandatory: true,
    note: 'Mandatory. Assess within 30 days of suspecting the breach; if serious harm is likely, notify the Privacy Commissioner and the people affected as soon as practicable.',
  },
  /* CRM-12, corrected 4 November 2026 against OVIC's own guidance. The PDP Act
     imposes no mandatory privacy breach notification on councils: telling OVIC
     is voluntary but strongly encouraged, as soon as reasonably possible
     ("Managing the privacy impacts of a data breach"). The "no later than 30
     days" figure belongs to OVIC's Information Security Incident Notification
     Scheme (v4.0, March 2026), which binds bodies under Part 4 of the PDP Act;
     section 84(2)(a) excludes councils, except where a council acts as a public
     entity (a Committee of Management of a Crown land reserve, a cemetery
     trust), when Part 4 applies to that function. The register keeps its
     30 day assessment as the council's own practice and says so. */
  vic_ovic: {
    label: 'Victorian privacy incident',
    act: 'Privacy and Data Protection Act 2014 (Vic)',
    commissioner: 'the Office of the Victorian Information Commissioner',
    mandatory: false,
    note: 'Victoria has no mandatory breach notification for councils. Telling OVIC is voluntary and strongly encouraged, as soon as reasonably possible, and the people affected should be told where there is a foreseeable risk of harm. The 30 day assessment here is the council\'s own practice. Where the council was acting as a public entity (for example a Committee of Management of a Crown land reserve or a cemetery trust), Part 4 of the Act applies to that function and OVIC must be told of the incident, as soon as practical and no later than 30 days after it was identified.',
  },
};
export const KINDS = [
  'Name', 'Address', 'Date of birth', 'Phone or email', 'Rates or account details', 'Bank or card details',
  'Tax file number', 'Licence or other identity document', 'Health information', 'Information about a child',
  'Employment record', 'Photographs or images', 'Sign-in credentials', 'Other',
];
const ASSESS_DAYS = 30;

/** A council holds tax file numbers as an employer, which makes it a TFN
 *  recipient under the Commonwealth Privacy Act, and a breach of TFN
 *  information is an eligible data breach under the Notifiable Data Breaches
 *  scheme whatever the state scheme says. Most important in Victoria, where the
 *  state scheme is voluntary: this is the one part that is not. */
export const TFN_NOTE = 'Tax file numbers are involved, so the Commonwealth Notifiable Data Breaches scheme also applies: assess within 30 days and, if serious harm is likely, notify the Office of the Australian Information Commissioner and the people affected. This is mandatory in every state, Victoria included.';

const COLS = `id, reference, scheme, title, description, how_it_happened AS "howItHappened", occurred_at AS "occurredAt",
  suspected_at AS "suspectedAt", reported_by AS "reportedBy", kinds_of_information AS "kinds", individuals_affected AS "individualsAffected",
  contained_at AS "containedAt", containment_steps AS "containmentSteps", assessment_due AS "assessmentDue", assessed_at AS "assessedAt",
  serious_harm_likely AS "seriousHarmLikely", assessment_report AS "assessmentReport", commissioner_notified_at AS "commissionerNotifiedAt",
  commissioner_reference AS "commissionerReference", individuals_notified_at AS "individualsNotifiedAt", notification_method AS "notificationMethod",
  exception_relied_on AS "exceptionReliedOn", mitigation_steps AS "mitigationSteps", prevention_steps AS "preventionSteps",
  estimated_cost AS "estimatedCost", status, closed_at AS "closedAt", created_at AS "createdAt", updated_at AS "updatedAt"`;

function when(v: any, field: string): Date | null {
  if (v == null || v === '') return null;
  const d = v === 'now' ? new Date() : new Date(v);
  if (isNaN(d.getTime())) throw new BadRequestException(`${field} is not a date and time.`);
  if (d.getTime() > Date.now() + 5 * 60_000) throw new BadRequestException(`${field} cannot be in the future.`);
  return d;
}
const txt = (v: any, max = 8000) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));

@Injectable()
export class BreachService {
  constructor(private readonly tenant: TenantService) {}

  private async defaultScheme(council: string): Promise<string> {
    try {
      const r = (await this.tenant.query<any>(council, `SELECT jurisdiction FROM platform.council WHERE upper(code)=upper($1) LIMIT 1`, [council]))[0];
      const j = String(r?.jurisdiction || '').trim().toUpperCase();
      if (['VIC', 'VICTORIA'].includes(j)) return 'vic_ovic';
      return ['WA', 'WESTERN AUSTRALIA'].includes(j) ? 'wa_pris' : 'nsw_mndb';
    } catch { return 'nsw_mndb'; }
  }

  private decorate(r: any) {
    const today = new Date().toISOString().slice(0, 10);
    const due = r.assessmentDue instanceof Date ? r.assessmentDue.toISOString().slice(0, 10) : String(r.assessmentDue).slice(0, 10);
    const open = r.status === 'suspected' || r.status === 'notifiable';
    return {
      ...r,
      assessmentDue: due,
      estimatedCost: r.estimatedCost == null ? null : Number(r.estimatedCost),
      schemeLabel: SCHEMES[r.scheme]?.label || r.scheme,
      schemeMandatory: SCHEMES[r.scheme]?.mandatory ?? true,
      schemeNote: SCHEMES[r.scheme]?.note || null,
      alsoCommonwealth: Array.isArray(r.kinds) && r.kinds.includes('Tax file number') ? TFN_NOTE : null,
      assessmentOverdue: !r.assessedAt && open && due < today,
      notificationsOutstanding: r.seriousHarmLikely === true && !r.exceptionReliedOn
        && (!r.commissionerNotifiedAt || !r.individualsNotifiedAt),
    };
  }

  async options(council: string) {
    return { schemes: Object.entries(SCHEMES).map(([key, v]) => ({ key, ...v })), kinds: KINDS, defaultScheme: await this.defaultScheme(council), assessDays: ASSESS_DAYS, tfnNote: TFN_NOTE };
  }

  async list(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT ${COLS} FROM property.information_breach
      ORDER BY (status IN ('suspected','notifiable')) DESC, suspected_at DESC LIMIT 1000`);
    const out = rows.map((r) => this.decorate(r));
    return {
      rows: out,
      open: out.filter((r) => r.status === 'suspected' || r.status === 'notifiable').length,
      overdue: out.filter((r) => r.assessmentOverdue).length,
      outstanding: out.filter((r) => r.notificationsOutstanding && r.status !== 'closed').length,
    };
  }

  async get(council: string, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('No such breach.');
    const r = (await this.tenant.query<any>(council, `SELECT ${COLS} FROM property.information_breach WHERE id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('No such breach.');
    return this.decorate(r);
  }

  private kinds(v: any): string[] {
    if (v == null) return [];
    if (!Array.isArray(v)) throw new BadRequestException('Kinds of information is a list.');
    const bad = v.filter((k) => !KINDS.includes(String(k)));
    if (bad.length) throw new BadRequestException(`Not a kind of information on the list: ${bad.join(', ')}.`);
    return Array.from(new Set(v.map(String)));
  }

  /** Opened the moment a breach is suspected: the 30 days run from then. */
  async create(council: string, user: string | null, b: any) {
    const title = txt(b?.title, 200);
    if (!title) throw new BadRequestException('Say in a few words what happened.');
    const scheme = b?.scheme ? String(b.scheme) : await this.defaultScheme(council);
    if (!SCHEMES[scheme]) throw new BadRequestException('The scheme is wa_pris, nsw_mndb or vic_ovic.');
    const suspectedAt = when(b?.suspectedAt, 'When it was first suspected') || new Date();
    const occurredAt = when(b?.occurredAt, 'When it happened');
    if (occurredAt && occurredAt > suspectedAt) throw new BadRequestException('It cannot have happened after it was first suspected.');
    const due = new Date(suspectedAt.getTime() + ASSESS_DAYS * 864e5).toISOString().slice(0, 10);
    const people = b?.individualsAffected == null || b.individualsAffected === '' ? null : Number(b.individualsAffected);
    if (people != null && (!Number.isInteger(people) || people < 0)) throw new BadRequestException('The number of people affected is a whole number.');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const year = suspectedAt.getUTCFullYear();
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('information_breach_ref'))`);
      const n = Number((await c.query(`SELECT count(*)::int AS n FROM property.information_breach WHERE reference LIKE $1`, [`IB-${year}-%`])).rows[0].n) + 1;
      const ref = `IB-${year}-${String(n).padStart(4, '0')}`;
      return (await c.query(
        `INSERT INTO property.information_breach (reference, scheme, title, description, how_it_happened, occurred_at, suspected_at, reported_by,
           kinds_of_information, individuals_affected, assessment_due, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$12) RETURNING id`,
        [ref, scheme, title, txt(b?.description), txt(b?.howItHappened), occurredAt, suspectedAt, txt(b?.reportedBy, 200),
          this.kinds(b?.kinds), people, due, user])).rows[0].id;
    });
    return this.get(council, id);
  }

  /**
   * Containment, the assessment, the notifications and the close, each as the
   * officer records it. The rules are the schemes', in the order they bite.
   */
  async update(council: string, user: string | null, id: string, b: any) {
    const cur = await this.get(council, id);
    if (cur.status === 'closed') throw new BadRequestException('This breach is closed. Its record stands as it was closed.');
    const set: string[] = []; const p: any[] = [];
    const put = (col: string, v: any) => { p.push(v); set.push(`${col}=$${p.length}`); };
    for (const [k, col, max] of [['title', 'title', 200], ['description', 'description', 8000], ['howItHappened', 'how_it_happened', 8000],
      ['containmentSteps', 'containment_steps', 8000], ['mitigationSteps', 'mitigation_steps', 8000], ['preventionSteps', 'prevention_steps', 8000],
      ['notificationMethod', 'notification_method', 400], ['commissionerReference', 'commissioner_reference', 200],
      ['exceptionReliedOn', 'exception_relied_on', 4000], ['reportedBy', 'reported_by', 200]] as const) {
      if (b && k in b) { if (k === 'title' && !txt(b[k], 200)) throw new BadRequestException('A breach needs a title.'); put(col, txt(b[k], max)); }
    }
    if (b && 'kinds' in b) put('kinds_of_information', this.kinds(b.kinds));
    if (b && 'individualsAffected' in b) {
      const n = b.individualsAffected == null || b.individualsAffected === '' ? null : Number(b.individualsAffected);
      if (n != null && (!Number.isInteger(n) || n < 0)) throw new BadRequestException('The number of people affected is a whole number.');
      put('individuals_affected', n);
    }
    if (b && 'estimatedCost' in b) {
      const n = b.estimatedCost == null || b.estimatedCost === '' ? null : Number(b.estimatedCost);
      if (n != null && (!isFinite(n) || n < 0)) throw new BadRequestException('The estimated cost is an amount of money.');
      put('estimated_cost', n);
    }
    const suspected = new Date(cur.suspectedAt);
    const notBefore = (d: Date | null, field: string) => {
      if (d && d.getTime() < suspected.getTime() - 60_000) throw new BadRequestException(`${field} cannot be before the breach was first suspected.`);
      return d;
    };
    if (b && 'containedAt' in b) put('contained_at', notBefore(when(b.containedAt, 'When it was contained'), 'When it was contained'));

    /* THE ASSESSMENT. Serious harm likely or not, with the written report both
       schemes ask for. It sets the status: notifiable, or not. */
    let serious = cur.seriousHarmLikely;
    if (b && 'seriousHarmLikely' in b) {
      if (typeof b.seriousHarmLikely !== 'boolean') throw new BadRequestException('Say whether serious harm is likely: yes or no.');
      const report = txt(b.assessmentReport) || cur.assessmentReport;
      if (!report) throw new BadRequestException('An assessment needs its written report: what was considered, and why serious harm is or is not likely.');
      serious = b.seriousHarmLikely;
      put('serious_harm_likely', serious);
      put('assessment_report', report);
      put('assessed_at', notBefore(when(b.assessedAt || 'now', 'When it was assessed'), 'When it was assessed'));
      put('status', serious ? 'notifiable' : 'not_notifiable');
    } else if (b && 'assessmentReport' in b) {
      put('assessment_report', txt(b.assessmentReport));
    }

    if (b && 'commissionerNotifiedAt' in b) {
      if (serious !== true) throw new BadRequestException('The Commissioner is notified of a breach assessed as likely to cause serious harm. Record the assessment first.');
      put('commissioner_notified_at', notBefore(when(b.commissionerNotifiedAt, 'When the Commissioner was notified'), 'When the Commissioner was notified'));
    }
    if (b && 'individualsNotifiedAt' in b) {
      if (serious !== true) throw new BadRequestException('People are notified of a breach assessed as likely to cause serious harm. Record the assessment first.');
      put('individuals_notified_at', notBefore(when(b.individualsNotifiedAt, 'When the people affected were notified'), 'When the people affected were notified'));
    }

    /* THE CLOSE. Assessed; if notifiable, both notifications or the exception;
       and in every case, what was done to stop it happening again. */
    if (b?.close === true) {
      const v = { ...cur, ...Object.fromEntries(Object.entries(b || {})) } as any;
      if (serious == null) throw new BadRequestException('A breach is closed once it has been assessed.');
      const exception = txt(v.exceptionReliedOn);
      const commissioner = v.commissionerNotifiedAt || cur.commissionerNotifiedAt;
      const individuals = v.individualsNotifiedAt || cur.individualsNotifiedAt;
      if (serious && !exception && (!commissioner || !individuals)) {
        throw new BadRequestException(`This breach was assessed as likely to cause serious harm, so ${SCHEMES[cur.scheme].commissioner} and the people affected must both be notified, or the exception relied on recorded, before it is closed.`);
      }
      if (!txt(v.preventionSteps)) throw new BadRequestException('Before closing, record what has been done to stop it happening again.');
      if (!(v.containedAt || cur.containedAt)) throw new BadRequestException('Before closing, record when the breach was contained.');
      put('status', 'closed');
      put('closed_at', new Date());
    }
    if (!set.length) return cur;
    p.push(user); set.push(`updated_by=$${p.length}`);
    set.push('updated_at=now()');
    p.push(id);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.information_breach SET ${set.join(', ')} WHERE id=$${p.length}`, p));
    return this.get(council, id);
  }

  /**
   * The statement for the Commissioner, with what both schemes ask a
   * notification to contain. A draft for the council's privacy officer to
   * check and send in the Commissioner's approved form; it names nobody.
   */
  async statement(council: string, id: string) {
    const r = await this.get(council, id);
    const s = SCHEMES[r.scheme];
    const d = (v: any) => (v ? new Date(v).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'not recorded');
    const lines = [
      `Information breach statement: ${r.reference}`,
      '',
      `Scheme: ${s.label}, ${s.act}`,
      `To: ${s.commissioner}`,
      s.mandatory === false
        ? `Prepared from the council's breach register. Notifying is voluntary under this Act and strongly encouraged; check it, then send it on OVIC's incident notification form.`
        : `Prepared from the council's breach register. Check it, then send it in the Commissioner's approved form.`,
      r.alsoCommonwealth ? `Also: ${r.alsoCommonwealth}` : '',
      '',
      `1. What happened`,
      `   ${r.title}`,
      r.description ? `   ${r.description}` : '',
      '',
      `2. How and when it happened`,
      `   ${r.howItHappened || 'Not yet recorded.'}`,
      `   Happened: ${d(r.occurredAt)}`,
      `   First suspected: ${d(r.suspectedAt)}`,
      `   Contained: ${d(r.containedAt)}`,
      '',
      `3. The people affected`,
      `   ${r.individualsAffected == null ? 'Not yet known.' : `${r.individualsAffected} ${r.individualsAffected === 1 ? 'person' : 'people'}.`}`,
      '',
      `4. The kinds of personal information involved`,
      `   ${r.kinds?.length ? r.kinds.join(', ') : 'Not yet recorded.'}`,
      '',
      `5. The assessment`,
      `   Assessed: ${d(r.assessedAt)} (due by ${r.assessmentDue})`,
      `   Serious harm likely: ${r.seriousHarmLikely == null ? 'not yet assessed' : r.seriousHarmLikely ? 'yes' : 'no'}`,
      r.assessmentReport ? `   ${r.assessmentReport}` : '',
      '',
      `6. What has been done, and will be done, to contain it and reduce the harm`,
      `   ${[r.containmentSteps, r.mitigationSteps].filter(Boolean).join(' ') || 'Not yet recorded.'}`,
      '',
      `7. What the people affected are told, and how`,
      `   ${r.individualsNotifiedAt ? `Notified ${d(r.individualsNotifiedAt)}${r.notificationMethod ? `, by ${r.notificationMethod}` : ''}.` : r.exceptionReliedOn ? `Not notified. Exception relied on: ${r.exceptionReliedOn}` : 'Not yet notified.'}`,
      '',
      `8. Estimated cost to the council`,
      `   ${r.estimatedCost == null ? 'Not yet estimated.' : `$${r.estimatedCost.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}`,
      '',
      `9. To stop it happening again`,
      `   ${r.preventionSteps || 'Not yet recorded.'}`,
    ];
    return { name: `${r.reference} breach statement.txt`, body: lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\r\n') + '\r\n' };
  }
}
