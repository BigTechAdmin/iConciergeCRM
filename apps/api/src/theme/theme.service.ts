import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { themePreviewTicketKey } from '../common/ticket-keys';
import { THEME_CONCEPTS, THEME_SCHEMA_VERSION, STAFF_DEFAULTS, RESIDENT_DEFAULTS, validateTheme, staffKind, residentKind, FIXED } from './theme.schema';
import { RESIDENT_THEME_DEFAULTS } from './resident-tokens.generated';
import { environment } from '../config/environment';

/* =============================================================================
 * THE COUNCIL THEME: held, checked, approved by a second person, published,
 * and restorable (Styling Migration R2 and R5).
 *
 * Both apps ask for the PUBLISHED version only. A draft, a version in test and
 * an approved-but-not-published version are visible to the editor and, for an
 * in-test version, to a staff member holding a preview ticket, and to nobody
 * else. With nothing published, the answer is an empty document and both apps
 * use the defaults they shipped with.
 * ===========================================================================*/

type Actor = { id?: string | null; displayName?: string | null; username?: string | null } | null;

/** The newest theme schema each resident app version can read. An app older
 *  than every entry reads schema 1, which is every app shipped so far. */
const APP_SCHEMA: Array<{ minAppVersion: string; schema: number }> = [{ minAppVersion: '0.0.0', schema: 1 }];

function cmpVersion(a: string, b: string): number {
  const pa = String(a || '0').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
  return 0;
}
export function schemaForApp(appVersion?: string | null, declared?: string | number | null): number {
  if (declared != null && Number(declared) >= 1) return Math.min(Number(declared), THEME_SCHEMA_VERSION);
  let s = 1;
  for (const e of APP_SCHEMA) if (cmpVersion(appVersion || '0', e.minAppVersion) >= 0) s = Math.max(s, e.schema);
  return Math.min(s, THEME_SCHEMA_VERSION);
}

const COLS = `id, version, stage, schema_version AS "schemaVersion", tokens, reason, validation, regression,
  restored_from AS "restoredFrom", author_id AS "authorId", author_name AS "authorName", created_at AS "createdAt",
  updated_at AS "updatedAt", submitted_at AS "submittedAt", approver_id AS "approverId", approver_name AS "approverName",
  approved_at AS "approvedAt", published_by AS "publishedBy", published_by_name AS "publishedByName", published_at AS "publishedAt"`;

@Injectable()
export class ThemeService {
  constructor(private readonly tenant: TenantService) {}

  private who(u: Actor) { return { id: u?.id || null, name: u?.displayName || u?.username || 'Unknown' }; }

  private clean(tokens: any) {
    const t = tokens && typeof tokens === 'object' ? tokens : {};
    return { schemaVersion: THEME_SCHEMA_VERSION, staff: { ...(t.staff || {}) }, resident: { ...(t.resident || {}) } };
  }

  /** Values the same as the shipped default are dropped, so a document holds
   *  only what the council actually changed and a reset is a deletion. */
  private minimise(doc: any) {
    const out = this.clean(doc);
    for (const [k, v] of Object.entries(out.staff)) if (String(STAFF_DEFAULTS[k]) === String(v)) delete (out.staff as any)[k];
    for (const [k, v] of Object.entries(out.resident)) if (String((RESIDENT_DEFAULTS as any)[k]) === String(v)) delete (out.resident as any)[k];
    return out;
  }

  private async event(c: any, id: string, action: string, from: string | null, to: string | null, u: Actor, note?: string | null) {
    const w = this.who(u);
    await c.query(`INSERT INTO platform.theme_version_event (version_id, action, from_stage, to_stage, note, user_id, user_name) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, action, from, to, note || null, w.id, w.name]);
  }

  async published(council: string) {
    return (await this.tenant.query<any>(council, `SELECT ${COLS} FROM platform.theme_version WHERE stage='published' LIMIT 1`).catch(() => []))[0] || null;
  }

  /**
   * What is LIVE here. In production, the published version. In the TEST
   * environment (Start-Test.bat), a version in test is live instead, which is
   * what "published to the Test environment only" means: staff try it there,
   * on a copy of production, before anybody approves it.
   */
  async live(council: string) {
    if (!environment().isProduction) {
      const t = (await this.tenant.query<any>(council, `SELECT ${COLS} FROM platform.theme_version WHERE stage IN ('in_test','approved') ORDER BY updated_at DESC LIMIT 1`).catch(() => []))[0];
      if (t) return t;
    }
    return this.published(council);
  }

  /** What the staff app applies: the published staff tokens. */
  async forStaff(council: string) {
    const p = await this.live(council);
    return { schemaVersion: THEME_SCHEMA_VERSION, version: p?.version ?? 0, id: p?.id ?? null, staff: p?.tokens?.staff || {} };
  }

  /** The same as a stylesheet, for anything that would rather link it. */
  async staffCss(council: string) {
    const t = await this.forStaff(council);
    const decl = Object.entries(t.staff).map(([k, v]) => `${k}:${v}`).join(';');
    return { css: `/* iConciergeCRM council theme, version ${t.version} */\n:root{${decl}}\n`, etag: this.etag(t) };
  }

  /**
   * What the resident app applies: the newest published version whose schema
   * the asking app can read, so an older installed app never receives a theme
   * it does not understand. A preview ticket (issued to staff in the editor)
   * answers with that in-test version instead.
   */
  async forResident(council: string, appVersion?: string | null, declaredSchema?: string | number | null, preview?: string | null) {
    const schema = schemaForApp(appVersion, declaredSchema);
    if (preview) {
      const id = this.verifyPreview(council, preview);
      if (!id) throw new ForbiddenException('That preview link has expired. Open the preview again from the theme editor.');
      const v = (await this.tenant.query<any>(council, `SELECT ${COLS} FROM platform.theme_version WHERE id=$1 AND stage IN ('in_test','approved')`, [id]))[0];
      if (!v) throw new NotFoundException('That theme is no longer in test.');
      return { schemaVersion: v.schemaVersion, version: v.version ?? 0, id: v.id, preview: true, resident: v.tokens?.resident || {} };
    }
    if (!environment().isProduction) {
      const t = await this.live(council);
      if (t && t.stage !== 'published' && Number(t.schemaVersion) <= schema) return { schemaVersion: t.schemaVersion, version: t.version ?? 0, id: t.id, preview: true, resident: t.tokens?.resident || {} };
    }
    const rows = await this.tenant.query<any>(council,
      `SELECT ${COLS} FROM platform.theme_version WHERE stage IN ('published','superseded') AND schema_version <= $1
        ORDER BY (stage='published') DESC, published_at DESC NULLS LAST LIMIT 1`, [schema]).catch(() => []);
    const v = rows[0];
    return { schemaVersion: v?.schemaVersion ?? THEME_SCHEMA_VERSION, version: v?.version ?? 0, id: v?.id ?? null, resident: v?.tokens?.resident || {} };
  }

  etag(doc: any) { return '"' + createHash('sha256').update(JSON.stringify(doc)).digest('hex').slice(0, 24) + '"'; }

  // ---- the editor --------------------------------------------------------

  schema() {
    return {
      schemaVersion: THEME_SCHEMA_VERSION,
      concepts: THEME_CONCEPTS,
      staff: Object.entries(STAFF_DEFAULTS).filter(([name]) => !FIXED.has(name)).map(([name, value]) => ({ name, value, kind: staffKind(name) })),
      resident: Object.entries(RESIDENT_DEFAULTS).filter(([name]) => !FIXED.has(name)).map(([name, value]) => ({ name, value, kind: residentKind(name) })),
      residentDefaults: RESIDENT_THEME_DEFAULTS,
    };
  }

  async list(council: string) {
    const versions = await this.tenant.query<any>(council, `SELECT ${COLS} FROM platform.theme_version ORDER BY created_at DESC LIMIT 200`);
    const events = await this.tenant.query<any>(council,
      `SELECT version_id AS "versionId", action, from_stage AS "from", to_stage AS "to", note, user_name AS "userName", at
         FROM platform.theme_version_event ORDER BY at DESC LIMIT 500`);
    return { versions, events };
  }

  async get(council: string, id: string) {
    const v = (await this.tenant.query<any>(council, `SELECT ${COLS} FROM platform.theme_version WHERE id=$1`, [id]))[0];
    if (!v) throw new NotFoundException('Theme version not found');
    return v;
  }

  /** A new draft, starting from the published version (or from another version, or blank). */
  async createDraft(council: string, u: Actor, dto: any) {
    let base: any = {};
    if (dto?.fromId) base = (await this.get(council, String(dto.fromId))).tokens;
    else base = (await this.published(council))?.tokens || {};
    const doc = this.minimise(dto?.tokens || base);
    const w = this.who(u);
    const id = await this.tenant.withUser(council, w.id, async (c) => {
      const r = await c.query(`INSERT INTO platform.theme_version (tokens, reason, author_id, author_name, validation) VALUES ($1::jsonb,$2,$3,$4,$5::jsonb) RETURNING id`,
        [JSON.stringify(doc), dto?.reason ? String(dto.reason).slice(0, 1000) : null, w.id, w.name, JSON.stringify(validateTheme(doc))]);
      await this.event(c, r.rows[0].id, 'created', null, 'draft', u, dto?.reason);
      return r.rows[0].id as string;
    });
    return this.get(council, id);
  }

  /** Edit a draft. Anyone who may edit the theme may edit a draft; the person
   *  who last edits it is its author, so they cannot then approve it. */
  async updateDraft(council: string, u: Actor, id: string, dto: any) {
    const v = await this.get(council, id);
    if (v.stage !== 'draft') throw new BadRequestException(`Only a draft can be changed. This version is ${v.stage.replace('_', ' ')}; start a new draft from it.`);
    const doc = this.minimise(dto?.tokens ?? v.tokens);
    const w = this.who(u);
    await this.tenant.withUser(council, w.id, async (c) => {
      await c.query(`UPDATE platform.theme_version SET tokens=$2::jsonb, reason=COALESCE($3, reason), validation=$4::jsonb, author_id=$5, author_name=$6, updated_at=now() WHERE id=$1`,
        [id, JSON.stringify(doc), dto?.reason !== undefined ? String(dto.reason || '').slice(0, 1000) : null, JSON.stringify(validateTheme(doc)), w.id, w.name]);
    });
    return this.get(council, id);
  }

  validate(doc: any) { return validateTheme(this.clean(doc)); }

  private async move(council: string, u: Actor, id: string, from: string[], to: string, action: string, extra: (c: any, v: any) => Promise<void>, note?: string | null) {
    const w = this.who(u);
    return this.tenant.withUser(council, w.id, async (c) => {
      const v = (await c.query(`SELECT id, stage, author_id, tokens, regression FROM platform.theme_version WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!v) throw new NotFoundException('Theme version not found');
      if (!from.includes(v.stage)) throw new BadRequestException(`This version is ${String(v.stage).replace('_', ' ')}, so it cannot be ${action}.`);
      await extra(c, v);
      await c.query(`UPDATE platform.theme_version SET stage=$2, updated_at=now() WHERE id=$1`, [id, to]);
      await this.event(c, id, action, v.stage, to, u, note);
      return true;
    }).then(() => this.get(council, id));
  }

  /** Into test. Refused while the checks fail: a theme with unreadable text
   *  never gets as far as a preview. */
  async submit(council: string, u: Actor, id: string, note?: string) {
    return this.move(council, u, id, ['draft'], 'in_test', 'sent to test', async (c, v) => {
      const res = validateTheme(v.tokens);
      if (!res.ok) throw new BadRequestException(`This theme cannot go to test until these are fixed: ${res.errors.slice(0, 5).join(' ')}${res.errors.length > 5 ? ` (and ${res.errors.length - 5} more)` : ''}`);
      await c.query(`UPDATE platform.theme_version SET submitted_at=now(), validation=$2::jsonb WHERE id=$1`, [v.id, JSON.stringify(res)]);
    }, note);
  }

  /** Back to draft from test, to change it. Its regression report goes with it. */
  async reopen(council: string, u: Actor, id: string, note?: string) {
    return this.move(council, u, id, ['in_test', 'approved'], 'draft', 'returned to draft', async (c, v) => {
      await c.query(`UPDATE platform.theme_version SET regression=NULL, approver_id=NULL, approver_name=NULL, approved_at=NULL WHERE id=$1`, [v.id]);
    }, note);
  }

  /** The visual regression suite's report for this version (db/theme-regression.mjs). */
  async attachRegression(council: string, u: Actor, id: string, report: any) {
    const v = await this.get(council, id);
    if (v.stage !== 'in_test') throw new BadRequestException('A regression report is attached to a version in test.');
    const screens = Array.isArray(report?.screens) ? report.screens.slice(0, 200).map((s: any) => ({
      app: s.app === 'resident' ? 'resident' : 'staff', name: String(s.name || '').slice(0, 120),
      changedPixels: Number(s.changedPixels) || 0, changedPercent: Number(s.changedPercent) || 0,
      image: typeof s.image === 'string' && s.image.length < 2_500_000 && /^data:image\/png;base64,/.test(s.image) ? s.image : null,
      accepted: false,
    })) : [];
    const doc = { ranAt: new Date().toISOString(), ranBy: this.who(u).name, baseline: report?.baseline || 'published', screens };
    await this.tenant.withUser(council, this.who(u).id, async (c) => {
      await c.query(`UPDATE platform.theme_version SET regression=$2::jsonb WHERE id=$1`, [id, JSON.stringify(doc)]);
      await this.event(c, id, 'regression report attached', 'in_test', 'in_test', u, `${screens.filter((s: any) => s.changedPixels > 0).length} of ${screens.length} screens changed`);
    });
    return this.get(council, id);
  }

  /**
   * Second-person approval. Refused to the author. Refused until the checks
   * pass. Where the regression suite reported differences, the approver must
   * accept each one by name: a difference nobody looked at is a regression.
   */
  async approve(council: string, u: Actor, id: string, dto: any) {
    const w = this.who(u);
    return this.move(council, u, id, ['in_test'], 'approved', 'approved', async (c, v) => {
      if (!w.id) throw new ForbiddenException('Sign in to approve a theme.');
      if (v.author_id && v.author_id === w.id) throw new ForbiddenException('You made this change, so somebody else has to approve it.');
      const res = validateTheme(v.tokens);
      if (!res.ok) throw new BadRequestException('This theme no longer passes its checks. Return it to draft and fix it.');
      const reg = v.regression;
      if (!reg || !Array.isArray(reg.screens) || !reg.screens.length) {
        throw new BadRequestException('Run the visual regression suite on this version first (db/theme-regression.mjs, from the test environment). It renders the reference screens with this theme and lists every difference for you to accept or reject.');
      }
      const accepted = new Set<string>((dto?.acceptedScreens || []).map((x: any) => String(x)));
      const pending = reg.screens.filter((s: any) => s.changedPixels > 0 && !accepted.has(`${s.app}:${s.name}`));
      if (pending.length) throw new BadRequestException(`Accept or reject each difference first. Not yet accepted: ${pending.slice(0, 6).map((s: any) => `${s.app === 'staff' ? 'staff' : 'resident'} ${s.name}`).join(', ')}${pending.length > 6 ? ', and more' : ''}.`);
      for (const s of reg.screens) s.accepted = s.changedPixels === 0 || accepted.has(`${s.app}:${s.name}`);
      await c.query(`UPDATE platform.theme_version SET approver_id=$2, approver_name=$3, approved_at=now(), regression=$4::jsonb WHERE id=$1`, [v.id, w.id, w.name, JSON.stringify(reg)]);
    }, dto?.note);
  }

  /** Live for everybody. The version it replaces is kept as the instant rollback. */
  async publish(council: string, u: Actor, id: string, note?: string) {
    const w = this.who(u);
    return this.move(council, u, id, ['approved'], 'published', 'published', async (c, v) => {
      const prev = (await c.query(`SELECT id FROM platform.theme_version WHERE stage='published' FOR UPDATE`)).rows[0];
      if (prev) {
        await c.query(`UPDATE platform.theme_version SET stage='superseded', updated_at=now() WHERE id=$1`, [prev.id]);
        await this.event(c, prev.id, 'superseded', 'published', 'superseded', u, `Replaced by a newer version`);
      }
      const n = Number((await c.query(`SELECT COALESCE(max(version),0)+1 AS n FROM platform.theme_version`)).rows[0].n);
      await c.query(`UPDATE platform.theme_version SET version=$2, published_by=$3, published_by_name=$4, published_at=now() WHERE id=$1`, [v.id, n, w.id, w.name]);
    }, note);
  }

  /**
   * Restore an earlier published version in one step. It was approved when it
   * was first published, so it is published again as a NEW numbered version
   * that records where it came from, rather than by un-superseding the old row:
   * the history stays a true list of what was live and when. A reason is required.
   */
  async restore(council: string, u: Actor, id: string, reason: string) {
    if (!String(reason || '').trim()) throw new BadRequestException('Say why it is being restored.');
    const src = await this.get(council, id);
    if (!['superseded', 'published'].includes(src.stage) || !src.version) throw new BadRequestException('Only a version that was published can be restored.');
    if (src.stage === 'published') throw new BadRequestException('That version is already the one in use.');
    const w = this.who(u);
    const newId = await this.tenant.withUser(council, w.id, async (c) => {
      const prev = (await c.query(`SELECT id FROM platform.theme_version WHERE stage='published' FOR UPDATE`)).rows[0];
      if (prev) {
        await c.query(`UPDATE platform.theme_version SET stage='superseded', updated_at=now() WHERE id=$1`, [prev.id]);
        await this.event(c, prev.id, 'superseded', 'published', 'superseded', u, `Rolled back to version ${src.version}`);
      }
      const n = Number((await c.query(`SELECT COALESCE(max(version),0)+1 AS n FROM platform.theme_version`)).rows[0].n);
      const r = await c.query(
        `INSERT INTO platform.theme_version (version, stage, schema_version, tokens, reason, validation, regression, restored_from, author_id, author_name,
                                              approver_id, approver_name, approved_at, published_by, published_by_name, published_at)
         SELECT $2, 'published', schema_version, tokens, $3, validation, regression, id, author_id, author_name, approver_id, approver_name, approved_at, $4, $5, now()
           FROM platform.theme_version WHERE id=$1 RETURNING id`,
        [id, n, `Restored version ${src.version}: ${String(reason).slice(0, 900)}`, w.id, w.name]);
      await this.event(c, r.rows[0].id, 'restored', null, 'published', u, `From version ${src.version}: ${reason}`);
      return r.rows[0].id;
    });
    return this.get(council, newId);
  }

  async withdraw(council: string, u: Actor, id: string, note?: string) {
    return this.move(council, u, id, ['draft', 'in_test', 'approved'], 'withdrawn', 'withdrawn', async () => {}, note);
  }

  // ---- preview tickets ---------------------------------------------------

  previewTicket(council: string, id: string, minutes = 60) {
    const exp = Math.floor(Date.now() / 1000) + minutes * 60;
    const body = `${council.toUpperCase()}.${id}.${exp}`;
    const sig = createHmac('sha256', themePreviewTicketKey).update(body).digest('base64url');
    return `${id}.${exp}.${sig}`;
  }

  verifyPreview(council: string, ticket: string): string | null {
    const [id, exp, sig] = String(ticket || '').split('.');
    if (!id || !exp || !sig || Number(exp) < Date.now() / 1000) return null;
    const want = createHmac('sha256', themePreviewTicketKey).update(`${council.toUpperCase()}.${id}.${exp}`).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(want);
    return a.length === b.length && timingSafeEqual(a, b) ? id : null;
  }

  async preview(council: string, id: string) {
    const v = await this.get(council, id);
    if (!['in_test', 'approved'].includes(v.stage)) throw new BadRequestException('Only a version in test can be previewed in the resident app.');
    return { ticket: this.previewTicket(council, id), staff: v.tokens?.staff || {}, resident: v.tokens?.resident || {} };
  }
}
