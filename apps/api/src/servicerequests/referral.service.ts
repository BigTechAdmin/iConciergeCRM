import { htmlToPlainText } from '../common/html-sanitize';
import { Injectable, BadRequestException, ConflictException, NotFoundException, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EmailService } from '../email/email.service';
import { SrService } from './sr.service';

/* =============================================================================
 * ReferralService — the other authorities that own things inside the council's
 * area, and what the council does with a report that belongs to one of them.
 *
 * =============================================================================
 * WHAT THIS IS, AND THE THING IT IS CAREFUL NOT TO BE
 * =============================================================================
 * There is a well-known reporting app whose whole job is deciding WHICH of
 * several hundred organisations should receive a report, and it needs a national
 * directory, boundary data and inter-organisation reassignment to do it.
 *
 * THIS IS NOT THAT, and the difference is the point rather than a shortfall.
 * LGERP is one council's ERP. It has no business holding a national directory,
 * it cannot know where the boundary between two water authorities runs, and it
 * has no relationship with Sydney Water down which to hand anything.
 *
 * What a council DOES have is knowledge. The customer service desk knows a water
 * main in their area is Sydney Water and a streetlight on a State road is
 * Transport for NSW, because they deal with them every week. Today that
 * knowledge lives in officers' heads and on a laminated sheet behind the
 * counter, and the resident who reports a water main in the app is told to
 * "phone the council" — the one answer that cannot help them.
 *
 * So this service does three things and refuses a fourth:
 *
 *   1. Keeps the register: who owns what here, and how a resident reaches them,
 *      including the after-hours number, which is the one that matters at two in
 *      the morning.
 *   2. Points the council's OWN request types at them. That is what makes this
 *      work with no boundary data at all: the council already classifies "Water
 *      main leak" as something it does not take, and the type now names who does.
 *   3. Records that a request WAS referred, so the council's own file says where
 *      it went and an officer who picks it up tomorrow is not starting again.
 *
 * It does NOT transmit anything to anybody. See `refer()` for why that omission
 * is a safety property rather than a missing feature.
 *
 * =============================================================================
 * TWO PROJECTIONS, AND WHY THE RESIDENT GETS THE NARROWER ONE
 * =============================================================================
 * `authorityForResident()` is built from an explicit allow-list, exactly as the
 * resident request projection is, and it leaves out two columns on purpose:
 *
 *   `notes`  is internal. "Their after-hours number changed in March", "ring
 *            Dave first" — written by officers for officers.
 *   `email`  is the lodgement mailbox an OFFICER refers through. Handing one
 *            officer an address to email is a different act from printing it in
 *            an app a hundred thousand residents hold: a mailbox a council uses
 *            for inter-authority correspondence is monitored on that assumption,
 *            and the published route for the public is the phone number and the
 *            authority's own reporting page, which are both in the resident
 *            projection. A council that genuinely wants an address in front of
 *            residents puts it in `report_url` as a mailto:, which is a decision
 *            somebody made rather than one the schema made for them.
 *
 * Adding a column to the register therefore cannot widen what a resident sees by
 * accident, which is the property worth having — the leaks this product has had
 * came from delegation, never from somebody deciding to publish a mailbox.
 * ===========================================================================*/

/**
 * How the other authority came to know, AS AN OFFICER MAY RECORD IT. Every value
 * here is a thing a PERSON did, out of band, afterwards.
 *
 * `system_emailed` is deliberately NOT in this list, and that is the whole of
 * what keeps it honest. It is the one value that asserts an email really left the
 * building, it is written only by `sendOn()` after the mail server has accepted
 * the message, and offering it on the refer dialog would make it a claim an
 * officer could type rather than a fact the system observed.
 */
const REFERRAL_METHODS = ['told_resident', 'phoned', 'emailed', 'their_portal'] as const;
type ReferralMethod = typeof REFERRAL_METHODS[number];

/** Wording for the staff screen and the request history, so the stored code is
 *  never what an officer reads. Written as the completed act, because that is
 *  what the history line is: a record of something that already happened.
 *
 *  Five entries where the list above has four: a request can CARRY
 *  `system_emailed` even though nobody may choose it, so the screen has to be
 *  able to read it back. */
const METHOD_WORDS: Record<string, string> = {
  told_resident: 'The resident was given their details',
  phoned: 'An officer rang them',
  emailed: 'An officer emailed them',
  their_portal: 'An officer lodged it on their portal',
  system_emailed: 'The council sent the request to them by email',
};

/* The ceiling on the register. A council deals with a dozen or two
   organisations; a register of four hundred is a sign somebody has loaded a
   national directory into it, which is the thing this feature declines to be.
   Stated as a limit rather than left to grow, because the screen renders the
   whole register in one list and the resident answer renders every authority
   mapped to a type. */
const AUTHORITY_CAP = 200;

/* The ceiling on authorities against ONE type. A resident shown nine
   organisations and asked to work out which is theirs has been handed the
   council's problem. Three or four is a real answer ("the council's on a local
   road, Transport for NSW's on a State road"); more than six is a sign the type
   is too broad and should be split. */
const REFERRALS_PER_TYPE_CAP = 6;

@Injectable()
export class ReferralService {
  constructor(
    private readonly tenant: TenantService,
    private readonly notifications: NotificationsService,
    /* The one door every email in this product leaves through. Used rather than
       a second sender of its own, because that door is where the outbound gate
       lives: a test environment is a restored copy of production, and a referral
       run exercised there must never reach a real water authority. */
    private readonly email: EmailService,
    /* For the photographs, through `openAttachment`, which handles the sealed
       blob and the external store. A second copy of that read here would be a
       second place for the encryption-at-rest path to be got wrong. */
    private readonly sr: SrService,
  ) {}

  private readonly log = new Logger(ReferralService.name);

  // ---------------------------------------------------------------------------
  // THE REGISTER
  // ---------------------------------------------------------------------------

  /** The whole register, as staff see it: `notes` and `email` included. */
  listAuthorities(council: string, opts: { q?: string; activeOnly?: boolean } = {}) {
    const params: any[] = []; const conds: string[] = [];
    if (opts.activeOnly) conds.push('a.is_active');
    if (opts.q) {
      params.push(`%${opts.q}%`);
      conds.push(`(a.name ILIKE $${params.length} OR a.code ILIKE $${params.length} OR a.responsibility ILIKE $${params.length})`);
    }
    const where = conds.length ? conds.join(' AND ') : 'TRUE';
    return this.tenant.query(council,
      `SELECT a.id, a.code, a.name, a.responsibility, a.phone, a.after_hours_phone AS "afterHoursPhone",
              a.website, a.report_url AS "reportUrl", a.email, a.notes,
              a.is_active AS "isActive", a.seq,
              /* What this authority is actually WIRED TO, counted here rather
                 than left for the screen to work out. An officer looking at a
                 register of fifteen organisations needs to know which of them
                 a resident can currently be sent to, because an authority with
                 no type pointed at it is reference data nobody will ever see,
                 and one with four is load-bearing. */
              (SELECT count(*)::int FROM property.sr_type_referral r WHERE r.authority_id = a.id) AS "mappedTypes",
              (SELECT count(*)::int FROM property.service_request sr WHERE sr.referred_authority_id = a.id) AS "referrals"
         FROM property.external_authority a
        WHERE ${where}
        ORDER BY a.seq, a.name
        LIMIT ${AUTHORITY_CAP}`, params);
  }

  async getAuthority(council: string, id: string) {
    const rows = await this.listAuthorities(council) as any[];
    const found = rows.find((r) => r.id === id);
    if (!found) throw new NotFoundException('That authority is not in the register.');
    return found;
  }

  /**
   * Add or change one authority.
   *
   * Every field is written absolutely rather than merged, because the register is
   * a small form an officer fills in whole and a partial write here is how a
   * phone number silently survives a correction. The one thing that cannot be
   * changed after creation is `code`, which is what the demo mappings and any
   * council's own import refer to: renaming it would quietly orphan them.
   */
  async saveAuthority(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('An authority needs a name.');

    /* A register row with no way to reach the organisation is worse than no row,
       because the whole purpose is handing a resident a route. The council can
       choose which route, so any ONE of the four is enough. The supermarket
       trolley row in the seed is deliberately an exception and arrives with
       none, which is why the message says what to do about it rather than just
       refusing. */
    const phone = this.trimOrNull(dto.phone);
    const afterHours = this.trimOrNull(dto.afterHoursPhone);
    const website = this.trimOrNull(dto.website);
    const reportUrl = this.trimOrNull(dto.reportUrl);
    const email = this.trimOrNull(dto.email);
    if (!phone && !afterHours && !website && !reportUrl && !email) {
      throw new BadRequestException(
        `There is no way to reach ${name} on this record. Add at least a phone number, a website, a reporting page or an email address — a resident sent here with none of those has been told who owns the problem and not how to report it.`);
    }

    const resp = this.trimOrNull(dto.responsibility);
    const notes = this.trimOrNull(dto.notes);
    const isActive = dto.isActive === false ? false : true;
    const seq = Number.isFinite(Number(dto.seq)) ? Math.max(0, Math.min(Math.round(Number(dto.seq)), 9999)) : 100;

    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.external_authority
              SET name=$2, responsibility=$3, phone=$4, after_hours_phone=$5, website=$6, report_url=$7,
                  email=$8, notes=$9, is_active=$10, seq=$11
            WHERE id=$1 RETURNING id, code`,
          [dto.id, name, resp, phone, afterHours, website, reportUrl, email, notes, isActive, seq]);
        if (!r.rowCount) throw new NotFoundException('That authority is not in the register.');
        return { id: r.rows[0].id, code: r.rows[0].code };
      }

      const total = (await c.query(`SELECT count(*)::int AS n FROM property.external_authority`)).rows[0].n;
      if (total >= AUTHORITY_CAP) {
        throw new ConflictException(
          `The register already holds ${total} authorities, which is the limit. This is a list of the organisations that own things in THIS council's area, not a directory of every authority in the country — if the register has grown past a couple of dozen, switch off the ones that do not serve this council rather than adding more.`);
      }
      const code = this.trimOrNull(dto.code)?.toUpperCase().replace(/[^A-Z0-9_]+/g, '_').slice(0, 40)
        || ('AUTH_' + name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 34));
      const dup = await c.query(`SELECT id FROM property.external_authority WHERE code=$1`, [code]);
      if (dup.rowCount) {
        throw new ConflictException(`There is already an authority with the code ${code}. Give this one a different code, or edit the existing record.`);
      }
      const r = await c.query(
        `INSERT INTO property.external_authority
           (code, name, responsibility, phone, after_hours_phone, website, report_url, email, notes, is_active, seq)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, code`,
        [code, name, resp, phone, afterHours, website, reportUrl, email, notes, isActive, seq]);
      return { id: r.rows[0].id, code: r.rows[0].code };
    });
  }

  /**
   * Remove an authority from the register.
   *
   * Refused while anything points at it, and the two reasons are different. A
   * MAPPING is configuration the council can unpick, so the refusal names the
   * types and the officer unmaps them. A REFERRAL is history: a request whose
   * file says it went to Sydney Water on the 14th, and deleting the row behind
   * that would turn an answered question back into an open one. So a referred-to
   * authority is never deleted; it is switched off, which is what `is_active`
   * is for and what the message says.
   */
  async deleteAuthority(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT name FROM property.external_authority WHERE id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('That authority is not in the register.');

      const refs = (await c.query(
        `SELECT count(*)::int AS n FROM property.service_request WHERE referred_authority_id=$1`, [id])).rows[0].n;
      if (refs) {
        throw new ConflictException(
          `${a.name} cannot be removed: ${refs} request${refs === 1 ? '' : 's'} record${refs === 1 ? 's' : ''} having been referred there, and deleting the record would erase the answer to "where did this go". Switch it off instead — it stops being offered to residents and stops appearing in the refer list, and the history keeps its meaning.`);
      }
      const maps = (await c.query(
        `SELECT t.name FROM property.sr_type_referral r JOIN property.sr_request_type t ON t.id=r.type_id
          WHERE r.authority_id=$1 ORDER BY t.name`, [id])).rows.map((r: any) => r.name);
      if (maps.length) {
        throw new ConflictException(
          `${a.name} is still named as the authority for ${maps.length} request type${maps.length === 1 ? '' : 's'}: ${maps.join(', ')}. Remove it from those types first, or switch it off if it no longer serves this council.`);
      }
      await c.query(`DELETE FROM property.external_authority WHERE id=$1`, [id]);
      return { deleted: true };
    });
  }

  // ---------------------------------------------------------------------------
  // THE MAPPING: the council's own request types, pointed at an authority
  // ---------------------------------------------------------------------------

  /** The authorities named against one type, as staff see them. */
  typeReferrals(council: string, typeId: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.authority_id AS "authorityId", r.applies_when AS "appliesWhen", r.seq,
              a.code, a.name, a.responsibility, a.phone, a.after_hours_phone AS "afterHoursPhone",
              a.website, a.report_url AS "reportUrl", a.email, a.is_active AS "isActive"
         FROM property.sr_type_referral r
         JOIN property.external_authority a ON a.id = r.authority_id
        WHERE r.type_id = $1
        ORDER BY r.seq, a.name`, [typeId]);
  }

  /**
   * Replace the whole set of authorities for one type.
   *
   * Replace rather than add-one-at-a-time, because what an officer is editing is
   * a SET: "a streetlight is ours on a local road and Transport for NSW's on a
   * State road" is one statement about one type, and applying half of it would
   * put a resident in front of one option with no way to tell it is the wrong
   * one. The whole call is refused or the whole set is written.
   */
  async saveTypeReferrals(council: string, user: string | null, typeId: string, rows: any[]) {
    if (!Array.isArray(rows)) throw new BadRequestException('Send the list of authorities for this type.');
    if (rows.length > REFERRALS_PER_TYPE_CAP) {
      throw new ConflictException(
        `${rows.length} authorities against one request type is more than a resident can choose between. Up to ${REFERRALS_PER_TYPE_CAP} is a real question ("is it on a local road or a State road"); past that, the type itself is too broad and splitting it is the honest fix.`);
    }
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT name FROM property.sr_request_type WHERE id=$1`, [typeId])).rows[0];
      if (!t) throw new NotFoundException('That request type does not exist.');

      /* Checked before anything is written, and named in full, because the
         officer is working from a screen and a refusal that says "one of them
         is wrong" costs them the whole set. */
      const seen = new Set<string>();
      const bad: string[] = [];
      for (const r of rows) {
        const aid = String(r?.authorityId || '');
        if (!aid) { bad.push('one row has no authority chosen'); continue; }
        if (seen.has(aid)) { bad.push('the same authority is listed twice'); continue; }
        seen.add(aid);
        const a = (await c.query(`SELECT name, is_active FROM property.external_authority WHERE id=$1`, [aid])).rows[0];
        if (!a) { bad.push('an authority that is not in the register'); continue; }
        /* A SWITCHED-OFF authority is refused here rather than filtered out
           later. Filtering would mean an officer mapping Sydney Water to a type
           in a New England council, seeing it accepted, and nothing ever
           appearing in the app — the worst kind of configuration bug, because
           the screen agrees with them. */
        if (a.is_active === false) {
          bad.push(`${a.name} is switched off in the register, so nothing would be shown to a resident — switch it back on if it serves this council`);
        }
      }
      if (bad.length) {
        throw new BadRequestException(`The authorities for ${t.name} were not changed: ${bad.join('; ')}.`);
      }

      await c.query(`DELETE FROM property.sr_type_referral WHERE type_id=$1`, [typeId]);
      let seq = 0;
      for (const r of rows) {
        seq += 1;
        await c.query(
          `INSERT INTO property.sr_type_referral (type_id, authority_id, applies_when, seq)
           VALUES ($1,$2,$3,$4)`,
          [typeId, r.authorityId, this.trimOrNull(r.appliesWhen), seq]);
      }
      return { typeId, count: rows.length };
    });
  }

  /**
   * Turn a request type into a referral in the resident app (or back).
   *
   * Refused unless the type has somewhere to send people, because the gap this
   * closes is precisely "the resident is told their problem exists and not who
   * fixes it", and a referral type with no authorities does exactly that with
   * extra steps.
   */
  async setShowAsReferral(council: string, user: string | null, typeId: string, show: boolean) {
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(
        `SELECT name, is_public FROM property.sr_request_type WHERE id=$1`, [typeId])).rows[0];
      if (!t) throw new NotFoundException('That request type does not exist.');
      if (show) {
        const n = (await c.query(
          `SELECT count(*)::int AS n FROM property.sr_type_referral r
             JOIN property.external_authority a ON a.id=r.authority_id AND a.is_active
            WHERE r.type_id=$1`, [typeId])).rows[0].n;
        if (!n) {
          throw new BadRequestException(
            `${t.name} has no authority named against it yet, so showing it to residents would tell them the council does not handle this and not who does. Add the authority first.`);
        }
        /* A type that is BOTH lodgeable and a referral is a contradiction the
           resident would meet as two entries for the same thing — one that opens
           a form and one that says the council does not take it. The council has
           to decide which it is, and this says so rather than picking. */
        if (t.is_public === true) {
          throw new BadRequestException(
            `${t.name} is a type residents can lodge through the app, so it cannot also be shown as a referral. If the council no longer takes this kind of request, make it non-public first; if it does take it, it belongs in the catalogue rather than here.`);
        }
      }
      await c.query(`UPDATE property.sr_request_type SET show_as_referral=$2 WHERE id=$1`, [typeId, show === true]);
      return { typeId, showAsReferral: show === true };
    });
  }

  // ---------------------------------------------------------------------------
  // WHAT A RESIDENT IS SHOWN
  // ---------------------------------------------------------------------------

  /**
   * The types a resident may NOT lodge but should still be able to find, each
   * with the authorities that do look after them.
   *
   * `is_public = false` keeps a type out of the resident's list entirely, and
   * that is right for the council's confidential intake categories — Asbestos
   * Complaint, Illegal Building Work, Dog Attack — which is why this reads
   * `show_as_referral` rather than publishing the whole non-public half of the
   * catalogue. A council opts a type in one at a time, deliberately.
   */
  async residentReferralTypes(council: string, q?: string) {
    const params: any[] = [];
    let filter = '';
    if (q) { params.push(`%${q}%`); filter = ` AND (t.name ILIKE $${params.length} OR t.synonyms ILIKE $${params.length})`; }
    const types = await this.tenant.query<any>(council,
      `SELECT t.id, t.code, t.name, t.public_description AS "publicDescription",
              t.icon, t.customer_instructions AS "customerInstructions",
              c.id AS "categoryId", c.name AS "category"
         FROM property.sr_request_type t
         LEFT JOIN property.sr_category c ON c.id = t.category_id
        WHERE t.show_as_referral AND t.is_active${filter}
        ORDER BY t.sort_order, t.name`, params);
    if (!types.length) return [];

    /* One query for every type's authorities rather than one per type. The
       resident app asks for this list on the lodge screen, so on a council with
       a dozen referral types the loop would have been a dozen round trips at the
       moment somebody is standing in the street trying to report something. */
    const rows = await this.tenant.query<any>(council,
      `SELECT r.type_id AS "typeId", r.applies_when AS "appliesWhen", r.seq,
              a.id, a.code, a.name, a.responsibility, a.phone,
              a.after_hours_phone AS "afterHoursPhone", a.website, a.report_url AS "reportUrl"
         FROM property.sr_type_referral r
         JOIN property.external_authority a ON a.id = r.authority_id AND a.is_active
         JOIN property.sr_request_type t ON t.id = r.type_id AND t.show_as_referral AND t.is_active
        ORDER BY r.seq, a.name`);
    const byType = new Map<string, any[]>();
    for (const r of rows) {
      const list = byType.get(r.typeId) || [];
      list.push(this.authorityForResident(r));
      byType.set(r.typeId, list);
    }

    /* A referral type whose only authority has since been switched off is LEFT
       OUT rather than shown empty. The council has said "we do not take this",
       and an entry that opens to a blank answer is the original complaint back
       again: the resident learns the app is no use. Switching an authority off
       is a boundary change, and the register screen reports the types it has
       silenced so somebody can fix it. */
    return types
      .filter((t) => (byType.get(t.id) || []).length > 0)
      .map((t) => ({
        id: t.id, code: t.code, name: t.name,
        publicDescription: t.publicDescription ?? null,
        category: t.category ?? null, categoryId: t.categoryId ?? null,
        icon: t.icon ?? null,
        instructions: t.customerInstructions != null ? htmlToPlainText(t.customerInstructions) : null,
        /* The two fields the app branches on. `lodgeable: false` is what stops
           the picker opening a form, and it is stated rather than inferred from
           the presence of `referTo`, because a client that forgot to look would
           otherwise show a referral as a lodgeable type. */
        lodgeable: false,
        referTo: byType.get(t.id) || [],
      }));
  }

  /** The authorities for ONE type, resident projection. Used by the lodge screen
   *  and by the AI answer, so both say exactly the same thing. */
  async residentAuthoritiesForType(council: string, typeId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT r.applies_when AS "appliesWhen", r.seq,
              a.id, a.code, a.name, a.responsibility, a.phone,
              a.after_hours_phone AS "afterHoursPhone", a.website, a.report_url AS "reportUrl"
         FROM property.sr_type_referral r
         JOIN property.external_authority a ON a.id = r.authority_id AND a.is_active
        WHERE r.type_id = $1
        ORDER BY r.seq, a.name`, [typeId]);
    return rows.map((r) => this.authorityForResident(r));
  }

  /**
   * THE RESIDENT ALLOW-LIST. Built field by field from an explicit list, never
   * by spreading a row and deleting what should not be there — the same rule the
   * de-identifier follows, for the same reason: a column added to the register
   * next year must not reach a resident because nobody remembered this function.
   *
   * `notes` and `email` are absent on purpose. The reasons are at the top of this
   * file, and they are named here as nulls would be misleading: there is no such
   * field in a resident's answer, rather than an empty one.
   */
  private authorityForResident(r: any) {
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      responsibility: r.responsibility ?? null,
      phone: r.phone ?? null,
      afterHoursPhone: r.afterHoursPhone ?? null,
      website: r.website ?? null,
      reportUrl: r.reportUrl ?? null,
      /* WHEN this one applies, in the council's own words, so the RESIDENT can
         tell which it is. This column is the alternative to a rules engine and
         it is the better answer: deciding "local road or State road" from a
         free-text location would need the road hierarchy and would still be
         confidently wrong at the edges, and being confidently wrong here means
         somebody rings the wrong organisation about a live hazard. */
      appliesWhen: r.appliesWhen ?? null,
    };
  }

  // ---------------------------------------------------------------------------
  // THE REFERRAL ITSELF
  // ---------------------------------------------------------------------------

  /**
   * Record that this request was referred to another authority.
   *
   * ============================ NOTHING IS SENT =============================
   * This writes a record of something a PERSON DID. It does not transmit the
   * request to the authority, and `referral_method` has no value that says it
   * did: the four are "the resident was given their details", "an officer rang
   * them", "an officer emailed them", "an officer lodged it on their portal".
   *
   * The omission is the whole safety property. A button that implied a report had
   * been handed over while nothing left the building would leave the council
   * believing a job was dealt with, the authority never hearing about it, and the
   * burst main still running in the morning. There is no integration with any of
   * these organisations and there is not going to be one behind this method.
   *
   * ===================== WHY IT DOES NOT CLOSE THE REQUEST ==================
   * Referring is deliberately NOT a status change. Two reasons:
   *
   *   - Whether a referred request is finished is the COUNCIL'S decision and it
   *     differs by authority and by type. A pit lid referred to NBN Co is often
   *     done; a burst main the council also has to barricade is not. Closing it
   *     here would make that decision for every council at once.
   *   - The council's own workflow already owns closure, with its SLA clock, its
   *     finalisation reasons and its resident notification. A second route to
   *     closed that skips all of it is how a request ends up finalised with no
   *     reason and no clock stopped.
   *
   * So this records the referral and leaves the request where the officer can see
   * it, and the screen shows both facts at once: referred, and still open.
   */
  async refer(council: string, user: string | null, requestId: string, dto: any) {
    const authorityId = String(dto?.authorityId || '');
    if (!authorityId) throw new BadRequestException('Choose the authority this was referred to.');
    /* THE ONE VALUE THIS ROUTE WILL NOT ACCEPT, named in its own refusal rather
       than lumped in with "that is not a method". `system_emailed` asserts that
       an email really went, and the only thing entitled to assert that is the
       code that watched the mail server accept it. An officer who wants it has
       asked for the wrong button, so the message says which button. */
    if (dto?.method === 'system_emailed') {
      throw new BadRequestException(
        'That one cannot be recorded by hand: it means the council\'s system sent the request to them, so it is only ever written when an email has actually gone. Use "Send this request to them" instead, which composes the email and shows you exactly what they will be told. If you emailed them yourself, choose "An officer emailed them".');
    }
    const method = REFERRAL_METHODS.includes(dto?.method) ? dto.method as ReferralMethod : null;
    if (!method) {
      throw new BadRequestException(
        'Say how the other authority came to know: the resident was given their details, an officer rang them, emailed them, or lodged it on their portal.');
    }
    const note = this.trimOrNull(dto.note);
    /* Shared with the resident unless the officer says otherwise, which is the
       opposite of the comment default on a request, and deliberately so. "Sydney
       Water job 4471, attending Thursday" is the single most useful thing a
       council can tell somebody whose problem it cannot fix, and a referral note
       that defaults to internal is a referral the resident never learns about. */
    const shareWithResident = dto.shareWithResident === false ? false : true;

    const written = await this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(
        `SELECT name, is_active FROM property.external_authority WHERE id=$1`, [authorityId])).rows[0];
      if (!a) throw new NotFoundException('That authority is not in the register.');
      /* A switched-off authority can still be referred to. It is not the same
         question as whether to OFFER it: an officer correcting yesterday's
         referral, or recording one made at the counter before somebody tidied
         the register, is describing what happened rather than configuring what
         will. The refer list on the screen shows active ones first and says
         which are off. */

      const sr = (await c.query(`
        SELECT sr.reference_number AS reference, sr.customer_id AS "customerId", sr.is_draft AS "isDraft",
               sr.status_id AS "statusId", sr.referred_authority_id AS "wasReferredTo",
               COALESCE(t.kind, 'service') AS kind, t.name AS "typeName"
          FROM property.service_request sr
          LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
         WHERE sr.id = $1`, [requestId])).rows[0];
      if (!sr) throw new NotFoundException('That request does not exist.');
      /* A draft is a form the resident has not finished. Referring one would put
         "we sent this to Ausgrid" against something nobody has lodged. */
      if (sr.isDraft) throw new BadRequestException('This request is still a draft, so there is nothing to refer yet.');

      const me = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0];

      await c.query(
        `UPDATE property.service_request
            SET referred_authority_id=$2, referred_at=now(), referred_by=$3,
                referral_note=$4, referral_method=$5, updated_by=$3
          WHERE id=$1`,
        [requestId, authorityId, user, note, method]);

      /* The history line, not a comment, and it says all four facts: who it went
         to, how, when (the row carries that) and who did it. An officer opening
         this request in six months reads one line instead of reconstructing it.
         A re-referral names the previous authority, because "it went to Ausgrid,
         then to Essential Energy" is a different story from "it went to
         Essential Energy" and the second one loses a wrong turn somebody should
         learn from. */
      const again = sr.wasReferredTo && sr.wasReferredTo !== authorityId
        ? (await c.query(`SELECT name FROM property.external_authority WHERE id=$1`, [sr.wasReferredTo])).rows[0]?.name
        : null;
      const line = again
        ? `Referred to ${a.name} (previously ${again}). ${METHOD_WORDS[method]}.`
        : `Referred to ${a.name}. ${METHOD_WORDS[method]}.`;
      await c.query(
        `INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by)
         SELECT $1, status_id, status_id, $2, $3 FROM property.service_request WHERE id=$1`,
        [requestId, note ? `${line} ${note}` : line, user]);

      /* The resident's copy is a visible COMMENT rather than a bare
         notification, so what they were told survives in the request they can
         open rather than only in a push they may have swiped away. */
      if (shareWithResident && sr.customerId) {
        const body = note
          ? `${a.name} looks after this, so the council has referred it to them. ${note}`
          : `${a.name} looks after this, so the council has referred it to them.`;
        await c.query(
          `INSERT INTO property.sr_comment (request_id, body, is_internal, author_user_id, author_name)
           VALUES ($1,$2,false,$3,$4)`,
          [requestId, body, user, me?.display_name || null]);
        return { ...sr, authority: a.name, body };
      }
      return null;
    });

    if (written) {
      await this.notifications.notifyCustomer(council, {
        customerId: written.customerId,
        categoryCode: 'service_updates',
        topicCode: 'service_requests',
        title: `${written.reference} — referred to ${written.authority}`,
        body: written.body,
        linkScreen: written.kind === 'councillor' ? 'CouncillorRequestDetail' : 'ServiceRequestDetail',
        linkParams: { id: requestId, reference: written.reference },
      });
    }
    return { referred: true };
  }

  /**
   * Undo a referral.
   *
   * Kept because the common error is referring to the wrong one of three
   * electricity distributors, and the honest correction is to clear it and refer
   * again rather than to leave a wrong authority on the record. The history keeps
   * both lines: what was recorded and that it was withdrawn. The schema's paired
   * CHECK is why `referred_at` is cleared in the same statement.
   */
  async clearReferral(council: string, user: string | null, requestId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(
        `SELECT a.name FROM property.service_request sr
           JOIN property.external_authority a ON a.id = sr.referred_authority_id
          WHERE sr.id=$1`, [requestId])).rows[0];
      if (!cur) throw new BadRequestException('This request has no referral recorded against it.');
      await c.query(
        `UPDATE property.service_request
            SET referred_authority_id=NULL, referred_at=NULL, referred_by=NULL,
                referral_note=NULL, referral_method=NULL, updated_by=$2
          WHERE id=$1`, [requestId, user]);
      await c.query(
        `INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by)
         SELECT $1, status_id, status_id, $2, $3 FROM property.service_request WHERE id=$1`,
        [requestId, `Referral to ${cur.name} withdrawn.`, user]);
      return { cleared: true };
    });
  }

  /**
   * What has been referred where, for the register screen.
   *
   * The number a council wants is not "how many referrals" but "which
   * organisation are we sending our residents to most", because that is the
   * conversation to have with that organisation, and because an authority with
   * two hundred referrals and no service agreement is a gap worth naming.
   */
  referralSummary(council: string, opts: { from?: string; to?: string } = {}) {
    const params: any[] = [];
    let range = '';
    if (opts.from) { params.push(opts.from); range += ` AND sr.referred_at >= $${params.length}::date`; }
    if (opts.to) { params.push(opts.to); range += ` AND sr.referred_at < ($${params.length}::date + 1)`; }
    return this.tenant.query(council,
      `SELECT a.id, a.name, a.is_active AS "isActive",
              count(*)::int AS referrals,
              max(sr.referred_at) AS "lastReferredAt",
              count(*) FILTER (WHERE sr.referral_method = 'told_resident')::int AS "toldResident",
              count(*) FILTER (WHERE sr.referral_method = 'phoned')::int AS phoned,
              count(*) FILTER (WHERE sr.referral_method = 'emailed')::int AS emailed,
              count(*) FILTER (WHERE sr.referral_method = 'their_portal')::int AS "theirPortal"
         FROM property.service_request sr
         JOIN property.external_authority a ON a.id = sr.referred_authority_id
        WHERE sr.referred_authority_id IS NOT NULL${range}
        GROUP BY a.id, a.name, a.is_active
        ORDER BY count(*) DESC, a.name`, params);
  }

  /**
   * The referral types a resident can no longer be given an answer for, because
   * every authority mapped to them has been switched off.
   *
   * Reported rather than left to be discovered. Switching Sydney Water off is
   * what a council outside greater Sydney SHOULD do, and if "Water main leak"
   * was pointed only at Sydney Water then that correct action has just silently
   * removed the answer a resident gets — which is the original complaint, back
   * again, caused by doing the right thing.
   */
  silencedReferralTypes(council: string) {
    return this.tenant.query(council,
      `SELECT t.id, t.name,
              (SELECT count(*)::int FROM property.sr_type_referral r WHERE r.type_id = t.id) AS "mapped"
         FROM property.sr_request_type t
        WHERE t.show_as_referral AND t.is_active
          AND NOT EXISTS (
            SELECT 1 FROM property.sr_type_referral r
             JOIN property.external_authority a ON a.id = r.authority_id AND a.is_active
            WHERE r.type_id = t.id)
        ORDER BY t.name`);
  }

  // ---------------------------------------------------------------------------
  // SENDING THE REQUEST ON
  // ---------------------------------------------------------------------------

  /* =========================================================================
   * WHAT THIS IS, AND HOW IT DIFFERS FROM THE THING THIS FILE DECLINED
   * =========================================================================
   * Everything above records a referral somebody made out of band. This sends
   * the request on, and the distinction between the two asks matters:
   *
   *   STILL DECLINED: an integration. There is no API into Sydney Water, no
   *   exchange of job numbers, no state machine spanning two organisations, and
   *   no report reassigned from one council to another. LGERP is one council's
   *   system and it stays one council's system.
   *
   *   NOW BUILT: the mechanism a council already uses for this every day. An
   *   email to that authority's own lodgement mailbox, composed from the
   *   request, sent through the council's own mail server, and kept verbatim.
   *
   * So `referral_method` gains a fifth value, `system_emailed`, which means THIS
   * SYSTEM SENT IT AND HERE IS THE COPY. It is written only here, after an email
   * has actually gone, and `refer()` above refuses it from the manual route.
   * That is what keeps it honest: it cannot be true unless something went.
   *
   * ---- THE PART THAT NEEDED THE MOST CARE ---------------------------------
   * A send is a DISCLOSURE OF PERSONAL INFORMATION TO A THIRD PARTY. The email
   * always carries what the authority needs to act: the council's reference, the
   * kind of problem, the description, WHERE IT IS and when it was reported. The
   * location of a burst main is not personal information and withholding it
   * would make the whole exercise pointless.
   *
   * The REPORTER is a separate question, and every part of it is off unless an
   * officer turns it on, one tick at a time, with the preview showing exactly
   * what the authority will read. The reasoning is in migration 0311 and the
   * short version is that this product already refuses to tell one resident
   * another's name on a duplicate report, so handing it to an outside
   * organisation because a template had a field in it would be strange.
   * ====================================================================== */

  /** The ceiling on what is attached to one referral email.
   *
   *  Not arbitrary: a mail server that silently refuses a 30 MB message leaves a
   *  council believing it sent something it did not, which is the exact failure
   *  this whole feature is built to avoid. Five phone photographs can be 25 MB,
   *  so the cap is reached in practice rather than theoretically, and the
   *  preview names the sizes so an officer can untick the big ones rather than
   *  being told "too large" and left to guess. */
  private static readonly SEND_ATTACH_CAP_BYTES = 8 * 1024 * 1024;

  /** The authorities that can actually be emailed, and which ones cannot. */
  sendableAuthorities(council: string) {
    return this.tenant.query(council,
      `SELECT authority_id AS "authorityId", code, name, is_active AS "isActive",
              can_email AS "canEmail", mapped_types AS "mappedTypes"
         FROM property.sr_referral_sendable
        ORDER BY name`);
  }

  /** Every time this request was sent on, newest first. */
  sendsFor(council: string, requestId: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.to_email AS "toEmail", s.subject, s.body_text AS "bodyText",
              s.included_reporter_name AS "includedReporterName",
              s.included_reporter_contact AS "includedReporterContact",
              s.included_intake_answers AS "includedIntakeAnswers",
              s.photo_count AS "photoCount",
              s.outcome, s.outcome_reason AS "outcomeReason",
              s.sent_message_id AS "sentMessageId",
              s.sent_at AS "sentAt", u.display_name AS "sentBy",
              a.id AS "authorityId", a.name AS authority
         FROM property.sr_referral_send s
         JOIN property.external_authority a ON a.id = s.authority_id
         LEFT JOIN platform.app_user u ON u.id = s.sent_by
        WHERE s.request_id = $1
        ORDER BY s.sent_at DESC`, [requestId]);
  }

  /**
   * Build the email, and nothing else.
   *
   * Composed ON THE SERVER and shown to the officer as the preview, so the thing
   * they read before pressing send and the thing that is sent are ONE STRING
   * rather than two renderings of the same intention. A browser that assembled
   * its own preview would eventually disagree with the server about what was
   * disclosed, and the preview is the only place a disclosure decision is
   * visible before it is irreversible.
   */
  async composeSend(council: string, requestId: string, dto: any): Promise<{
    authorityId: string; authority: string; to: string | null; subject: string; text: string;
    includeReporterName: boolean; includeReporterContact: boolean; includeIntakeAnswers: boolean;
    photos: Array<{ id: string; filename: string; byteSize: number; contentType: string; selected: boolean }>;
    attachBytes: number; attachCapBytes: number;
    reporterKnown: boolean; previousSends: number; lastSentAt: string | null;
    problems: string[]; notices: string[];
  }> {
    const authorityId = String(dto?.authorityId || '');
    if (!authorityId) throw new BadRequestException('Choose the authority to send this to.');

    const a = (await this.tenant.query<any>(council,
      `SELECT id, name, email, phone, is_active AS "isActive" FROM property.external_authority WHERE id=$1`,
      [authorityId]))[0];
    if (!a) throw new NotFoundException('That authority is not in the register.');

    const sr = (await this.tenant.query<any>(council, `
      SELECT sr.id, sr.reference_number AS reference, sr.description, sr.received_date AS "receivedDate",
             sr.is_draft AS "isDraft", sr.intake_data AS "intakeData",
             sr.latitude, sr.longitude, sr.location_source AS "locationSource", sr.location_accuracy_m AS "accuracyM",
             COALESCE(p.formatted_address, sr.location_text) AS location,
             t.id AS "typeId", t.name AS "typeName",
             cu.full_name AS "reporterName", cu.email AS "reporterEmail",
             COALESCE(cu.mobile, cu.phone) AS "reporterPhone",
             sr.is_anonymous AS "isAnonymous"
        FROM property.service_request sr
        LEFT JOIN property.property p ON p.id = sr.property_id
        LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
        LEFT JOIN property.customer cu ON cu.id = sr.customer_id
       WHERE sr.id = $1 AND sr.deleted_at IS NULL`, [requestId]))[0];
    if (!sr) throw new NotFoundException('That request does not exist.');

    const councilName = (await this.tenant.query<any>(council,
      `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'the council';

    /* THE THREE DISCLOSURE TICKS, every one off unless the caller turned it on.
       Read with `=== true` rather than `!== false` deliberately: a caller that
       forgot to send the field discloses nothing, which is the direction a
       mistake here has to fail in. */
    const includeReporterName = dto?.includeReporterName === true;
    const includeReporterContact = dto?.includeReporterContact === true;
    const includeIntakeAnswers = dto?.includeIntakeAnswers === true;

    const problems: string[] = [];
    const notices: string[] = [];

    if (!a.email) {
      problems.push(
        `${a.name} has no email address in the register, so there is nowhere to send this. Add one under Other Authorities, or ring them on ${a.phone || 'their published number'} and record the referral instead.`);
    }
    if (sr.isDraft) problems.push('This request is still a draft, so there is nothing to send yet.');
    if (a.isActive === false) {
      notices.push(`${a.name} is switched off in the register as not serving this council's area. It can still be sent to, but check it is the right organisation first.`);
    }

    /* THE PHOTOGRAPHS. Attached by default and every one listed, which is the
       opposite default from the personal fields above, and deliberately so: a
       picture of a damaged pit lid is usually the whole point of sending, and is
       worth more than any description of one. The risk is real in the other
       direction, so the officer is told it rather than protected from it. */
    const all = await this.tenant.query<any>(council,
      `SELECT id, filename, content_type AS "contentType", byte_size AS "byteSize", seq
         FROM property.sr_attachment
        WHERE request_id = $1 AND comment_id IS NULL AND content_type LIKE 'image/%'
        ORDER BY seq, created_at`, [requestId]);
    /* `photoIds` absent means "all of them", which is what the first open of the
       dialog means. An EMPTY ARRAY means the officer unticked every one, and the
       two must not be read as the same thing. */
    const chosen: string[] | null = Array.isArray(dto?.photoIds) ? dto.photoIds.map(String) : null;
    const photos = all.map((p) => ({
      id: String(p.id), filename: String(p.filename || 'photo.jpg'),
      byteSize: Number(p.byteSize || 0), contentType: String(p.contentType || 'image/jpeg'),
      selected: chosen ? chosen.includes(String(p.id)) : true,
    }));
    const attachBytes = photos.filter((p) => p.selected).reduce((n, p) => n + p.byteSize, 0);
    if (attachBytes > ReferralService.SEND_ATTACH_CAP_BYTES) {
      const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
      problems.push(
        `The photographs come to ${mb(attachBytes)}, which is more than the ${mb(ReferralService.SEND_ATTACH_CAP_BYTES)} most mail servers will accept. `
        + `Untick the largest: ${photos.filter((p) => p.selected).sort((x, y) => y.byteSize - x.byteSize).slice(0, 3).map((p) => `${p.filename} (${mb(p.byteSize)})`).join(', ')}.`);
    }
    if (photos.some((p) => p.selected)) {
      notices.push('A photograph can show a person, a house or a number plate. Look at each one before sending it to another organisation.');
    }

    const previous = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, max(sent_at) AS last
         FROM property.sr_referral_send
        WHERE request_id = $1 AND authority_id = $2 AND outcome = 'sent'`, [requestId, authorityId]);

    /* THE INTAKE ANSWERS, and the narrowing inside the tick. Even when the
       officer says yes, only the questions the council ALREADY marks as shown
       publicly go in: a question a council keeps off the resident's own screen
       is not one to send to an outside organisation. */
    const intakeLines: string[] = [];
    if (includeIntakeAnswers && sr.typeId && sr.intakeData && typeof sr.intakeData === 'object') {
      const fields = await this.tenant.query<any>(council,
        `SELECT field_key AS "fieldKey", label FROM property.sr_type_field
          WHERE type_id = $1 AND show_public ORDER BY seq`, [sr.typeId]);
      for (const f of fields) {
        const v = (sr.intakeData as any)[f.fieldKey];
        if (v == null || String(v).trim() === '') continue;
        intakeLines.push(`${f.label}: ${String(v).trim()}`);
      }
      if (!intakeLines.length) {
        notices.push('There are no answers to include: this request type\'s questions are either unanswered or are ones the council keeps off the resident\'s own screen, and those are never sent.');
      }
    }

    const subject = `${sr.typeName || 'Service request'} at ${sr.location || 'a location in our area'} (our ref ${sr.reference})`;

    /* 18, because "Kind of problem:" is sixteen characters and a pad of sixteen
       leaves no space after the longest label — "Kind of problem:Bees on Council
       Land" in the first email this composed. The labels are fixed and written
       here, so the width is checked against them rather than guessed. */
    const pad = (s: string) => `${s}:`.padEnd(18);
    const lines: string[] = [];
    lines.push(`${councilName} has received a report about something we understand to be yours.`);
    lines.push('');
    lines.push(`${pad('Our reference')}${sr.reference}`);
    lines.push(`${pad('Reported')}${this.dayText(sr.receivedDate)}`);
    if (sr.typeName) lines.push(`${pad('Kind of problem')}${sr.typeName}`);
    if (sr.location) lines.push(`${pad('Location')}${sr.location}`);
    if (sr.latitude != null && sr.longitude != null) {
      /* THE COORDINATE TRAVELS WITH ITS PROVENANCE, here as everywhere else in
         this product. "Read from the reporter's photograph" and "the centre of
         the rates parcel" are both a latitude and a longitude and they are not
         the same instruction to a crew, least of all somebody else's crew who
         cannot ring the reporter back. */
      const src = ReferralService.LOCATION_SOURCE_WORDS[String(sr.locationSource || '')] || 'origin not recorded';
      const acc = sr.accuracyM != null && Number(sr.accuracyM) > 50
        ? `, could be out by about ${Math.round(Number(sr.accuracyM))} m` : '';
      lines.push(`${pad('Position')}${Number(sr.latitude).toFixed(6)}, ${Number(sr.longitude).toFixed(6)} (${src}${acc})`);
    }
    lines.push('');
    lines.push('WHAT WAS REPORTED');
    lines.push('-----------------');
    lines.push(sr.description ? String(sr.description).trim() : '(no description was given)');
    if (intakeLines.length) {
      lines.push('');
      lines.push('THE COUNCIL\'S OWN QUESTIONS');
      lines.push('---------------------------');
      for (const l of intakeLines) lines.push(l);
    }
    lines.push('');
    lines.push('WHO REPORTED IT');
    lines.push('---------------');
    /* SAID EITHER WAY, which is the part that matters. "Reported by: withheld"
       is information the authority can act on: it tells them not to expect a
       contact and not to ask. A section simply left out would read as an
       oversight and invite a reply asking for the name. */
    const reporterKnown = !!sr.reporterName && sr.isAnonymous !== true;
    if (!reporterKnown) {
      lines.push('The report was made anonymously, so there is nobody to put you in touch with.');
    } else if (includeReporterName || includeReporterContact) {
      if (includeReporterName) lines.push(`Name: ${sr.reporterName}`);
      if (includeReporterContact) {
        if (sr.reporterPhone) lines.push(`Phone: ${sr.reporterPhone}`);
        if (sr.reporterEmail) lines.push(`Email: ${sr.reporterEmail}`);
        if (!sr.reporterPhone && !sr.reporterEmail) lines.push('The council holds no phone number or email address for them.');
      }
      lines.push('');
      lines.push('These details are provided so you can contact them directly about this report. '
        + 'Please do not use them for anything else.');
    } else {
      lines.push('Withheld. The council has not passed on the reporter\'s details, so please deal with '
        + 'the report itself. If you need to speak to them, reply to this address and the council will ask them first.');
    }
    if (photos.some((p) => p.selected)) {
      lines.push('');
      lines.push(`${photos.filter((p) => p.selected).length} photograph(s) taken by the reporter are attached.`);
    }
    lines.push('');
    lines.push('ABOUT THIS MESSAGE');
    lines.push('------------------');
    /* THE THREE SENTENCES THAT MAKE THIS SAFE TO SEND, and the second is the one
       most worth having. A council that forwards a report and says nothing has
       created an ambiguity about who is dealing with it; saying plainly that the
       council is not able to act, and asking to be corrected if the asset is not
       theirs, is what turns a forward into a handover somebody can answer. */
    lines.push(`${councilName} is not the owner of the asset this report is about and is not able to carry out the work.`);
    lines.push('');
    lines.push('If this is NOT yours, please reply to this address and tell us whose it is, and the council '
      + 'will send it to the right organisation.');
    lines.push('');
    lines.push('If you give the report a reference number, please include it in your reply. The council will put '
      + 'it on its own record and tell the person who reported it, which is usually all they want to know.');
    lines.push('');
    lines.push(`Sent from ${councilName}'s service request system. Replies to this address reach the council.`);

    return {
      authorityId, authority: a.name, to: a.email || null, subject, text: lines.join('\n'),
      includeReporterName, includeReporterContact, includeIntakeAnswers,
      photos, attachBytes, attachCapBytes: ReferralService.SEND_ATTACH_CAP_BYTES,
      reporterKnown, previousSends: Number(previous[0]?.n || 0),
      lastSentAt: previous[0]?.last ? new Date(previous[0].last).toISOString() : null,
      problems, notices,
    };
  }

  /** The wording the staff screen and the referral email both use for a
   *  coordinate's origin. One copy, because the two must not disagree about what
   *  "photo" means. */
  private static readonly LOCATION_SOURCE_WORDS: Record<string, string> = {
    photo: 'read from the reporter\'s photograph',
    device: 'the reporter pressed "use my location"',
    property: 'the centre of the property in the council\'s register',
    staff: 'placed by a council officer',
  };

  private dayText(d: any): string {
    if (!d) return 'not recorded';
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return 'not recorded';
    return dt.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' });
  }

  /**
   * Send it.
   *
   * ---- WHAT IS WRITTEN WHEN IT DOES NOT GO ---------------------------------
   * A send can be refused by the outbound gate (a test environment never emails
   * a real organisation), refused because the council has not configured email,
   * or fail at the mail server. All three write a row with the outcome on it and
   * NONE of them set `referral_method = 'system_emailed'`, because a council
   * that believes it sent something it did not is in exactly the position this
   * whole feature exists to avoid. The refusal comes back as a sentence rather
   * than as a thrown error, so the officer can read what happened and ring them
   * instead.
   *
   * ---- WHY A SECOND SEND HAS TO BE ASKED FOR -------------------------------
   * A chase-up a fortnight later is a real thing a council does, so a second
   * send is allowed. A second send four seconds later is a double-click, and the
   * authority receiving two identical reports is a small embarrassment that
   * makes the council look like it is not reading its own screen. So a send to
   * an authority this request has already been sent to is refused unless the
   * caller passes `resend`, and the message says when the first one went.
   */
  async sendOn(council: string, user: string | null, requestId: string, dto: any) {
    const composed = await this.composeSend(council, requestId, dto);
    if (composed.problems.length) {
      throw new BadRequestException(composed.problems.join(' '));
    }
    if (composed.previousSends > 0 && dto?.resend !== true) {
      throw new ConflictException(
        `This request was already sent to ${composed.authority} on ${this.dayText(composed.lastSentAt)}. `
        + 'Send it again only if you are chasing them, and it will be recorded as a second send.');
    }

    /* The photographs, read through `openAttachment` so the sealed blob and the
       external store are handled by the one code path that knows how. Sent as
       base64 because that is what survives the queue and the fan-out, and
       `EmailService.send` decodes it on the way out. */
    const attachments: any[] = [];
    for (const p of composed.photos.filter((x) => x.selected)) {
      try {
        const open = await this.sr.openAttachment(council, p.id);
        const body = await open.body();
        const buf = body.kind === 'buffer' ? body.data : await this.readStream(body);
        attachments.push({ filename: open.filename, contentType: open.contentType, contentBase64: buf.toString('base64') });
      } catch (e: any) {
        /* ONE UNREADABLE PHOTOGRAPH MUST NOT STOP THE REFERRAL. The report is
           the thing that has to reach the authority; the picture is evidence
           that makes it better. So it is dropped, said out loud in the row's
           reason, and the send goes. */
        this.log.warn(`Referral photograph ${p.id} could not be read: ${e?.message || e}`);
      }
    }
    const attachedCount = attachments.length;
    const dropped = composed.photos.filter((x) => x.selected).length - attachedCount;

    let res: any;
    try {
      res = await this.email.send(council, {
        to: composed.to as string,
        subject: composed.subject,
        text: composed.text,
        /* The SAME STRING in the HTML part, inside a <pre>, rather than a second
           rendering of the same content. `body_text` below is stored as evidence
           of what was disclosed, and it can only be that if the text part, the
           HTML part and the stored copy are one string. */
        html: `<pre style="font-family:inherit;white-space:pre-wrap">${this.escapeHtml(composed.text)}</pre>`,
        attachments,
      } as any,
      /* NOT logged against a customer. `logOutboundEmail` resolves the recipient
         to a customer by email address, and an authority's lodgement mailbox is
         not a customer — so it would write nothing, or, worse, would one day
         match a resident who happens to work there. The record of this send goes
         on the REQUEST, below, where an officer looks for it. */
      { userId: user, logComms: false });
    } catch (e: any) {
      res = { sent: false, reason: e?.message || String(e) };
    }

    const outcome: 'sent' | 'withheld' | 'failed' = res?.sent ? 'sent' : (res?.withheld ? 'withheld' : 'failed');
    const reasonParts: string[] = [];
    if (!res?.sent && res?.reason) reasonParts.push(String(res.reason));
    if (dropped > 0) reasonParts.push(`${dropped} photograph(s) could not be read and were not attached.`);

    const written = await this.tenant.withUser(council, user, async (c) => {
      const row = (await c.query(
        `INSERT INTO property.sr_referral_send
           (request_id, authority_id, to_email, subject, body_text,
            included_reporter_name, included_reporter_contact, included_intake_answers,
            photo_count, outcome, outcome_reason, sent_message_id, sent_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [requestId, composed.authorityId, composed.to, composed.subject, composed.text,
          composed.includeReporterName, composed.includeReporterContact, composed.includeIntakeAnswers,
          attachedCount, outcome, reasonParts.join(' ') || null,
          outcome === 'sent' ? (res?.sentMessageId || null) : null, user])).rows[0];

      if (outcome !== 'sent') return { sendId: row.id, sr: null };

      /* ONLY NOW is the request marked as sent on. `system_emailed` is the one
         method value that asserts something left the building, and it is set on
         this line and nowhere else in the product. */
      await c.query(
        `UPDATE property.service_request
            SET referred_authority_id=$2, referred_at=now(), referred_by=$3,
                referral_method='system_emailed', updated_by=$3
          WHERE id=$1`, [requestId, composed.authorityId, user]);

      const sr = (await c.query(`
        SELECT sr.reference_number AS reference, sr.customer_id AS "customerId", sr.is_draft AS "isDraft",
               COALESCE(t.kind, 'service') AS kind
          FROM property.service_request sr
          LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
         WHERE sr.id = $1`, [requestId])).rows[0];

      /* THE REQUEST'S OWN FILE SAYS WHAT WENT OUT. A communication row rather
         than only a history line, because the staff screen's Communications tab
         is where an officer looks for "what did we send", and because the row
         holds the whole body: an officer asked in a year's time what the council
         told Hunter Water can read the email rather than a summary of it. */
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
         VALUES ('service_request',$1,'email','outbound',$2,$3,now(),$4)`,
        [requestId, composed.subject, composed.text, user]);

      const disclosed = [
        composed.includeReporterName ? 'their name' : null,
        composed.includeReporterContact ? 'their contact details' : null,
        composed.includeIntakeAnswers ? 'their answers to the council\'s questions' : null,
      ].filter(Boolean) as string[];
      await c.query(
        `INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by)
         SELECT $1, status_id, status_id, $2, $3 FROM property.service_request WHERE id=$1`,
        [requestId,
          `Sent to ${composed.authority} by email (${composed.to}). `
          + `${attachedCount} photograph(s) attached. `
          + (disclosed.length ? `Reporter's details disclosed: ${disclosed.join(', ')}.` : 'No reporter details were disclosed.'),
          user]);

      /* THE RESIDENT IS TOLD WHAT WAS SHARED, not merely that something was.
         "We referred it" leaves them wondering what the other organisation now
         knows about them, and the answer is a fact the council holds and they do
         not. It is a visible comment so it survives the notification being
         swiped away, and the officer can turn it off for the rare case where
         telling them is the wrong call. */
      if (dto?.tellResident !== false && sr?.customerId && !sr.isDraft) {
        const what = disclosed.length
          ? `We gave them ${disclosed.join(', ')} so they can contact you directly.`
          : 'We did not give them your name or contact details.';
        const pics = attachedCount
          ? ` We sent ${attachedCount === 1 ? 'the photograph' : `the ${attachedCount} photographs`} you took.`
          : '';
        await c.query(
          `INSERT INTO property.sr_comment (request_id, body, is_internal, author_user_id, author_name)
           VALUES ($1,$2,false,$3,(SELECT display_name FROM platform.app_user WHERE id=$3))`,
          [requestId,
            `${composed.authority} looks after this, so the council has sent your report on to them, `
            + `with what you described and where it is.${pics} ${what}`,
            user]);
        return { sendId: row.id, sr };
      }
      return { sendId: row.id, sr: null };
    });

    if (written.sr) {
      await this.notifications.notifyCustomer(council, {
        customerId: written.sr.customerId,
        categoryCode: 'service_updates',
        topicCode: 'service_requests',
        title: `${written.sr.reference} — sent on to ${composed.authority}`,
        body: `${composed.authority} looks after this, so the council has sent your report on to them.`,
        linkScreen: written.sr.kind === 'councillor' ? 'CouncillorRequestDetail' : 'ServiceRequestDetail',
        linkParams: { id: requestId, reference: written.sr.reference },
      });
    }

    if (outcome === 'sent') {
      return {
        sent: true, sendId: written.sendId, authority: composed.authority, to: composed.to,
        photos: attachedCount,
        message: `Sent to ${composed.authority} at ${composed.to}.`
          + (attachedCount ? ` ${attachedCount} photograph(s) attached.` : '')
          + (dropped ? ` ${dropped} photograph(s) could not be read and were not attached.` : ''),
      };
    }
    /* RETURNED, NOT THROWN, and the same shape either way. The officer needs to
       know it did not go so they can ring them instead, and a 500 with a stack
       trace is not that. `withheld` is reported differently from `failed`
       because a test environment refusing to email a real water authority is
       the system working, not a fault. */
    return {
      sent: false, withheld: outcome === 'withheld', sendId: written.sendId,
      authority: composed.authority, to: composed.to,
      message: outcome === 'withheld'
        ? `Nothing was sent, on purpose: ${res?.reason} The attempt is recorded against the request, so you can see it was tried.`
        : `This could not be sent to ${composed.authority}: ${res?.reason || 'the mail server refused it'}. `
          + 'Nothing has reached them, so the request is not marked as sent on. Ring them instead and record the referral.',
    };
  }

  private async readStream(body: { kind: 'stream'; stream: any }): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const c of body.stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    return Buffer.concat(chunks);
  }

  private escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  private trimOrNull(v: any): string | null {
    const s = v == null ? '' : String(v).trim();
    return s ? s : null;
  }
}
