import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * SUB-BRANDS (SRV-06 and MKT-06, build 44; migration 0506)
 *
 * A council runs things under other names: an aquatic and leisure centre, a
 * gallery, a museum. Each sub-brand here has its own logo, colours, email
 * header and footer, sender name and address, and message templates, and the
 * segments, mail-outs, newsletters and surveys that belong to it carry it.
 *
 * SCOPED ADMINISTRATORS. An officer named against one or more sub-brands
 * (property.sub_brand_admin) sees and manages only those brands' segments,
 * mail-outs and surveys. They do not see the council's corporate lists, and
 * anything they create is put in their brand whether or not they chose one.
 * An officer named against none is not scoped and sees everything, which is
 * every officer until a council names somebody.
 *
 * `scope()` answers null for "not scoped" and a list of brand ids otherwise.
 * `visible()` is the SQL fragment every list applies; `assertMay()` is the
 * check every read and write of one record applies.
 * ===========================================================================*/

export type Scope = string[] | null;
const HEX = /^#[0-9A-Fa-f]{6}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txt = (v: any, n = 500) => { const s = String(v ?? '').trim(); return s ? s.slice(0, n) : null; };
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
export const SUB_BRAND_LOGO_CID = 'subbrand-logo';

/* Header and footer are written by staff and go into email. Only simple text
   formatting survives: no scripts, no styles, no event handlers, no remote
   images (nothing in a message this product sends fetches anything). */
export function cleanFragment(html: string | null): string | null {
  if (!html) return null;
  let s = String(html).slice(0, 20000);
  s = s.replace(/<\s*(script|style|iframe|object|embed|link|meta|form)[\s\S]*?(<\s*\/\s*\1\s*>|$)/gi, '');
  s = s.replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  s = s.replace(/<img\b[^>]*>/gi, '');
  s = s.replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1="#"');
  return s.trim() || null;
}

@Injectable()
export class SubBrandsService {
  constructor(private readonly tenant: TenantService) {}

  async scope(council: string, userId: string | null): Promise<Scope> {
    if (!userId || !UUID.test(userId)) return null;
    const rows = await this.tenant.query<{ id: string }>(council,
      `SELECT a.sub_brand_id AS id FROM property.sub_brand_admin a JOIN property.sub_brand b ON b.id=a.sub_brand_id WHERE a.user_id=$1`, [userId]);
    return rows.length ? rows.map((r) => r.id) : null;
  }

  /** SQL for "this row's brand is one the officer may see". `$n` is the scope parameter. */
  visible(col: string, scope: Scope, param: number): string {
    return scope ? `${col} = ANY($${param}::uuid[])` : 'true';
  }

  assertMay(scope: Scope, brandId: string | null | undefined, what = 'this') {
    if (!scope) return;
    if (!brandId || !scope.includes(brandId)) throw new NotFoundException(`${what[0].toUpperCase()}${what.slice(1)} was not found.`);
  }

  /** The brand a scoped officer's new record goes into: the one asked for if it is theirs, else their first. */
  brandFor(scope: Scope, asked: any): string | null {
    const a = UUID.test(String(asked || '')) ? String(asked) : null;
    if (!scope) return a;
    if (a && scope.includes(a)) return a;
    if (a) throw new ForbiddenException('You manage a different brand, so you cannot put this in that one.');
    return scope[0];
  }

  private shape = (r: any) => ({
    id: r.id, code: r.code, name: r.name, primaryColour: r.primary_colour, accentColour: r.accent_colour, hasLogo: !!r.has_logo,
    emailHeader: r.email_header, emailFooter: r.email_footer, senderName: r.sender_name, senderAddress: r.sender_address, replyTo: r.reply_to,
    website: r.website, templates: r.templates || [], isActive: r.is_active, admins: r.admins || [],
    segments: r.segments ?? 0, campaigns: r.campaigns ?? 0, surveys: r.surveys ?? 0,
  });

  async list(council: string, userId: string | null) {
    const scope = await this.scope(council, userId);
    const rows = await this.tenant.query<any>(council,
      `SELECT b.*, b.logo IS NOT NULL AS has_logo,
              (SELECT coalesce(json_agg(json_build_object('userId', u.id, 'name', u.display_name) ORDER BY u.display_name), '[]')
                 FROM property.sub_brand_admin a JOIN platform.app_user u ON u.id=a.user_id WHERE a.sub_brand_id=b.id) AS admins,
              (SELECT count(*)::int FROM property.community_segment s WHERE s.sub_brand_id=b.id) AS segments,
              (SELECT count(*)::int FROM property.community_campaign m WHERE m.sub_brand_id=b.id) AS campaigns,
              (SELECT count(*)::int FROM property.svy_survey v WHERE v.sub_brand_id=b.id) AS surveys
         FROM property.sub_brand b WHERE ${this.visible('b.id', scope, 1)} ORDER BY b.name`, scope ? [scope] : []);
    return { scoped: !!scope, brands: rows.map(this.shape) };
  }

  /** A short list for pickers: id, name, colours. Scoped to what the officer may use. */
  async options(council: string, userId: string | null) {
    const scope = await this.scope(council, userId);
    const rows = await this.tenant.query<any>(council,
      `SELECT id, name, primary_colour AS "primaryColour" FROM property.sub_brand WHERE is_active AND ${this.visible('id', scope, 1)} ORDER BY name`, scope ? [scope] : []);
    return { scoped: !!scope, brands: rows };
  }

  async get(council: string, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('That brand was not found.');
    const [r] = await this.tenant.query<any>(council, `SELECT b.*, b.logo IS NOT NULL AS has_logo FROM property.sub_brand b WHERE b.id=$1`, [id]);
    if (!r) throw new NotFoundException('That brand was not found.');
    return r;
  }

  async save(council: string, userId: string | null, dto: any) {
    const scope = await this.scope(council, userId);
    if (scope && !dto?.id) throw new ForbiddenException('Only an officer who is not limited to one brand can add a brand.');
    if (dto?.id) this.assertMay(scope, dto.id, 'that brand');
    const name = txt(dto?.name, 120); if (!name) throw new BadRequestException('A brand needs a name.');
    const code = String(dto?.code || name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 20);
    if (code.length < 2) throw new BadRequestException('A brand needs a short code of at least two letters.');
    const primary = HEX.test(String(dto?.primaryColour)) ? dto.primaryColour : '#2A878E';
    const accent = HEX.test(String(dto?.accentColour)) ? dto.accentColour : '#F06842';
    const sender = txt(dto?.senderAddress, 200);
    if (sender && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sender)) throw new BadRequestException('The sender address is not an email address.');
    const reply = txt(dto?.replyTo, 200);
    if (reply && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(reply)) throw new BadRequestException('The reply address is not an email address.');
    const templates = Array.isArray(dto?.templates) ? dto.templates.filter((t: any) => txt(t?.name)).slice(0, 40)
      .map((t: any) => ({ name: txt(t.name, 120), subject: txt(t.subject, 300), body: txt(t.body, 20000) })) : [];
    const vals = [name, primary, accent, cleanFragment(dto?.emailHeader ?? null), cleanFragment(dto?.emailFooter ?? null), txt(dto?.senderName, 120), sender, reply,
      txt(dto?.website, 300), JSON.stringify(templates), dto?.isActive !== false];
    return this.tenant.withUser(council, userId, async (c) => {
      if (dto?.id) {
        const r = await c.query(`UPDATE property.sub_brand SET name=$2, primary_colour=$3, accent_colour=$4, email_header=$5, email_footer=$6, sender_name=$7,
          sender_address=$8, reply_to=$9, website=$10, templates=$11::jsonb, is_active=$12 WHERE id=$1 RETURNING id`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('That brand was not found.');
        return { id: dto.id, name };
      }
      const dup = await c.query(`SELECT 1 FROM property.sub_brand WHERE code=$1`, [code]);
      if (dup.rowCount) throw new BadRequestException(`There is already a brand with the code ${code}.`);
      const r = await c.query(`INSERT INTO property.sub_brand (code, name, primary_colour, accent_colour, email_header, email_footer, sender_name, sender_address, reply_to, website, templates, is_active, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) RETURNING id`, [code, ...vals, userId]);
      return { id: r.rows[0].id, name };
    });
  }

  async saveLogo(council: string, userId: string | null, id: string, dto: any) {
    const scope = await this.scope(council, userId); this.assertMay(scope, id, 'that brand');
    if (dto?.remove === true) {
      await this.tenant.withUser(council, userId, (c) => c.query(`UPDATE property.sub_brand SET logo=NULL, logo_type=NULL WHERE id=$1`, [id]));
      return { ok: true, hasLogo: false };
    }
    const type = String(dto?.contentType || '');
    if (!['image/png', 'image/jpeg', 'image/svg+xml'].includes(type)) throw new BadRequestException('The logo must be a PNG, JPEG or SVG picture.');
    const buf = Buffer.from(String(dto?.dataBase64 || ''), 'base64');
    if (!buf.length || buf.length > 512 * 1024) throw new BadRequestException('The logo must be a picture of up to 512 KB.');
    if (type === 'image/svg+xml' && /<script|on\w+\s*=|javascript:/i.test(buf.toString('utf8'))) throw new BadRequestException('That SVG contains a script, so it cannot be used as a logo.');
    await this.tenant.withUser(council, userId, (c) => c.query(`UPDATE property.sub_brand SET logo=$2, logo_type=$3 WHERE id=$1`, [id, buf, type]));
    return { ok: true, hasLogo: true };
  }

  async logo(council: string, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('No logo.');
    const [r] = await this.tenant.query<any>(council, `SELECT logo, logo_type FROM property.sub_brand WHERE id=$1 AND logo IS NOT NULL`, [id]);
    if (!r) throw new NotFoundException('No logo.');
    return { data: r.logo as Buffer, contentType: r.logo_type as string };
  }

  async setAdmins(council: string, userId: string | null, id: string, userIds: any[]) {
    const scope = await this.scope(council, userId);
    if (scope) throw new ForbiddenException('Only an officer who is not limited to one brand can choose who manages a brand.');
    await this.get(council, id);
    const ids = (Array.isArray(userIds) ? userIds : []).map(String).filter((x) => UUID.test(x));
    if (userId && ids.includes(userId)) throw new BadRequestException('You cannot limit yourself to one brand: you would lose sight of the others, including this setting. Ask another administrator.');
    return this.tenant.withUser(council, userId, async (c) => {
      await c.query(`DELETE FROM property.sub_brand_admin WHERE sub_brand_id=$1 AND NOT (user_id = ANY($2::uuid[]))`, [id, ids]);
      for (const u of ids) await c.query(`INSERT INTO property.sub_brand_admin (user_id, sub_brand_id, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [u, id, userId]);
      return { ok: true, admins: ids.length };
    });
  }

  async staff(council: string) {
    return this.tenant.query(council, `SELECT id, display_name AS name FROM platform.app_user WHERE is_active ORDER BY display_name LIMIT 2000`);
  }

  /**
   * An email in a brand's livery: its header, the message, its footer, the
   * logo as an inline attachment, and its sender. A message with no brand is
   * returned unchanged, for the council's own letterhead to wrap as before.
   */
  async renderEmail(council: string, brandId: string | null, msg: { subject: string; html: string }, extraFooter = '') {
    if (!brandId) return { subject: msg.subject, html: msg.html + extraFooter, attachments: [] as any[], fromName: undefined as string | undefined, fromEmail: undefined as string | undefined, replyTo: undefined as string | undefined };
    const b = await this.get(council, brandId);
    const logo = b.logo ? `<img src="cid:${SUB_BRAND_LOGO_CID}" alt="${esc(b.name)}" style="max-height:56px;max-width:220px;display:block" />` : `<div style="font:bold 20px Arial,sans-serif;color:#ffffff">${esc(b.name)}</div>`;
    const html = `<!doctype html><html lang="en"><body style="margin:0;padding:0;background:#f4f4f4">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4"><tr><td align="center" style="padding:16px">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;font-family:Arial,sans-serif;color:#1f2933">
<tr><td style="background:${b.primary_colour};padding:16px 20px">${logo}</td></tr>
<tr><td style="height:4px;background:${b.accent_colour};line-height:4px;font-size:4px">&nbsp;</td></tr>
${b.email_header ? `<tr><td style="padding:16px 20px 0;font-size:14px">${b.email_header}</td></tr>` : ''}
<tr><td style="padding:16px 20px;font-size:14px;line-height:1.5">${msg.html}</td></tr>
<tr><td style="padding:14px 20px;border-top:3px solid ${b.primary_colour};font-size:12px;color:#52606d">${b.email_footer || esc(b.name)}${extraFooter}</td></tr>
</table></td></tr></table></body></html>`;
    const attachments = b.logo ? [{ filename: `logo.${b.logo_type === 'image/png' ? 'png' : b.logo_type === 'image/jpeg' ? 'jpg' : 'svg'}`, content: b.logo, contentType: b.logo_type, cid: SUB_BRAND_LOGO_CID }] : [];
    return { subject: msg.subject, html, attachments, fromName: b.sender_name || b.name, fromEmail: b.sender_address || undefined, replyTo: b.reply_to || undefined };
  }
}
