/* =============================================================================
 * COLLECTION NOTICES, BY STATE (CRM-12)
 *
 * What a resident is told where the app or portal collects something about
 * them: registering, reporting a problem, making a complaint. A council writes
 * its own; until it does, the notice for its own state is used, naming that
 * state's privacy law and the council's name. The council's privacy officer
 * should still read and adopt it: the default is a starting point, written to
 * cover what each state's collection principle asks a notice to say.
 * ===========================================================================*/
import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

export const NOTICE_CONTEXTS = ['registration', 'request', 'complaint'] as const;
const PURPOSE: Record<string, string> = {
  registration: 'to set up your account, confirm who you are, and contact you about your requests, payments and services',
  request: 'to look into and respond to what you have reported, and to contact you about it',
  complaint: 'to look into your complaint, compliment or suggestion, respond to you, and improve our services',
};
const LAW: Record<string, string> = {
  VIC: 'the Privacy and Data Protection Act 2014 (Vic), and the Health Records Act 2001 (Vic) for any health information',
  NSW: 'the Privacy and Personal Information Protection Act 1998 (NSW), and the Health Records and Information Privacy Act 2002 (NSW) for any health information',
  WA: 'the Privacy and Responsible Information Sharing Act 2024 (WA)',
};

export function defaultNotice(context: string, state: string, councilName: string) {
  const law = LAW[state] || 'the privacy law of your state';
  return `${councilName} collects your personal information ${PURPOSE[context] || PURPOSE.request}. `
    + `It is used for that purpose and for purposes the law allows, and is shared only with the contractors and other authorities who need it to do that work, or where the law requires. `
    + `If you do not give us the information we ask for, we may not be able to help. `
    + `You can ask to see and correct the information we hold about you. We handle it under ${law}. `
    + `Our privacy policy explains how, and how to contact our privacy officer or make a complaint.`;
}

@Injectable()
export class PrivacyNoticeService {
  constructor(private readonly tenant: TenantService) {}

  private async council(council: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT name, jurisdiction FROM platform.council WHERE upper(code)=upper($1) LIMIT 1`, [council]).catch(() => [] as any[]);
    const j = String(r?.jurisdiction || '').trim().toUpperCase();
    const state = ['VIC', 'VICTORIA'].includes(j) ? 'VIC' : ['WA', 'WESTERN AUSTRALIA'].includes(j) ? 'WA' : ['NSW', 'NEW SOUTH WALES'].includes(j) ? 'NSW' : j;
    return { name: r?.name || 'The council', state };
  }

  async forResident(council: string, context: string) {
    const ctx = (NOTICE_CONTEXTS as readonly string[]).includes(context) ? context : 'request';
    const [row] = await this.tenant.query<any>(council, `SELECT body FROM property.privacy_notice WHERE context=$1`, [ctx]);
    const c = await this.council(council);
    return { context: ctx, body: row?.body || defaultNotice(ctx, c.state, c.name), isDefault: !row };
  }

  async list(council: string) {
    const c = await this.council(council);
    const rows = await this.tenant.query<any>(council, `SELECT context, body, updated_at AS "updatedAt" FROM property.privacy_notice`);
    return {
      state: c.state,
      notices: NOTICE_CONTEXTS.map((ctx) => {
        const r = rows.find((x: any) => x.context === ctx);
        return { context: ctx, body: r?.body || null, updatedAt: r?.updatedAt || null, defaultBody: defaultNotice(ctx, c.state, c.name) };
      }),
    };
  }

  async save(council: string, user: string | null, context: string, body: string | null) {
    if (!(NOTICE_CONTEXTS as readonly string[]).includes(context)) throw new BadRequestException('A notice is for registration, a request or a complaint.');
    const text = String(body ?? '').trim();
    await this.tenant.withUser(council, user, (c) => text
      ? c.query(`INSERT INTO property.privacy_notice (context, body, updated_by) VALUES ($1,$2,$3) ON CONFLICT (context) DO UPDATE SET body=EXCLUDED.body, updated_at=now(), updated_by=EXCLUDED.updated_by`, [context, text.slice(0, 4000), user])
      : c.query(`DELETE FROM property.privacy_notice WHERE context=$1`, [context]));
    return this.list(council);
  }
}
