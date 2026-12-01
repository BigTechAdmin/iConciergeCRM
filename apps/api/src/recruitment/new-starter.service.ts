import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { printedAttachment } from '../common/pdf-attachment';

/* =============================================================================
 * OFFER AND CONTRACT LETTERS, AND THE NEW STARTER'S OWN DETAILS (WP09.02; 0432)
 *
 * LETTERS come from the council's templates with {{merge_fields}} filled from
 * the application, the requisition and what is offered. A letter is kept as
 * generated, printed or emailed, and the answer recorded.
 *
 * THE NEW STARTER'S DETAILS are given by the new starter themselves, on a form
 * reached by a single-use, signed, expiring link, and held until a payroll
 * officer applies them to the employee record. The form is served by the API
 * as a plain page: it is not the staff application and reaches nothing else.
 * The tax file number and account number never come back to a screen whole.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const trim = (v: any) => { const s = v == null ? '' : String(v).trim(); return s || null; };
const money = (n: any) => (n == null || n === '' ? '' : `$${Number(n).toLocaleString('en-AU', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`);
const ausDate = (d: any) => (d ? String(d instanceof Date ? d.toISOString() : d).slice(0, 10).split('-').reverse().join('/') : '');
const LINK_DAYS = 14;

/** The ATO check digit for a tax file number (eight or nine digits). */
export function validTfn(raw: string): boolean {
  const d = String(raw || '').replace(/[\s-]/g, '');
  if (!/^\d{8,9}$/.test(d)) return false;
  const w = d.length === 9 ? [1, 4, 3, 7, 5, 8, 6, 9, 10] : [10, 7, 8, 4, 6, 3, 5, 1];
  const sum = d.split('').reduce((t, ch, i) => t + Number(ch) * w[i], 0);
  return sum % 11 === 0;
}
const tail = (s: any, n = 3) => (s ? `•••${String(s).slice(-n)}` : null);

@Injectable()
export class NewStarterService {
  constructor(private readonly tenant: TenantService, private readonly email: EmailService) {}

  private readonly secret = process.env.NEW_STARTER_TICKET_SECRET || process.env.DOWNLOAD_TICKET_SECRET || randomBytes(32).toString('hex');

  /* ---- Letter templates ---------------------------------------------------- */
  templates(council: string) {
    return this.tenant.query(council,
      `SELECT id, kind, name, subject, body, is_active AS "isActive", updated_at AS "updatedAt" FROM property.hr_letter_template ORDER BY kind, name`);
  }
  async saveTemplate(council: string, user: string | null, dto: any) {
    const kind = trim(dto?.kind); const name = trim(dto?.name); const subject = trim(dto?.subject); const body = trim(dto?.body);
    if (!kind || !['offer', 'contract'].includes(kind)) throw new BadRequestException('A template is for an offer or a contract.');
    if (!name || !subject || !body) throw new BadRequestException('A template needs a name, a subject and the wording.');
    const unknown = [...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).filter((f) => !NewStarterService.FIELDS.includes(f));
    if (unknown.length) throw new BadRequestException(`These fields are not ones a letter can fill: ${[...new Set(unknown)].join(', ')}. The fields are ${NewStarterService.FIELDS.join(', ')}.`);
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(`UPDATE property.hr_letter_template SET kind=$2, name=$3, subject=$4, body=$5, is_active=$6, updated_by=$7, updated_at=now() WHERE id=$1 RETURNING id`,
          [dto.id, kind, name, subject, body, dto.isActive !== false, user]);
        if (!r.rowCount) throw new NotFoundException('That template is not there.');
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.hr_letter_template (kind, name, subject, body, updated_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [kind, name, subject, body, user]);
      return { id: r.rows[0].id };
    });
  }
  static readonly FIELDS = ['firstName', 'lastName', 'fullName', 'email', 'positionTitle', 'orgUnit', 'grade', 'employmentType', 'salary', 'startDate', 'councilName', 'officerName', 'today', 'reference'];

  /* ---- Letters ------------------------------------------------------------- */
  async letters(council: string, applicationId: string) {
    return this.tenant.query(council,
      `SELECT l.id, l.letter_number AS "letterNumber", l.kind, l.subject, l.offered_salary AS "offeredSalary", l.start_date::text AS "startDate",
              l.generated_at AS "generatedAt", u.display_name AS "generatedBy", l.sent_to AS "sentTo", l.sent_at AS "sentAt", l.response, l.responded_at AS "respondedAt"
         FROM property.hr_letter l LEFT JOIN platform.app_user u ON u.id=l.generated_by WHERE l.application_id=$1 ORDER BY l.generated_at DESC`, [applicationId]);
  }

  async generate(council: string, user: string | null, applicationId: string, dto: any) {
    const [a] = await this.tenant.query<any>(council,
      `SELECT ap.id, ap.reference, ap.stage, p.first_name, p.last_name, p.email, r.title, r.grade, r.employment_type, r.salary_min, r.salary_max, ou.name AS org_unit
         FROM property.application ap JOIN property.applicant p ON p.id=ap.applicant_id JOIN property.job_requisition r ON r.id=ap.requisition_id
         LEFT JOIN property.org_unit ou ON ou.id=r.org_unit_id WHERE ap.id=$1`, [applicationId]);
    if (!a) throw new NotFoundException('That application is not there.');
    if (a.stage === 'rejected') throw new BadRequestException('That application was not successful, so no offer can be made on it.');
    const [t] = await this.tenant.query<any>(council, `SELECT id, kind, subject, body FROM property.hr_letter_template WHERE id=$1 AND is_active`, [dto?.templateId]);
    if (!t) throw new BadRequestException('Choose the letter template.');
    const salary = dto?.offeredSalary == null || dto.offeredSalary === '' ? null : Number(dto.offeredSalary);
    if (salary != null && !(salary > 0)) throw new BadRequestException('The salary offered has to be an amount.');
    if (salary != null && a.salary_max != null && salary > Number(a.salary_max)) throw new BadRequestException(`The salary offered is above the top of the range on the requisition (${money(a.salary_max)}). Change the requisition first if that is intended.`);
    const start = trim(dto?.startDate);
    if (start && !D.test(start)) throw new BadRequestException('Give the start date as a date.');
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`);
    const [me] = user ? await this.tenant.query<any>(council, `SELECT display_name FROM platform.app_user WHERE id=$1`, [user]) : [];
    const vals: Record<string, string> = {
      firstName: a.first_name, lastName: a.last_name, fullName: `${a.first_name} ${a.last_name}`, email: a.email || '',
      positionTitle: a.title, orgUnit: a.org_unit || '', grade: a.grade || '', employmentType: String(a.employment_type || '').replace(/_/g, ' '),
      salary: salary != null ? money(salary) : (a.salary_min ? `${money(a.salary_min)}${a.salary_max ? ` to ${money(a.salary_max)}` : ''}` : ''),
      startDate: start ? ausDate(start) : 'a date to be agreed', councilName: cn?.name || 'The council', officerName: me?.display_name || '',
      today: ausDate(new Date().toISOString()), reference: a.reference || '',
    };
    const fill = (s: string) => s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => vals[k] ?? '');
    return this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('HR_LETTER_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.hr_letter (letter_number, application_id, template_id, kind, subject, body, offered_salary, start_date, employment_type, generated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10) RETURNING id`,
        [num, applicationId, t.id, t.kind, fill(t.subject), fill(t.body), salary, start, a.employment_type, user]);
      if (t.kind === 'offer' && ['applied', 'screening', 'interview'].includes(a.stage)) {
        await c.query(`UPDATE property.application SET stage='offer', updated_at=now() WHERE id=$1`, [applicationId]);
      }
      return { id: r.rows[0].id, letterNumber: num, subject: fill(t.subject) };
    });
  }

  async letterHtml(council: string, id: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT letter_number, subject, body FROM property.hr_letter WHERE id=$1`, [id]);
    if (!l) throw new NotFoundException('That letter is not there.');
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`);
    const paras = String(l.body).split(/\n{2,}/).map((p: string) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('\n');
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>${esc(l.subject)}</title>
<style>body{font-family:Arial,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;color:#222;line-height:1.5;font-size:14px}h1{font-size:18px}.ref{color:#666;font-size:12px}</style></head>
<body><div class="ref">${esc(cn?.name || '')} · ${esc(l.letter_number)}</div><h1>${esc(l.subject)}</h1>${paras}</body></html>`;
  }

  async send(council: string, user: string | null, id: string, dto: any) {
    const [l] = await this.tenant.query<any>(council,
      `SELECT l.id, l.subject, l.letter_number, p.email FROM property.hr_letter l JOIN property.application ap ON ap.id=l.application_id JOIN property.applicant p ON p.id=ap.applicant_id WHERE l.id=$1`, [id]);
    if (!l) throw new NotFoundException('That letter is not there.');
    const to = trim(dto?.to) || l.email;
    if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new BadRequestException('The candidate has no email address. Give one, or print the letter.');
    const html = await this.letterHtml(council, id);
    const sent: any = await this.email.send(council, { to, subject: l.subject, html, attachments: [printedAttachment(html, l.letter_number)] }, { userId: user } as any)
      .catch((e: any) => ({ sent: false, reason: e?.message || String(e) }));
    if (sent?.sent || sent?.withheld) {
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.hr_letter SET sent_to=$2, sent_at=now() WHERE id=$1`, [id, to]));
    }
    return { id, to, sent: !!sent?.sent, withheld: !!sent?.withheld, reason: sent?.sent ? null : sent?.reason || null };
  }

  async respond(council: string, user: string | null, id: string, dto: any) {
    const response = trim(dto?.response);
    if (!response || !['accepted', 'declined'].includes(response)) throw new BadRequestException('Record whether the offer was accepted or declined.');
    return this.tenant.withUser(council, user, async (c) => {
      const [l] = (await c.query(`SELECT kind, response, application_id FROM property.hr_letter WHERE id=$1`, [id])).rows;
      if (!l) throw new NotFoundException('That letter is not there.');
      if (l.response) throw new BadRequestException(`The answer to this letter is already recorded (${l.response}).`);
      await c.query(`UPDATE property.hr_letter SET response=$2, responded_at=now(), response_note=$3 WHERE id=$1`, [id, response, trim(dto?.note)]);
      return { id, response };
    });
  }

  /* ---- The new starter's details ----------------------------------------- */
  private ticket(council: string, entryId: string, nonce: string, exp: number) {
    const sig = createHmac('sha256', this.secret).update(`nsd|${council.toUpperCase()}|${entryId}|${nonce}|${exp}`).digest('base64url');
    return `nsd.${council.toUpperCase()}.${exp}.${entryId}.${sig}`;
  }
  private async verify(token: string) {
    const parts = String(token || '').split('.');
    if (parts.length !== 5 || parts[0] !== 'nsd') return null;
    const [, code, expStr, id, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const council = this.tenant.councils().find((x) => x.toUpperCase() === code.toUpperCase());
    if (!council) return null;
    const [row] = await this.tenant.query<any>(council, `SELECT id, token_nonce AS nonce, status FROM property.new_starter_entry WHERE id=$1`, [id]).catch(() => [] as any[]);
    if (!row?.nonce || row.status !== 'invited') return null;
    const expected = createHmac('sha256', this.secret).update(`nsd|${code.toUpperCase()}|${row.id}|${row.nonce}|${exp}`).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return { council, id: row.id as string };
  }
  private link(token: string) {
    const base = (process.env.LGERP_PUBLIC_URL || process.env.LGERP_API_URL || '').replace(/\/+$/, '');
    return `${base}/api/public/new-starter/${token}`;
  }

  async invite(council: string, user: string | null, caseId: string, dto: any) {
    const [k] = await this.tenant.query<any>(council,
      `SELECT oc.id, oc.status, e.id AS employee_id, e.email, e.first_name FROM property.onboarding_case oc JOIN property.employee e ON e.id=oc.employee_id WHERE oc.id=$1`, [caseId]);
    if (!k) throw new NotFoundException('That onboarding case is not there.');
    if (k.status !== 'active') throw new BadRequestException('That onboarding case is not active.');
    const to = trim(dto?.email) || k.email;
    if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new BadRequestException('The new starter has no email address to send the link to. Give one.');
    const nonce = randomBytes(16).toString('hex');
    const exp = Math.floor(Date.now() / 1000) + LINK_DAYS * 86400;
    const id = await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.new_starter_entry SET status='cancelled', token_nonce=NULL WHERE onboarding_case_id=$1 AND status IN ('invited','submitted')`, [caseId]);
      return (await c.query(
        `INSERT INTO property.new_starter_entry (onboarding_case_id, employee_id, status, token_nonce, link_sent_to, link_sent_at, expires_at, created_by)
         VALUES ($1,$2,'invited',$3,$4,now(),to_timestamp($5),$6) RETURNING id`, [caseId, k.employee_id, nonce, to, exp, user])).rows[0].id as string;
    });
    const token = this.ticket(council, id, nonce, exp);
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`);
    const html = `<p>Hi ${esc(k.first_name)}</p><p>Welcome to ${esc(cn?.name || 'the council')}. Before your first pay we need your tax file number declaration, your superannuation fund and the bank account to pay you into.</p>
<p><a href="${esc(this.link(token))}">Give us your details</a></p><p>The link works once and for ${LINK_DAYS} days. If it has run out, ask the person who sent it for a new one.</p>`;
    const sent: any = await this.email.send(council, { to, subject: 'Your details for payroll', html }, { userId: user } as any).catch((e: any) => ({ sent: false, reason: e?.message }));
    return { id, to, sent: !!sent?.sent, withheld: !!sent?.withheld, expiresAt: new Date(exp * 1000).toISOString(),
      /* Returned so the officer can hand it over another way when email is withheld. */
      link: this.link(token) };
  }

  /** What staff see: the entry, with the secrets shown only in part. */
  async entry(council: string, caseId: string) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT * FROM property.new_starter_entry WHERE onboarding_case_id=$1 AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`, [caseId]);
    if (!r) return null;
    return {
      id: r.id, status: r.status, linkSentTo: r.link_sent_to, linkSentAt: r.link_sent_at, expiresAt: r.expires_at, submittedAt: r.submitted_at, appliedAt: r.applied_at,
      tfn: tail(r.tfn), residency: r.residency, claimsTaxFreeThreshold: r.claims_tax_free_threshold, hasStudyDebt: r.has_study_debt,
      superChoice: r.super_choice, superFundName: r.super_fund_name, superFundAbn: r.super_fund_abn, superFundUsi: r.super_fund_usi, superMemberNumber: r.super_member_number,
      bankBsb: r.bank_bsb, bankAccount: tail(r.bank_account_number), bankAccountName: r.bank_account_name,
      emergencyName: r.emergency_name, emergencyPhone: r.emergency_phone,
    };
  }

  /** Apply what the new starter gave to their employee record. */
  async apply(council: string, user: string | null, caseId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const [r] = (await c.query(`SELECT * FROM property.new_starter_entry WHERE onboarding_case_id=$1 AND status='submitted' ORDER BY created_at DESC LIMIT 1`, [caseId])).rows;
      if (!r) throw new BadRequestException('There is nothing from the new starter waiting to be applied.');
      const paid = (await c.query(`SELECT 1 FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id WHERE ps.employee_id=$1 AND pr.status IN ('approved','paid') LIMIT 1`, [r.employee_id])).rowCount;
      if (paid) throw new ForbiddenException('This person has already been paid, so their details are changed on their employee record, where a change to bank or super is approved before it is made.');
      const scale = r.residency === 'foreign' ? 3 : r.claims_tax_free_threshold ? 2 : 1;
      await c.query(
        `UPDATE property.employee SET tfn=$2, tax_scale=$3, bank_bsb=$4, bank_account_number=$5, bank_account_name=$6,
                super_fund_name=COALESCE($7, super_fund_name), super_fund_abn=COALESCE($8, super_fund_abn), super_fund_usi=COALESCE($9, super_fund_usi), super_member_number=COALESCE($10, super_member_number)
          WHERE id=$1`,
        [r.employee_id, r.tfn, scale, r.bank_bsb, r.bank_account_number, r.bank_account_name,
         r.super_choice === 'own' ? r.super_fund_name : null, r.super_choice === 'own' ? r.super_fund_abn : null, r.super_choice === 'own' ? r.super_fund_usi : null, r.super_choice === 'own' ? r.super_member_number : null]);
      await c.query(`UPDATE property.new_starter_entry SET status='applied', applied_at=now(), applied_by=$2 WHERE id=$1`, [r.id, user]);
      return { applied: true, taxScale: scale, superChoice: r.super_choice };
    });
  }

  /* ---- The public form ------------------------------------------------------ */
  private page(title: string, inner: string) {
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><style>body{font-family:Arial,sans-serif;max-width:560px;margin:24px auto;padding:0 16px;color:#222;line-height:1.45}
label{display:block;margin:12px 0 4px;font-weight:600;font-size:14px}input,select{width:100%;padding:9px;font-size:15px;border:1px solid #bbb;border-radius:6px;box-sizing:border-box}
fieldset{border:1px solid #ddd;border-radius:8px;margin:16px 0;padding:8px 14px 14px}legend{font-weight:700}.hint{font-size:12.5px;color:#555}
button{margin-top:18px;padding:12px 18px;font-size:16px;border:0;border-radius:8px;background:#4b2a7b;color:#fff}.err{background:#fde8e8;border:1px solid #f5b5b5;padding:10px;border-radius:6px}</style></head>
<body><h1 style="font-size:20px">${esc(title)}</h1>${inner}</body></html>`;
  }
  private gone() {
    return this.page('This link is no longer valid', '<p>This link has expired, has already been used, or was replaced by a newer one. Please ask the person who sent it for a new link.</p>');
  }

  async publicForm(token: string, error?: string, prior: any = {}) {
    const t = await this.verify(token);
    if (!t) return this.gone();
    const [cn] = await this.tenant.query<any>(t.council, `SELECT name FROM platform.council LIMIT 1`);
    const v = (k: string) => esc(prior?.[k] ?? '');
    const sel = (k: string, val: string) => (prior?.[k] === val ? ' selected' : '');
    return this.page(`Your details for ${cn?.name || 'payroll'}`, `
${error ? `<div class="err" role="alert">${esc(error)}</div>` : ''}
<p>These go to payroll and are checked by a payroll officer before your first pay. Your tax file number and account number are never shown back in full.</p>
<form method="post" action="">
<fieldset><legend>Tax file number declaration</legend>
<label for="tfn">Tax file number</label><input id="tfn" name="tfn" inputmode="numeric" autocomplete="off" value="${v('tfn')}" required>
<label for="residency">For tax purposes you are</label><select id="residency" name="residency">
<option value="resident"${sel('residency', 'resident')}>An Australian resident</option><option value="foreign"${sel('residency', 'foreign')}>A foreign resident</option><option value="working_holiday"${sel('residency', 'working_holiday')}>A working holiday maker</option></select>
<label for="tft">Do you want to claim the tax-free threshold from this employer?</label><select id="tft" name="claimsTaxFreeThreshold"><option value="yes"${sel('claimsTaxFreeThreshold', 'yes')}>Yes</option><option value="no"${sel('claimsTaxFreeThreshold', 'no')}>No</option></select>
<div class="hint">Claim it from one employer only.</div>
<label for="debt">Do you have a study or training support loan (HELP, VSL, SFSS, SSL or TSL)?</label><select id="debt" name="hasStudyDebt"><option value="no"${sel('hasStudyDebt', 'no')}>No</option><option value="yes"${sel('hasStudyDebt', 'yes')}>Yes</option></select>
</fieldset>
<fieldset><legend>Superannuation</legend>
<label for="sc">Your super</label><select id="sc" name="superChoice"><option value="default"${sel('superChoice', 'default')}>Pay it into the council's default fund</option><option value="own"${sel('superChoice', 'own')}>Pay it into my own fund</option></select>
<label for="sfn">Fund name (your own fund)</label><input id="sfn" name="superFundName" value="${v('superFundName')}">
<label for="usi">Fund USI (your own fund)</label><input id="usi" name="superFundUsi" value="${v('superFundUsi')}">
<label for="abn">Fund ABN (your own fund)</label><input id="abn" name="superFundAbn" inputmode="numeric" value="${v('superFundAbn')}">
<label for="mem">Member number (your own fund)</label><input id="mem" name="superMemberNumber" value="${v('superMemberNumber')}">
</fieldset>
<fieldset><legend>Bank account for your pay</legend>
<label for="bsb">BSB</label><input id="bsb" name="bankBsb" inputmode="numeric" value="${v('bankBsb')}" required>
<label for="acc">Account number</label><input id="acc" name="bankAccountNumber" inputmode="numeric" autocomplete="off" value="${v('bankAccountNumber')}" required>
<label for="accn">Account name</label><input id="accn" name="bankAccountName" value="${v('bankAccountName')}" required>
</fieldset>
<fieldset><legend>Emergency contact</legend>
<label for="en">Name</label><input id="en" name="emergencyName" value="${v('emergencyName')}">
<label for="ep">Phone</label><input id="ep" name="emergencyPhone" inputmode="tel" value="${v('emergencyPhone')}">
</fieldset>
<button type="submit">Send my details</button>
</form>`);
  }

  async publicSubmit(token: string, body: any) {
    const t = await this.verify(token);
    if (!t) return this.gone();
    const b = body || {};
    const tfn = String(b.tfn || '').replace(/[\s-]/g, '');
    const residency = ['resident', 'foreign', 'working_holiday'].includes(b.residency) ? b.residency : null;
    const choice = b.superChoice === 'own' ? 'own' : 'default';
    const bsb = String(b.bankBsb || '').replace(/[\s-]/g, '');
    const acc = String(b.bankAccountNumber || '').replace(/[\s-]/g, '');
    const accName = trim(b.bankAccountName);
    const problems = [
      !validTfn(tfn) ? 'That tax file number is not a valid one. Check the digits on your myGov account or a notice from the ATO.' : null,
      !residency ? 'Say whether you are a resident for tax purposes.' : null,
      !/^\d{6}$/.test(bsb) ? 'A BSB is six digits.' : null,
      !/^\d{5,9}$/.test(acc) ? 'An account number is five to nine digits.' : null,
      !accName ? 'Give the name on the account.' : null,
      choice === 'own' && (!trim(b.superFundName) || !trim(b.superFundUsi) || !trim(b.superMemberNumber)) ? 'For your own super fund, give its name, its USI and your member number, or choose the default fund.' : null,
    ].filter(Boolean) as string[];
    if (problems.length) return this.publicForm(token, problems.join(' '), b);
    await this.tenant.withUser(t.council, null, (c) => c.query(
      `UPDATE property.new_starter_entry SET status='submitted', submitted_at=now(), token_nonce=NULL,
              tfn=$2, residency=$3, claims_tax_free_threshold=$4, has_study_debt=$5, super_choice=$6, super_fund_name=$7, super_fund_abn=$8, super_fund_usi=$9, super_member_number=$10,
              bank_bsb=$11, bank_account_number=$12, bank_account_name=$13, emergency_name=$14, emergency_phone=$15
        WHERE id=$1 AND status='invited'`,
      [t.id, tfn, residency, residency === 'foreign' ? false : b.claimsTaxFreeThreshold !== 'no', b.hasStudyDebt === 'yes', choice,
       choice === 'own' ? trim(b.superFundName) : null, choice === 'own' ? trim(b.superFundAbn) : null, choice === 'own' ? trim(b.superFundUsi) : null, choice === 'own' ? trim(b.superMemberNumber) : null,
       `${bsb.slice(0, 3)}-${bsb.slice(3)}`, acc, accName!.slice(0, 32), trim(b.emergencyName), trim(b.emergencyPhone)]));
    return this.page('Thank you', '<p>Your details have been sent to payroll. A payroll officer will check them before your first pay. You can close this page.</p>');
  }
}
