import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { validateScreen, computeFieldStates, collectFields, Node, Rule } from './lowcode.rules';
import { checkStrokes, deviceOf, sha256, strokesToPng } from '../signing/signature-png';

/**
 * LowcodeService — the metadata API for configurable SCREENS.
 *
 * Admin side: list / read / save-draft / validate / publish / rollback / history.
 * Runtime side: return the PUBLISHED version only (unless previewing), and accept
 * validated submissions. All metadata is validated against the allow-list before
 * it can be saved or published; the runtime never receives unpublished drafts.
 */
@Injectable()
export class LowcodeService {
  constructor(private readonly tenant: TenantService) {}

  // ---- Admin: read ----------------------------------------------------------
  listScreens(council: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.key, s.name, s.screen_type AS "screenType", s.entity_code AS "entityCode",
              s.description, s.is_active AS "isActive", s.resident_facing AS "residentFacing", s.updated_at AS "updatedAt",
              (SELECT version FROM meta.screen_version v WHERE v.screen_id=s.id AND v.state='published') AS "publishedVersion",
              (SELECT version FROM meta.screen_version v WHERE v.screen_id=s.id AND v.state='draft')     AS "draftVersion"
         FROM meta.screen s ORDER BY s.name`);
  }

  async getScreen(council: string, key: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT id, key, name, screen_type AS "screenType", entity_code AS "entityCode", description,
              is_active AS "isActive", resident_facing AS "residentFacing"
         FROM meta.screen WHERE key=$1`, [key]))[0];
    if (!s) throw new NotFoundException('Screen not found');
    const versions = await this.tenant.query<any>(council,
      `SELECT version, state, layout, rules, notes, published_at AS "publishedAt", created_at AS "createdAt"
         FROM meta.screen_version WHERE screen_id=$1 ORDER BY version DESC`, [s.id]);
    return { ...s, draft: versions.find((v) => v.state === 'draft') || null, published: versions.find((v) => v.state === 'published') || null, versions };
  }

  history(council: string, key: string) {
    return this.tenant.query(council,
      `SELECT v.version, v.state, v.notes, v.published_at AS "publishedAt", v.created_at AS "createdAt"
         FROM meta.screen_version v JOIN meta.screen s ON s.id=v.screen_id
        WHERE s.key=$1 ORDER BY v.version DESC`, [key]);
  }

  /** Validate a proposed layout + rules without saving. */
  validate(_council: string, dto: any) {
    return validateScreen(dto?.layout, dto?.rules);
  }

  // ---- Admin: write ---------------------------------------------------------
  /** Create/update the single working DRAFT for a screen (validated). */
  async saveDraft(council: string, userId: string | null, dto: any) {
    const key = String(dto?.key || '').trim();
    if (!/^[a-z][a-z0-9_]*$/i.test(key)) throw new BadRequestException('A screen key (letters, numbers, underscore) is required');
    const v = validateScreen(dto?.layout, dto?.rules ?? []);
    if (!v.ok) throw new BadRequestException({ message: 'The screen metadata is not valid', errors: v.errors });

    return this.tenant.withUser(council, userId, async (c) => {
      let screen = (await c.query(`SELECT id FROM meta.screen WHERE key=$1`, [key])).rows[0];
      if (!screen) {
        screen = (await c.query(
          /* A NEW SCREEN IS INTERNAL UNTIL SOMEBODY SAYS OTHERWISE, which is
             why an omitted key means false here rather than true. Before
             migration 0283 there was no question to answer and every published
             screen was served to residents. */
          `INSERT INTO meta.screen (key, name, screen_type, entity_code, description, resident_facing, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`,
          [key, dto.name || key, dto.screenType || 'form', dto.entityCode || null, dto.description || null,
           dto.residentFacing === true, userId])).rows[0];
      } else {
        // COALESCE, so a caller that does not mention the audience leaves the
        // administrator's decision alone rather than reverting it.
        await c.query(`UPDATE meta.screen SET name=COALESCE($2,name), description=COALESCE($3,description),
                         resident_facing=COALESCE($5, resident_facing), updated_by=$4 WHERE id=$1`,
          [screen.id, dto.name || null, dto.description || null, userId,
           dto.residentFacing == null ? null : dto.residentFacing === true]);
      }
      const existing = (await c.query(`SELECT id FROM meta.screen_version WHERE screen_id=$1 AND state='draft'`, [screen.id])).rows[0];
      const layout = JSON.stringify(dto.layout);
      const rules = JSON.stringify(dto.rules ?? []);
      if (existing) {
        await c.query(`UPDATE meta.screen_version SET layout=$2::jsonb, rules=$3::jsonb, notes=$4 WHERE id=$1`, [existing.id, layout, rules, dto.notes || null]);
      } else {
        const nextVer = (await c.query(`SELECT COALESCE(max(version),0)+1 AS n FROM meta.screen_version WHERE screen_id=$1`, [screen.id])).rows[0].n;
        await c.query(
          `INSERT INTO meta.screen_version (screen_id, version, state, layout, rules, notes, created_by)
           VALUES ($1,$2,'draft',$3::jsonb,$4::jsonb,$5,$6)`,
          [screen.id, nextVer, layout, rules, dto.notes || null, userId]);
      }
      return { key };
    }).then(() => this.getScreen(council, key));
  }

  /** Publish the current draft: archive the live version, promote the draft. */
  async publish(council: string, userId: string | null, key: string, notes?: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const screen = (await c.query(`SELECT id FROM meta.screen WHERE key=$1`, [key])).rows[0];
      if (!screen) throw new NotFoundException('Screen not found');
      const draft = (await c.query(`SELECT id, version, layout, rules FROM meta.screen_version WHERE screen_id=$1 AND state='draft'`, [screen.id])).rows[0];
      if (!draft) throw new BadRequestException('There is no draft to publish');
      const v = validateScreen(draft.layout, draft.rules);
      if (!v.ok) throw new BadRequestException({ message: 'Cannot publish invalid metadata', errors: v.errors });
      await c.query(`UPDATE meta.screen_version SET state='archived' WHERE screen_id=$1 AND state='published'`, [screen.id]);
      await c.query(`UPDATE meta.screen_version SET state='published', published_at=now(), published_by=$2, notes=COALESCE($3,notes) WHERE id=$1`, [draft.id, userId, notes || null]);
      return { key, version: draft.version };
    });
  }

  /** Roll back to a prior version by cloning it into a new published version. */
  async rollback(council: string, userId: string | null, key: string, toVersion: number) {
    return this.tenant.withUser(council, userId, async (c) => {
      const screen = (await c.query(`SELECT id FROM meta.screen WHERE key=$1`, [key])).rows[0];
      if (!screen) throw new NotFoundException('Screen not found');
      const src = (await c.query(`SELECT layout, rules FROM meta.screen_version WHERE screen_id=$1 AND version=$2`, [screen.id, toVersion])).rows[0];
      if (!src) throw new NotFoundException(`Version ${toVersion} not found`);
      // A rollback discards any open draft, then publishes a clone of the target.
      await c.query(`DELETE FROM meta.screen_version WHERE screen_id=$1 AND state='draft'`, [screen.id]);
      await c.query(`UPDATE meta.screen_version SET state='archived' WHERE screen_id=$1 AND state='published'`, [screen.id]);
      const nextVer = (await c.query(`SELECT COALESCE(max(version),0)+1 AS n FROM meta.screen_version WHERE screen_id=$1`, [screen.id])).rows[0].n;
      await c.query(
        `INSERT INTO meta.screen_version (screen_id, version, state, layout, rules, notes, created_by, published_by, published_at)
         VALUES ($1,$2,'published',$3::jsonb,$4::jsonb,$5,$6,$6,now())`,
        [screen.id, nextVer, JSON.stringify(src.layout), JSON.stringify(src.rules), `Rolled back to v${toVersion}`, userId]);
      return { key, version: nextVer, rolledBackFrom: toVersion };
    });
  }

  /** Take a screen off the runtime (archive its published version). Reversible
   *  by publishing again or rolling back — nothing is deleted. */
  async unpublish(council: string, userId: string | null, key: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const screen = (await c.query(`SELECT id FROM meta.screen WHERE key=$1`, [key])).rows[0];
      if (!screen) throw new NotFoundException('Screen not found');
      const r = await c.query(`UPDATE meta.screen_version SET state='archived' WHERE screen_id=$1 AND state='published'`, [screen.id]);
      if (!r.rowCount) throw new BadRequestException('This screen is not currently published');
      return { key, unpublished: true };
    });
  }

  /** Permanently delete a screen and all its versions + submissions. */
  async remove(council: string, userId: string | null, key: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`DELETE FROM meta.screen WHERE key=$1 RETURNING id`, [key]);
      if (!r.rowCount) throw new NotFoundException('Screen not found');
      return { key, deleted: true };
    });
  }

  /**
   * What people have actually submitted through one screen.
   *
   * Every published form was write-only until now: a resident could fill in
   * "Report a Complaint" and no screen, endpoint or export in the system could
   * read it back. A form nobody can read is worse than no form at all — it
   * takes a complaint and loses it while telling the resident it was sent.
   *
   * Answers carry the LABEL of each field as well as its key, taken from the
   * version of the screen that was actually submitted, so a form since
   * redesigned still reads correctly against its old entries.
   */
  async submissions(council: string, key: string, opts: { limit?: number } = {}) {
    const limit = Math.max(1, Math.min(Number(opts.limit) || 200, 1000));
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.version, s.data, s.created_at AS "submittedAt", s.stage, s.outcome, s.closed_at AS "closedAt",
              cu.full_name AS "submittedByCustomer", cu.email AS "customerEmail",
              u.display_name AS "submittedByUser"
         FROM meta.screen_submission s
         LEFT JOIN property.customer cu ON cu.id = s.submitted_by_customer
         LEFT JOIN platform.app_user u ON u.id = s.submitted_by_user
        WHERE s.screen_key=$1
        ORDER BY s.created_at DESC
        LIMIT ${limit}`, [key]);
    // One lookup per version present, not one per row: a busy form has hundreds
    // of submissions and only a handful of versions between them.
    const labels = new Map<number, Map<string, string>>();
    for (const v of [...new Set(rows.map((r) => r.version))]) {
      const def = (await this.tenant.query<any>(council,
        `SELECT sv.layout FROM meta.screen_version sv JOIN meta.screen sc ON sc.id=sv.screen_id
          WHERE sc.key=$1 AND sv.version=$2`, [key, v]))[0];
      const map = new Map<string, string>();
      for (const f of collectFields(def?.layout as Node)) map.set(f.key as string, f.label || (f.key as string));
      labels.set(v, map);
    }
    return rows.map((r) => ({
      id: r.id, version: r.version, submittedAt: r.submittedAt, stage: r.stage || null, outcome: r.outcome || null, closedAt: r.closedAt || null,
      signatureFields: Object.entries(r.data || {}).filter(([, v]) => v && typeof v === 'object' && (v as any).signedBy).map(([k]) => k),
      submittedBy: r.submittedByCustomer || r.submittedByUser || 'Anonymous',
      submittedByKind: r.submittedByCustomer ? 'resident' : r.submittedByUser ? 'staff' : 'anonymous',
      customerEmail: r.customerEmail || null,
      answers: Object.entries(r.data || {}).map(([k, value]) => ({
        key: k,
        label: labels.get(r.version)?.get(k) || k,
        value: Array.isArray(value) ? value.join(', ') : value === true ? 'Yes' : value === false ? 'No'
          : value && typeof value === 'object' && (value as any).signedBy ? `Signed by ${(value as any).signedBy} (${(value as any).method}) on ${new Date((value as any).signedAt).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}` : String(value ?? ''),
      })),
    }));
  }

  // ---- Runtime --------------------------------------------------------------
  /** Screens available to render at runtime (published only). */
  /* `residentOnly` is what keeps an INTERNAL screen off the resident app. It
     used to be unaskable: the portal called this method and got every published
     screen, so an administrator's internal dashboard, list or search screen was
     listed, rendered and submittable by any signed-in resident. The staff
     runtime passes nothing and still sees everything, gated on `lowcode.run`;
     the portal passes true. See migration 0283. */
  publishedList(council: string, opts: { residentOnly?: boolean } = {}) {
    return this.tenant.query(council,
      `SELECT s.key, s.name, s.screen_type AS "screenType", v.version
         FROM meta.screen s JOIN meta.screen_version v ON v.screen_id=s.id AND v.state='published'
        WHERE s.is_active AND ($1::boolean IS NOT TRUE OR s.resident_facing) ORDER BY s.name`,
      [opts.residentOnly === true]);
  }

  /** The published definition for one screen (or null). Never returns a draft. */
  async published(council: string, key: string, opts: { draft?: boolean; residentOnly?: boolean } = {}) {
    const state = opts.draft ? 'draft' : 'published';
    const row = (await this.tenant.query<any>(council,
      `SELECT s.id, s.key, s.name, s.screen_type AS "screenType", v.version, v.layout, v.rules
         FROM meta.screen s JOIN meta.screen_version v ON v.screen_id=s.id AND v.state=$2
        WHERE s.key=$1 AND s.is_active AND ($3::boolean IS NOT TRUE OR s.resident_facing)`,
      [key, state, opts.residentOnly === true]))[0];
    // The same sentence whether the screen does not exist or is not for
    // residents, so the response cannot be used to enumerate a council's
    // internal screen keys.
    if (!row) throw new NotFoundException('This screen is not available');
    return { key: row.key, name: row.name, screenType: row.screenType, version: row.version, layout: row.layout, rules: row.rules };
  }

  /**
   * Validate + store a submission from a metadata-rendered form. The conditional
   * rules are re-evaluated on the SERVER (authoritative) so a client can't bypass
   * "required unless anonymous" style logic. Only known fields are stored.
   */
  async submit(council: string, key: string, data: Record<string, any>, who: { customerId?: string | null; userId?: string | null }, opts: { residentOnly?: boolean; meta?: { ip?: string | null; ua?: string | null; sessionId?: string | null } } = {}) {
    // The submit path resolves the screen through the SAME predicate as the
    // read, so a resident cannot post into an internal screen's inbox by
    // naming a key they were never shown.
    const def = await this.published(council, key, { residentOnly: opts.residentOnly === true });
    const layout = def.layout as Node;
    const rules = (def.rules || []) as Rule[];
    const fields = collectFields(layout);
    const states = computeFieldStates(layout, rules, data || {});
    const errors: string[] = [];
    const clean: Record<string, any> = {};
    const signatures: Array<{ key: string; value: any }> = [];
    for (const f of fields) {
      const k = f.key as string;
      const st = states[k];
      if (!st.visible) continue;                 // hidden fields aren't collected
      const val = (data || {})[k];
      const empty = val === undefined || val === null || (typeof val === 'string' && val.trim() === '') || val === false;
      if (st.required && empty) errors.push(`${f.label || k} is required`);
      /* A signature (build 45): drawn strokes or a typed name, and the signer's agreement. */
      if (f.type === 'signature' && !empty) {
        const sv = val || {};
        if (sv.agree !== true) errors.push(`${f.label || k}: tick to agree that this is your signature`);
        else if (sv.method === 'typed') { if (!String(sv.typedName || '').trim()) errors.push(`${f.label || k}: type your full name to sign`); }
        else { const bad = checkStrokes(sv.strokes, sv.width, sv.height); if (bad) errors.push(`${f.label || k}: ${bad}`); }
        if (!errors.length) signatures.push({ key: k, value: sv });
        continue;
      }
      if ((f.type === 'select' || f.type === 'radio') && val !== undefined && val !== null && String(val) !== '' && !(f.options || []).includes(String(val))) {
        errors.push(`${f.label || k}: "${val}" is not an allowed option`);
      }
      if (!empty) clean[k] = val;
    }
    if (errors.length) throw new BadRequestException({ message: 'Please fix the highlighted fields', errors });

    const screen = (await this.tenant.query<any>(council, `SELECT id FROM meta.screen WHERE key=$1`, [key]))[0];
    /* Each signature records who signed, when, from where and on what, and a
       hash over the answers given with it, so a later change to the answers or
       the signature shows. The drawing is kept beside the submission. */
    const ip = opts.meta?.ip ? String(opts.meta.ip).slice(0, 80) : null;
    const device = deviceOf(opts.meta?.ua);
    const signedAt = new Date();
    const canonical = JSON.stringify(Object.keys(clean).sort().map((k) => [k, clean[k]]));
    let signer: string | null = null;
    if (signatures.length) {
      signer = who.customerId ? (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [who.customerId]))[0]?.full_name
        : who.userId ? (await this.tenant.query<any>(council, `SELECT display_name FROM platform.app_user WHERE id=$1`, [who.userId]))[0]?.display_name : null;
    }
    const sigRows: Array<{ key: string; name: string; method: string; png: Buffer | null; hash: string }> = [];
    for (const sg of signatures) {
      const method = sg.value.method === 'typed' ? 'typed' : 'drawn';
      const name = String(sg.value.typedName || sg.value.name || signer || 'Signer').trim().slice(0, 160);
      const png = method === 'drawn' ? strokesToPng(sg.value.strokes, Number(sg.value.width), Number(sg.value.height)) : null;
      const hash = sha256([canonical, sg.key, name, signedAt.toISOString(), method, png ? sha256(png) : name, ip || '', device || ''].join('|'));
      clean[sg.key] = { signedBy: name, method, signedAt: signedAt.toISOString(), hash };
      sigRows.push({ key: sg.key, name, method, png, hash });
    }
    const row = await this.tenant.withUser(council, who.userId || null, async (c) => {
      const r = (await c.query(
        `INSERT INTO meta.screen_submission (screen_id, screen_key, version, data, submitted_by_customer, submitted_by_user, session_id)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING id`,
        [screen.id, key, def.version, JSON.stringify(clean), who.customerId || null, who.userId || null, /^[0-9a-f-]{36}$/i.test(String(opts.meta?.sessionId || '')) ? opts.meta!.sessionId : null])).rows[0];
      await c.query(`INSERT INTO meta.screen_submission_stage (submission_id, stage, note) VALUES ($1,'Received','Submitted.')`, [r.id]);
      /* Build 45 (FRM-07): the session's "sent" event, so completion counts what really arrived. */
      if (/^[0-9a-f-]{36}$/i.test(String(opts.meta?.sessionId || ''))) await c.query(`INSERT INTO meta.screen_event (screen_key, version, session_id, event, channel) VALUES ($1,$2,$3,'submit',$4)`, [key, def.version, opts.meta!.sessionId, who.customerId ? 'app' : 'staff']);
      for (const sg of sigRows) await c.query(`INSERT INTO meta.screen_signature (submission_id, field, signer_name, method, signature_png, signed_at, ip, device, hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [r.id, sg.key, sg.name, sg.method, sg.png, signedAt, ip, device, sg.hash]);
      return r;
    });
    return { ok: true, id: row.id, signatures: sigRows.map((sg) => ({ field: sg.key, signedBy: sg.name, hash: sg.hash })) };
  }
}
