import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { LetterheadService } from '../brand/letterhead.service';
import { TenantService } from '../database/tenant.service';
import { BrandService } from '../brand/brand.service';
import { EmailService } from '../email/email.service';
import { brandedEmail, esc, INK, MUT } from '../common/email-template';
import { noteRendered } from '../communications/rendered-provenance';

/* =============================================================================
 * MESSAGE TEMPLATES - a council's own wording for the notices it sends.
 *
 * Migration 0259 has the schema and the argument for it. This is the renderer.
 *
 * ========================== THE RULE THAT MATTERS ============================
 *
 * A template is a FALLBACK, never a requirement. `render()` returns null when a
 * council has not written one, and every caller keeps the wording it has today
 * on null. A council that configures nothing must go on getting exactly the
 * emails it gets now, because the alternative is that an upgrade quietly stops
 * a rates reminder going out.
 *
 * ===================== WHY AN UNKNOWN FIELD RESOLVES EMPTY ====================
 *
 * The letter templates leave an unknown `{{field}}` standing in the output, and
 * that is right for a letter: an officer reads it before it goes, sees the
 * braces, and fixes them. Nobody reads these. A notice is generated thousands
 * of times a year and goes straight to a resident, so a standing placeholder is
 * not a prompt to anybody, it is just a resident receiving "Your {{typeName}}
 * report". So here an unknown field resolves to NOTHING, and the editor is told
 * about it at the point where somebody can still act: `unknownFields()` lists
 * every field a template uses that its event does not offer, and the screen
 * shows them before the template is saved.
 * ===========================================================================*/

type Row = Record<string, any>;

/** The blocks a staff member can put in a message. */
export type Block =
  | { type: 'banner'; title?: string; eyebrow?: string }
  | { type: 'heading'; text?: string }
  | { type: 'paragraph'; text?: string }
  | { type: 'list'; items?: string[] }
  | { type: 'details'; rows?: Array<{ label?: string; value?: string }> }
  | { type: 'note'; text?: string };

export const BLOCK_TYPES = ['banner', 'heading', 'paragraph', 'list', 'details', 'note'] as const;

/** Content the SENDER supplies rather than the template. See the note in
 *  renderWith: one caller, already sanitised, never typed by a staff member. */
export type RenderOpts = {
  appendHtml?: string; appendText?: string;
  /** The staff PREVIEW, drawn in an iframe. The council's crest comes back as a
   *  data URI rather than a `cid:`, which resolves to nothing outside a mail
   *  message. Everything else is identical, because the whole value of this
   *  preview is that it is produced by the code that sends. */
  inline?: boolean;
};

export type Rendered = {
  subject: string;
  html: string;
  /** The plain-text alternative part, for clients that will not render HTML. */
  text: string;
  /** One line for a text message or a lock screen, or null to keep what the
   *  notice already says. */
  shortText: string | null;
  templateId: string;
  templateName: string;
};

/** Every `{{field}}` a string mentions. */
function fieldsIn(s: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of String(s ?? '').matchAll(/\{\{\s*(\w+)\s*\}\}/g)) out.push(m[1]);
  return out;
}

/**
 * Resolve `{{field}}` against the values.
 *
 * Same syntax as the document templates, deliberately: this product already has
 * three merge implementations and a fourth spelling would be the fifth thing a
 * council has to learn. The difference is the miss, explained in the header.
 */
function merge(s: string | null | undefined, values: Record<string, any>): string {
  return String(s ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => {
    const v = values[k];
    return v === undefined || v === null ? '' : String(v);
  });
}

@Injectable()
export class MessageTemplateService {
  constructor(
    private readonly tenant: TenantService,
    private readonly brand: BrandService,
    private readonly email: EmailService,
    private readonly letterhead: LetterheadService,
  ) {}

  /* =========================================================================
   * THE CATALOGUE
   * ======================================================================= */

  /** Every event, its fields, and whether this council has written wording. */
  async catalogue(council: string): Promise<Row[]> {
    const events = await this.tenant.query(council, `
      SELECT e.*,
             t.id AS template_id, t.name AS template_name, t.updated_at AS template_updated_at
        FROM platform.message_event e
        LEFT JOIN platform.message_template t ON t.event_key = e.key AND t.is_active
       WHERE e.is_active
       ORDER BY e.sort_order, e.name`);
    const fields = await this.tenant.query(council,
      'SELECT * FROM platform.message_field ORDER BY sort_order, field');
    const global = fields.filter((f: Row) => !f.event_key);
    for (const e of events) {
      e.fields = [...global, ...fields.filter((f: Row) => f.event_key === e.key)];
    }
    return events;
  }

  async getTemplate(council: string, id: string): Promise<Row> {
    const [t] = await this.tenant.query(council, `
      SELECT t.*, e.name AS event_name, e.description AS event_description, e.sample, e.module_code
        FROM platform.message_template t
        JOIN platform.message_event e ON e.key = t.event_key
       WHERE t.id = $1`, [id]);
    if (!t) throw new NotFoundException('Template not found');
    t.fields = await this.fieldsFor(council, t.event_key);
    t.unknownFields = this.unknownFields(t.subject, t.blocks, t.short_text, t.fields.map((f: Row) => f.field));
    return t;
  }

  private async fieldsFor(council: string, eventKey: string): Promise<Row[]> {
    return this.tenant.query(council, `
      SELECT * FROM platform.message_field
       WHERE event_key IS NULL OR event_key = $1
       ORDER BY event_key NULLS FIRST, sort_order, field`, [eventKey]);
  }

  /** Fields the wording uses that its event does not offer. */
  unknownFields(subject: string | null, blocks: any, shortText: string | null, allowed: string[]): string[] {
    const known = new Set(allowed);
    const used = new Set<string>();
    for (const f of fieldsIn(subject)) used.add(f);
    for (const f of fieldsIn(shortText)) used.add(f);
    for (const b of (Array.isArray(blocks) ? blocks : []) as Block[]) {
      if ((b as any).text) fieldsIn((b as any).text).forEach((f) => used.add(f));
      if ((b as any).title) fieldsIn((b as any).title).forEach((f) => used.add(f));
      if ((b as any).eyebrow) fieldsIn((b as any).eyebrow).forEach((f) => used.add(f));
      for (const i of (b as any).items || []) fieldsIn(i).forEach((f) => used.add(f));
      for (const r of (b as any).rows || []) {
        fieldsIn(r?.label).forEach((f) => used.add(f));
        fieldsIn(r?.value).forEach((f) => used.add(f));
      }
    }
    return [...used].filter((f) => !known.has(f)).sort();
  }

  /* =========================================================================
   * SAVING
   * ======================================================================= */

  async save(council: string, userId: string | null, body: Row): Promise<Row> {
    if (!body?.eventKey) throw new BadRequestException('Say which event this wording is for.');
    if (!body?.subject || !String(body.subject).trim()) {
      throw new BadRequestException('An email needs a subject line.');
    }
    const blocks = this.cleanBlocks(body.blocks);
    if (!blocks.length) throw new BadRequestException('Add at least one paragraph, so the email says something.');

    return this.tenant.withUser(council, userId, async (c) => {
      const { rows: [ev] } = await c.query(
        'SELECT key, name FROM platform.message_event WHERE key = $1 AND is_active', [body.eventKey]);
      if (!ev) throw new NotFoundException('That event is not in the catalogue.');

      if (body.id) {
        const { rows: [t] } = await c.query(`
          UPDATE platform.message_template
             SET name = $2, subject = $3, blocks = $4::jsonb, short_text = $5,
                 notes = $6, is_active = coalesce($7, is_active), updated_by = $8
           WHERE id = $1 RETURNING id`,
          [body.id, body.name || ev.name, body.subject, JSON.stringify(blocks),
           body.shortText || null, body.notes || null, body.isActive, userId]);
        if (!t) throw new NotFoundException('Template not found');
        return t.id;
      }
      /* One active template per event is a partial unique index, so a second
         one is refused by the database. Said in a sentence here rather than
         left as a constraint violation, because "duplicate key value violates
         uq_message_template_active" tells a staff member nothing. */
      const { rows: [existing] } = await c.query(
        'SELECT id FROM platform.message_template WHERE event_key = $1 AND is_active', [body.eventKey]);
      if (existing) {
        throw new BadRequestException(
          'There is already wording for this event. Edit that one, or switch it off first so the old words stay on file.');
      }
      const { rows: [t] } = await c.query(`
        INSERT INTO platform.message_template (event_key, name, subject, blocks, short_text, notes, created_by, updated_by)
        VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$7) RETURNING id`,
        [body.eventKey, body.name || ev.name, body.subject, JSON.stringify(blocks),
         body.shortText || null, body.notes || null, userId]);
      return t.id;
    }).then((id: string) => this.getTemplate(council, id));
  }

  /** Drop anything that is not a block we know how to render, and anything
   *  empty, so a stray object from a client cannot reach the renderer. */
  private cleanBlocks(input: any): Block[] {
    const out: Block[] = [];
    for (const b of Array.isArray(input) ? input : []) {
      const type = String(b?.type || '');
      if (!(BLOCK_TYPES as readonly string[]).includes(type)) continue;
      if (type === 'details') {
        const rows = (Array.isArray(b.rows) ? b.rows : [])
          .map((r: any) => ({ label: String(r?.label ?? '').trim(), value: String(r?.value ?? '').trim() }))
          .filter((r: any) => r.label || r.value);
        if (rows.length) out.push({ type: 'details', rows });
      } else if (type === 'list') {
        const items = (Array.isArray(b.items) ? b.items : [])
          .map((i: any) => String(i ?? '').trim()).filter(Boolean);
        if (items.length) out.push({ type: 'list', items });
      } else if (type === 'banner') {
        const title = String(b.title ?? '').trim();
        const eyebrow = String(b.eyebrow ?? '').trim();
        if (title || eyebrow) out.push({ type: 'banner', title, eyebrow });
      } else {
        const text = String(b.text ?? '').trim();
        if (text) out.push({ type, text } as Block);
      }
    }
    return out;
  }

  async remove(council: string, userId: string | null, id: string): Promise<void> {
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(
      'DELETE FROM platform.message_template WHERE id = $1', [id])).rowCount);
    if (!n) throw new NotFoundException('Template not found');
  }

  /* =========================================================================
   * RENDERING
   *
   * Blocks map onto the house email wrapper rather than onto raw HTML:
   *
   *   banner   the coloured band at the top. Optional, and when it is absent
   *            the subject is used, because an email whose band and subject
   *            disagree looks like two emails.
   *   details  becomes the small label/value table the wrapper already draws.
   *   note     becomes the footer under the rule.
   *   the rest becomes the body, in order.
   *
   * Every piece of text is escaped. A staff member types words, not markup, and
   * a template that can carry markup is a template somebody eventually pastes a
   * tracking pixel or a broken <div> into. Newlines become <br>, which is the
   * only formatting the block editor can produce.
   * ======================================================================= */

  async render(council: string, eventKey: string, values: Record<string, any> = {},
               opts: RenderOpts = {}): Promise<Rendered | null> {
    const [t] = await this.tenant.query(council, `
      SELECT t.id, t.name, t.subject, t.blocks, t.short_text, t.event_key, t.updated_at,
             e.name AS event_name
        FROM platform.message_template t
        JOIN platform.message_event e ON e.key = t.event_key
       WHERE t.event_key = $1 AND t.is_active`, [eventKey]);
    if (!t) return null;
    return this.renderWith(council, t, values, opts);
  }

  /** The same render, given a template row. Shared by render() and preview(),
   *  so what a staff member previews is produced by the code that will send. */
  async renderWith(council: string, t: Row, values: Record<string, any>, opts: RenderOpts = {}): Promise<Rendered> {
    const tokens = await this.brand.tokens(council);
    const councilName = await this.councilName(council);
    /* The values every event offers, filled in here so no call site has to
       remember them, and overridable by the caller because a preview supplies
       its own sample council name. */
    const vals: Record<string, any> = {
      councilName,
      today: new Date().toLocaleDateString('en-AU', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      /* `customerName` is offered on EVERY event, so it has to RESOLVE on every
         event, and the only place that is true of is here.
         It used to be supplied by `notifyCustomer` alone. That was right for the
         notifications and wrong for the five messages that do not go through it
         - an invoice, a statement, an overdue notice, a certificate and a
         generated document - because each of those renders straight from this
         service. A council that wrote "Dear {{customerName}}," saw exactly that
         in the staff preview, which injects a sample name, test-sent it to
         itself and saw it again, and every resident received "Dear ,". A field
         that is only ever blank for the person it is addressed to is the hardest
         kind of defect to see from inside the product.
         "there" rather than an empty string because these are sentences. "Dear
         there," is a mail merge with a gap in it, which everybody has received
         at some point; "Dear ," is a broken system. A caller that knows the name
         still wins, because the spread below overrides this. */
      customerName: 'there',
      ...values,
    };

    const blocks: Block[] = Array.isArray(t.blocks) ? t.blocks : [];
    const subject = merge(t.subject, vals).trim() || String(t.event_name || 'A message from your council');

    const banner = blocks.find((b) => b.type === 'banner') as any;
    const details = blocks.filter((b) => b.type === 'details') as any[];
    const notes = blocks.filter((b) => b.type === 'note') as any[];
    const body = blocks.filter((b) => !['banner', 'details', 'note'].includes(b.type));

    const para = (s: string) =>
      `<p style="margin:0 0 12px">${esc(merge(s, vals)).replace(/\n/g, '<br>')}</p>`;

    const bodyHtml = body.map((b: any) => {
      if (b.type === 'heading') {
        return `<div style="font-size:15px;font-weight:700;color:${INK};margin:18px 0 6px">`
          + `${esc(merge(b.text, vals))}</div>`;
      }
      if (b.type === 'list') {
        return `<ul style="margin:0 0 12px;padding-left:20px">`
          + b.items.map((i: string) => `<li style="margin:0 0 4px">${esc(merge(i, vals))}</li>`).join('')
          + `</ul>`;
      }
      return para(b.text);
    }).join('') || para('');

    /* The one place HTML that was not typed into a block enters a message: the
       body of a knowledge-base article a staff member is emailing to a resident.
       It is the POINT of that message, and it cannot be a merge field because a
       merge field is escaped - which is correct for every other value and would
       turn an article into a page of visible tags.
       The caller passes it already through sanitizeRichHtml, and there is
       exactly one caller (KbService.emailArticle). It is a parameter rather than
       a block type on purpose: a staff member must not be able to type raw HTML
       into a template, which is the rule the whole block editor exists to keep. */
    const composed = bodyHtml + (opts.appendHtml || '');

    const rows: Array<[string, string]> = [];
    for (const d of details) {
      for (const r of d.rows || []) {
        const value = merge(r.value, vals).trim();
        /* A detail row whose value did not resolve is DROPPED rather than
           printed with an empty right-hand column. "Collection date:" followed
           by nothing tells a resident less than not mentioning it. */
        if (value) rows.push([merge(r.label, vals), value]);
      }
    }

    const footer = notes.map((n: any) => merge(n.text, vals).trim()).filter(Boolean).join(' ')
      || `Sent by ${councilName}.`;

    /* The council's letterhead - its crest above, its contact details below -
       wrapped around the wording a staff member wrote. The two are deliberately
       separate things: the blocks are what this notice says, and the letterhead
       is what every notice looks like. A staff member editing the wording of a
       waste booking should not be able to change the council's phone number,
       and should not have to retype it either. */
    const lh = await this.letterhead.parts(council, { inline: opts.inline === true });
    const html = brandedEmail(tokens, {
      title: (banner && merge(banner.title, vals).trim()) || subject,
      eyebrow: (banner && merge(banner.eyebrow, vals).trim()) || null,
      bodyHtml: composed,
      rows: rows.length ? rows : null,
      footer,
      logo: lh.logo, contact: lh.contact, band: lh.band,
    });

    /* The plain-text part, built from the same blocks rather than by stripping
       tags out of the HTML. Stripping is how a footer ends up in the middle of
       a sentence. */
    const textParts: string[] = [];
    for (const b of body as any[]) {
      if (b.type === 'list') textParts.push(b.items.map((i: string) => `- ${merge(i, vals)}`).join('\n'));
      else textParts.push(merge(b.text, vals));
    }
    if (opts.appendText) textParts.push(opts.appendText);
    for (const [k, v] of rows) textParts.push(`${k}: ${v}`);
    textParts.push(`- ${councilName}`);
    const text = textParts.filter(Boolean).join('\n\n');

    /* ---- WHICH WORDING PRODUCED THESE BYTES -------------------------------
     *
     * Recorded HERE, against the exact string this method just built, because
     * this is the one method that renders. The archive is written much later, in
     * `EmailService.send`, which by then holds a finished string and cannot know
     * whether a council's own template wrote it, the code's built-in wording did,
     * or a certificate's covering note did.
     *
     * It is a note the renderer leaves rather than an argument `send` takes, and
     * that distinction is the same one the archive itself rests on: an argument is
     * a thing eleven callers have to remember, and the one that forgot would be
     * the one somebody asked about. A new sender gets provenance for free.
     *
     * `updated_at` is the VERSION. A template is edited in place, so the id alone
     * does not say which words were merged into this message — and re-rendering
     * the template next March reproduces what would be sent then, not what was
     * sent now. That is the whole reason the sent copy has to be kept at all.
     *
     * See rendered-provenance.ts for what a miss means (nothing important) and
     * why it never stores a guess. */
    noteRendered(html, {
      templateId: t.id ?? null,
      templateName: t.name ?? null,
      templateUpdatedAt: t.updated_at ? new Date(t.updated_at).toISOString() : null,
      eventKey: t.event_key ?? null,
    });

    return {
      subject,
      html,
      text,
      shortText: t.short_text ? merge(t.short_text, vals).trim() || null : null,
      templateId: t.id,
      templateName: t.name,
    };
  }

  /** What a staff member sees before they save, rendered by the send path. */
  async preview(council: string, opts: {
    id?: string; eventKey?: string; subject?: string; blocks?: any; shortText?: string | null;
    /** false renders it for SENDING, with the crest as a `cid:` the message
     *  carries. Only testSend passes that; a preview drawn on the screen is an
     *  iframe, where a cid resolves to nothing. */
    inline?: boolean;
    /**
     * Render it as it looks on the WORST day: every field that is not always
     * supplied, empty.
     *
     * The ordinary preview fills in a sample for everything, which is what makes
     * it a faithful picture of the common case and a completely misleading one for
     * the fields that are sometimes absent. A council writing "Reason:
     * {{decisionReason}}" saw "Reason: Verified against the rates record." and had
     * no way to see "Reason:" - which is what a refusal with no typed reason
     * actually sends, and a hardship refusal is the most carefully read email a
     * rates office produces.
     *
     * So the author can switch between the two. This is not a separate renderer:
     * it is the same render with some values removed, because a second renderer
     * would be a second answer to "what does this look like".
     */
    blankOptional?: boolean;
  }): Promise<Row> {
    let t: Row;
    let eventKey: string;
    if (opts.id) {
      t = await this.getTemplate(council, opts.id);
      eventKey = t.event_key;
      /* Unsaved edits win, so the preview shows what is on the screen rather
         than what was last saved. A preview that ignores the current edit is a
         preview nobody trusts twice. */
      if (opts.subject !== undefined) t.subject = opts.subject;
      if (opts.blocks !== undefined) t.blocks = this.cleanBlocks(opts.blocks);
      if (opts.shortText !== undefined) t.short_text = opts.shortText;
    } else {
      if (!opts.eventKey) throw new BadRequestException('Say which event this wording is for.');
      eventKey = opts.eventKey;
      const [ev] = await this.tenant.query(council,
        'SELECT name FROM platform.message_event WHERE key = $1', [eventKey]);
      if (!ev) throw new NotFoundException('That event is not in the catalogue.');
      t = { id: null, name: ev.name, event_name: ev.name, subject: opts.subject || '',
            blocks: this.cleanBlocks(opts.blocks), short_text: opts.shortText || null };
    }

    const [ev] = await this.tenant.query(council,
      'SELECT sample FROM platform.message_event WHERE key = $1', [eventKey]);
    const fields = await this.fieldsFor(council, eventKey);
    const sample: Record<string, any> = { customerName: 'Gloria Jean', ...(ev?.sample || {}) };
    /* Emptied rather than deleted, so the renderer still resolves the key and the
       author sees the gap the resident will see rather than a stray {{token}}. */
    const optional = fields.filter((f: Row) => f.always_present === false);
    if (opts.blankOptional) for (const f of optional) sample[f.field as string] = '';
    const rendered = await this.renderWith(council, t, sample, { inline: opts.inline !== false });
    return {
      ...rendered,
      sample,
      blankOptional: opts.blankOptional === true,
      /* The fields the author is being shown, and the sentence for each. Returned
         with the preview rather than fetched separately so the screen cannot show
         a mark for a field the preview did not blank. */
      optionalFields: optional.map((f: Row) => ({ field: f.field, label: f.label, blankWhen: f.blank_when })),
      unknownFields: this.unknownFields(t.subject, t.blocks, t.short_text, fields.map((f: Row) => f.field)),
    };
  }

  /**
   * Send the preview to a real address.
   *
   * This is the test the product did not have. The existing one on the email
   * settings screen sends a hardcoded unbranded sentence: it proves the
   * credentials work and nothing about whether a council's own wording arrives
   * looking right in Outlook. This one goes through the same renderer, the same
   * branded wrapper and the same EmailService as a live notice.
   */
  async testSend(council: string, userId: string | null, to: string, opts: Row): Promise<Row> {
    if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(to).trim())) {
      throw new BadRequestException('Enter the address to send the test to.');
    }
    /* `inline: false`, so the crest is the `cid:` the sent message carries
       rather than the data URI the on-screen preview uses. Without this the one
       feature whose entire job is "see what your residents will actually get"
       would have sent something subtly different from what it sends. */
    const p = await this.preview(council, { ...opts, inline: false });
    const res: any = await this.email.send(council, {
      to: String(to).trim(),
      subject: `[Test] ${p.subject}`,
      html: p.html,
      text: p.text,
    }, { userId, commsKind: 'email', logComms: false });
    return {
      sent: !!res?.sent,
      reason: res?.reason || null,
      withheld: !!res?.withheld,
      subject: p.subject,
    };
  }

  private async councilName(council: string): Promise<string> {
    /* The same lookup the notifications module uses, and deliberately the same
       fallback: a notice signed "Your council" is odd, and a notice signed with
       the demonstration council's name on a real install is worse. */
    const [c] = await this.tenant.query(council,
      'SELECT name FROM platform.council WHERE code = $1', [council]).catch(() => [] as any);
    return c?.name || 'Your council';
  }
}
