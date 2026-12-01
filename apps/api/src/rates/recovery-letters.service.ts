import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { BrandService } from '../brand/brand.service';
import { printTheme, printButton } from '../common/print-theme';
import { MERGE_FIELDS } from './recovery-letters';

/* =============================================================================
 * DEBT RECOVERY LETTERS (M06 WP01.30; migration 0369)
 *
 * The council's letter template for each recovery stage, and the letters kept
 * with recovery actions, printed one at a time or a whole run together for
 * mailing (a page each). ?format=pdf makes any of them a PDF.
 * ========================================================================== */
const STAGES = ['reminder', 'overdue_notice', 'final_notice', 'legal_referral'];

@Injectable()
export class RecoveryLettersService {
  constructor(private readonly tenant: TenantService, private readonly brand: BrandService) {}

  async templates(council: string) {
    const rows = await this.tenant.query(council,
      `SELECT id, stage, name, subject, body, pay_within_days AS "payWithinDays", is_active AS "isActive", confirmed, updated_at AS "updatedAt"
         FROM property.recovery_letter_template ORDER BY array_position($1::text[], stage)`, [STAGES]);
    return { templates: rows, mergeFields: MERGE_FIELDS };
  }

  async saveTemplate(council: string, user: string | null, dto: any) {
    if (!STAGES.includes(dto.stage)) throw new BadRequestException('Choose the recovery stage.');
    const name = String(dto.name || '').trim(), subject = String(dto.subject || '').trim(), body = String(dto.body || '').trim();
    if (!name || !subject || !body) throw new BadRequestException('A letter needs a name, a subject and its wording.');
    const unknown = [...`${subject} ${body}`.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]).filter((k) => !MERGE_FIELDS.includes(k));
    if (unknown.length) throw new BadRequestException(`These merge fields are not known: ${[...new Set(unknown)].join(', ')}. The fields are ${MERGE_FIELDS.join(', ')}.`);
    const days = Number(dto.payWithinDays ?? 14);
    if (!(days >= 0 && days <= 90)) throw new BadRequestException('The days to pay are between 0 and 90.');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.recovery_letter_template (stage, name, subject, body, pay_within_days, is_active, confirmed, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (stage) DO UPDATE SET name=EXCLUDED.name, subject=EXCLUDED.subject, body=EXCLUDED.body, pay_within_days=EXCLUDED.pay_within_days,
           is_active=EXCLUDED.is_active, confirmed=EXCLUDED.confirmed, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [dto.stage, name, subject, body, days, dto.isActive !== false, dto.confirmed === true, user]);
      return { stage: dto.stage };
    });
  }

  /** The letters for an assessment's recovery actions, newest first. */
  forAssessment(council: string, assessmentId: string) {
    return this.tenant.query(council,
      `SELECT id, stage, action_date AS "actionDate", letter_subject AS subject, letter_body IS NOT NULL AS "hasLetter"
         FROM property.recovery_action WHERE assessment_id=$1 ORDER BY action_date DESC, created_at DESC`, [assessmentId]);
  }

  private async page(council: string, title: string, letters: Array<{ subject: string; body: string; ref: string }>) {
    const T = printTheme(await this.brand.tokens(council));
    const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[m]);
    const one = (l: { subject: string; body: string; ref: string }) => `<section class="letter"><div class="ref">${esc(l.ref)}</div><h1>${esc(l.subject)}</h1>${l.body.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('')}</section>`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:720px;margin:22px auto;padding:0 24px;font-size:14px;line-height:1.55}
  h1{font-size:16px;color:${T.brand};margin:6px 0 12px} .ref{color:#666;font-size:12px}
  .letter{page-break-after:always;margin-bottom:48px} .letter:last-of-type{page-break-after:auto}
  @media print{body{margin:0}.noprint{display:none}}
</style></head><body>${letters.map(one).join('') || '<p>There are no letters to print.</p>'}${printButton(T)}</body></html>`;
  }

  async letterHtml(council: string, actionId: string) {
    const [a] = await this.tenant.query<any>(council,
      `SELECT act.letter_subject AS subject, act.letter_body AS body, ra.assessment_number AS n, to_char(act.action_date,'DD/MM/YYYY') AS d
         FROM property.recovery_action act JOIN property.rate_assessment ra ON ra.id=act.assessment_id WHERE act.id=$1`, [actionId]);
    if (!a) throw new NotFoundException('There is no such recovery action.');
    if (!a.body) throw new BadRequestException('This recovery action has no letter.');
    return this.page(council, a.subject, [{ subject: a.subject, body: a.body, ref: `Assessment ${a.n}, ${a.d}` }]);
  }

  async runHtml(council: string, runId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT act.letter_subject AS subject, act.letter_body AS body, ra.assessment_number AS n, to_char(act.action_date,'DD/MM/YYYY') AS d
         FROM property.recovery_action act JOIN property.rate_assessment ra ON ra.id=act.assessment_id
        WHERE act.run_id=$1 AND act.letter_body IS NOT NULL ORDER BY ra.assessment_number`, [runId]);
    return this.page(council, `Recovery letters, run ${String(runId).slice(0, 8)}`, rows.map((r) => ({ subject: r.subject, body: r.body, ref: `Assessment ${r.n}, ${r.d}` })));
  }
}
