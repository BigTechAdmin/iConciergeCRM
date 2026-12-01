import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { BrandService } from '../brand/brand.service';
import { printTheme } from '../common/print-theme';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { fileRegisterOf } from '../records/file-parts';

/* =============================================================================
 * WHAT THE COUNCIL SENT, AS A DOCUMENT ON THE FILE.
 *
 * ====================== WHY THIS EXISTS AT ALL ==============================
 *
 * `PlanningService.notifyParties` notified the parties on a development
 * application by writing a `property.communication` row — a subject and a body,
 * as text — and a status-history breadcrumb. Nothing was generated and nothing
 * was kept.
 *
 * Neighbour notification is the part of a development application most likely to
 * be challenged, and the challenge is always about ONE neighbour: "I was never
 * told." A timeline row saying "Notified 6 parties: …" is the council's own note
 * that it happened. It is not the letter, it does not say what the letter said,
 * and it cannot be produced. That is the gap this closes, in the words of the
 * records specialist who named it: the letter as sent, with the date and the
 * recipient.
 *
 * ==================== ONE DOCUMENT PER SEND, PER RECIPIENT ==================
 *
 * Not one per batch. A council challenged on notification is challenged about a
 * single neighbour on a single date, and a batch document would answer with a
 * list that includes them — which is a weaker answer, and one that hands the
 * other six neighbours' names to whoever asked. One document, one recipient, one
 * date. It is also what makes a RE-SEND honest: sending twice produces two
 * documents, because a council that notified again must be able to show both.
 *
 * ================== THE ORDINARY ATTACHMENT PATH, DELIBERATELY ==============
 *
 * The bytes go into `property.attachment` through AttachmentStorageService, the
 * same as a scanned plan. That is not laziness — it is the whole point:
 *
 *   • it is encrypted by the same sweep (storage/blob-crypto.ts);
 *   • it can be relocated to the same share or bucket (ATTACHMENT_STORAGE), so a
 *     council generating thousands of letters is not growing its nightly dump;
 *   • it is DESCRIBED AS A RECORD by RecordMetadataService.capture, which means
 *     it inherits the development application's own mapping through
 *     disposal.class_for_record and is sentenced like everything else on the
 *     file.
 *
 * A generated letter that is not sentenced is exactly the gap this work exists
 * to close, one level up: a council would have solved "we cannot produce what we
 * sent" and created "we hold notification correspondence for ever, under no
 * authority".
 *
 * ===================== THE COUNCIL'S WORDING, OUR EVIDENCE ==================
 *
 * The body comes from the council's own template (0228). The facts that make the
 * document EVIDENCE — the council, the application number, the recipient, the
 * date sent and the channel — are stamped above it by this file and cannot be
 * edited away, because a council that reworded its letter and dropped the
 * application number would have a stack of letters that prove nothing. Same for
 * the message as sent: where a council's wording does not carry {{message}}, it
 * is added rather than a letter being issued that is not evidence of what was
 * said.
 *
 * ============== THIS SECTION USED TO SAY "AND NO PDF IS COMING" =============
 *
 * It said: HTML, rendered exactly as the s10.7 certificate and the rate notice
 * are; LGERP installs on a council PC with no internet, so a PDF dependency is
 * not available to add; and what matters legally is what the document SAYS.
 *
 * The first and third points still hold and the second one was overtaken. There
 * is a PDF writer in this product now — common/pdf.ts, built on node:zlib and
 * nothing else, on the same argument that produced common/xlsx.ts — and every
 * printable route answers to `?format=pdf`. So the sentence has to be corrected
 * rather than left standing, because a comment that is no longer true is worse
 * than no comment.
 *
 * WHAT IS STORED HERE IS STILL HTML, and that is now a choice rather than a
 * limitation. Two reasons, both about this particular document:
 *
 *   • It is EVIDENCE OF WHAT WAS SAID, and the privacy property that matters is
 *     that the letter to one submitter does not name another. db/planningtest.js
 *     asserts exactly that by reading the stored bytes and looking for the other
 *     person's name. In a PDF the text is inside a compressed stream, so the same
 *     assertion would have to decompress it to be worth anything — a test that
 *     can only read the file one way is a test that will eventually be weakened
 *     rather than fixed.
 *   • The stored document is also what the post-erasure sweep searches, for the
 *     same reason the sent-message archive keeps its body as `text` (0276): a
 *     name inside a compressed stream is a name an erasure cannot find.
 *
 * So the letter is filed as HTML and printed as a PDF on the way out: the file
 * view's download serves the record, and `?format=pdf` on the print route serves
 * the thing a council posts. If that ever needs to be the stored form too, the
 * decompressing reader in db/pdftest.js is the piece that would make the privacy
 * assertions hold, and it exists.
 * ===========================================================================*/

/** The kinds of correspondence LGERP generates a document for. The value is the
 *  key into property.document_template.correspondence_kind (0228). */
export type CorrespondenceKind =
  | 'da_notification'
  | 'da_determination'
  | 'da_info_request'
  | 'da_referral'
  /* A NOTICE SERVED ON A PARTY ABOUT A BREACH (0231).
   *
   * The one kind of correspondence this service refused to generate, because a
   * breach recorded no service at all: no party, no address, no time, no method,
   * no server. A served-notice document that cannot name who it was served on is
   * worse than no document — it prints on a council letterhead, goes on the file,
   * looks like evidence and proves nothing. `property.da_breach_service` is where
   * the facts now live; PlanningService.issueBreachNotice refuses to call this at
   * all until they are complete, and says which are missing. */
  | 'da_breach_notice';

export type IssueRequest = {
  kind: CorrespondenceKind;
  /** Where the document is FILED — a records register, or a PART of a file
   *  (records/file-parts.ts). A notification letter is filed against the
   *  APPLICATION, never the party it went to; a served notice is filed against
   *  the NOTICE, because a file with five enforcement documents on it has to say
   *  which breach each of them was about. Either way the register it is
   *  DESCRIBED and sentenced under is the file's — see the capture below — so it
   *  inherits the development application's own mapping rather than landing in a
   *  register nobody has been offered a mapping for. */
  entityCode: string;
  recordId: string;
  /** The council's filing category, stored in attachment.field_code — the half
   *  of the classification key an officer would otherwise have to type. Naming
   *  notification correspondence separately from lodged plans is what lets a
   *  council sentence the two differently if their authority says so. */
  documentType: string;
  /** The business reference: the application number. Becomes the EDRMS
   *  container and the record's reference. */
  reference: string;
  recipientName: string;
  recipientRole?: string | null;
  /** email | sms | letter | notice — how it went. */
  channel: string;
  subject: string;
  /** The body AS SENT. Not a summary of it. */
  body: string;
  /** The date it was sent, ISO. Not "now" — a backdated record is still a
   *  record of what was sent on the day it was sent. */
  sentOn: string;
  /** Extra merge values for the template (proposal, property address, …). */
  merge?: Record<string, string | null | undefined>;
  /**
   * EXTRA STAMPED FACTS, in the evidence block, above the council's wording.
   *
   * The five facts every generated document carries — reference, recipient,
   * date, channel, subject — are the ones every kind of correspondence has. A
   * SERVED NOTICE has five more that are the entire reason the document exists:
   * the address it was served at, the time of day, the method, who served it and
   * which notice it is. They belong with the other five rather than in the
   * council's editable body, because a council that reworded its notice and
   * dropped the address would have a stack of paper that proves nothing.
   *
   * Empty values are dropped rather than printed as a blank row: an evidence
   * table with "Served at: —" in it reads as a fact somebody checked and did not
   * find, which is not the same as a fact nobody was asked for. The caller is
   * what decides whether a missing fact is allowed at all.
   */
  evidence?: Array<{ label: string; value: string | null | undefined }>;
  /**
   * The words the evidence block uses for its three stamped facts, and the verb
   * the footer uses.
   *
   * A served notice is not "sent" and the person it names is not a "recipient" —
   * it is served ON somebody, at a place, by a method, and a document that says
   * "Date sent" beside a notice affixed to a fence is a document that reads as
   * though nobody looked at it. Defaults are the correspondence words, so every
   * existing caller produces byte-identical output.
   */
  labels?: { recipient?: string; date?: string; channel?: string; verb?: string; stamp?: string };
  user: string | null;
};

export type IssueResult = {
  /** The generated document, or null when nothing could be generated. */
  attachmentId: string | null;
  /** Why not, in the words the officer is shown. Null on success. */
  failure: string | null;
  bytes: number;
};

const MAX_TEMPLATE_MISS = 300;

@Injectable()
export class CorrespondenceService {
  private readonly log = new Logger('Correspondence');

  constructor(
    private readonly tenant: TenantService,
    private readonly brand: BrandService,
    private readonly storage: AttachmentStorageService,
    private readonly records: RecordMetadataService,
  ) {}

  /**
   * Generate the document for one send, store it, and describe it as a record.
   *
   * NEVER THROWS. See the header of planning.service.ts's notifyParties for the
   * argument: the notification is a record of something a council has already
   * done in the world, and refusing to record it because a letter could not be
   * rendered would lose the fact as well as the letter. The failure comes back
   * in `failure`, is logged at error level, and is put in front of the officer
   * by the caller — a gap that is VISIBLE is a different thing from the silent
   * gap this whole piece of work exists to close.
   *
   * Everything it does to the database happens inside a SAVEPOINT on the
   * caller's transaction. Without that, a failed INSERT here would abort the
   * caller's transaction outright and take the notification with it — the same
   * trap RecordMetadataService.capture documents, and for the same reason.
   */
  async issue(council: string, client: PoolClient | { query: PoolClient['query'] }, req: IssueRequest): Promise<IssueResult> {
    const id = randomUUID();
    let placed: Awaited<ReturnType<AttachmentStorageService['put']>> | null = null;
    const sp = `sp_corr_${id.replace(/-/g, '').slice(0, 12)}`;
    try {
      const tpl = await this.template(council, req.kind, client);
      if (!tpl) {
        // NOT papered over with a wording of our own. A council that has retired
        // or replaced its notification letter has said something about what goes
        // out in its name, and substituting LGERP's paragraph for it would put
        // words a council never approved onto a document that is evidence.
        return {
          attachmentId: null, bytes: 0,
          failure: `No active “${req.kind}” correspondence template — the letter could not be generated. `
            + `Add or re-activate one under Administration → Document Templates; the notification itself is recorded.`,
        };
      }
      const html = await this.render(council, tpl, req);
      const buf = Buffer.from(html, 'utf8');

      // The bytes go out to the configured store BEFORE the row, exactly as
      // AttachmentsService.upload does, and the id is minted here rather than by
      // the database because it is part of the AAD binding this file's
      // ciphertext to this row.
      placed = await this.storage.put(
        { council, table: 'property.attachment', column: 'content', rowKey: id }, 'doc', buf, 'text/html');

      await client.query(`SAVEPOINT ${sp}`);
      try {
        await client.query(
          `INSERT INTO property.attachment
             (id, entity_code, record_id, field_code, file_name, mime_type, byte_size, checksum_sha256,
              storage, storage_path, content, uploaded_by, storage_sealed, document_date)
           VALUES ($1,$2,$3,$4,$5,'text/html',$6,$7,$8,$9,$10,$11,$12,$13)`,
          [id, req.entityCode, req.recordId, req.documentType, this.fileName(req), buf.length,
           // The checksum of the PLAINTEXT, taken before anything is stored — so
           // the disposal register can one day say "was THIS the letter?" about a
           // document it destroyed. Same reasoning as the upload path.
           createHash('sha256').update(buf).digest('hex'),
           placed!.storage, placed!.key, placed!.inline, req.user, placed!.sealedKeyId, req.sentOn]);

        // Described as a record at the moment it is stored, on the caller's
        // transaction, with a title the ROW could never compose: a notification
        // letter is found by who it went to, and property.attachment's context
        // query has no idea there is such a person.
        await this.records.capture(council, {
          blobTable: 'property.attachment', blobColumn: 'content', rowId: id,
          /* THE FILE'S REGISTER, NOT THE THING IT WAS FILED AGAINST.
           *
           * Identity for a caller filing against a register ('planning_
           * application'), and the whole point for one filing against a PART: a
           * served notice is attached to `da_breach_notice`, and describing it
           * in a register literally called 'da_breach_notice' would put every
           * council's enforcement paper in a register nobody has ever been
           * offered a mapping for — described, counted, exported and sentenced
           * by nothing. Same walk, same reason, as attachments.service.ts. */
          registerCode: fileRegisterOf(req.entityCode),
          documentType: req.documentType,
          title: `${req.documentType} — ${req.reference} — ${req.recipientName} — ${auDate(req.sentOn)}`,
          documentDate: req.sentOn,
          externalContainer: req.reference,
          registeredBy: req.user,
          metadataSource: 'captured',
          client,
        });
        await client.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (inner) {
        await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        throw inner;
      }
      return { attachmentId: id, failure: null, bytes: buf.length };
    } catch (e: any) {
      const reason = String(e?.message || e).slice(0, MAX_TEMPLATE_MISS);
      this.log.error(
        `The ${req.kind} letter to ${req.recipientName} for ${req.reference} could not be generated or stored: ${reason}. `
        + `The correspondence itself is still recorded on the timeline, with no document linked to it.`);
      // The row never landed, so nothing points at these bytes. On an external
      // store they would otherwise sit in the share for ever as an orphan the
      // consistency check would report and nobody could explain.
      if (placed && placed.key) { try { await this.storage.remove(placed.storage, placed.key); } catch { /* best effort */ } }
      return {
        attachmentId: null, bytes: 0,
        failure: `The letter could not be generated (${reason}). The correspondence is recorded; the document is not on the file.`,
      };
    }
  }

  /** The council's wording for this kind, or nothing. One ACTIVE row per kind is
   *  enforced by the partial unique index in 0228, so LIMIT 1 is a formality
   *  rather than a tie-break nobody can predict. */
  private async template(council: string, kind: CorrespondenceKind, client: { query: PoolClient['query'] } | null) {
    const sql = `SELECT id, name, body FROM property.document_template
                  WHERE correspondence_kind = $1 AND is_active LIMIT 1`;
    const rows = client ? (await client.query(sql, [kind])).rows : await this.tenant.query<any>(council, sql, [kind]);
    return rows[0] ?? null;
  }

  /**
   * The document.
   *
   * Layout is deliberate and in this order:
   *   1. the council's masthead, in the council's own colour;
   *   2. THE EVIDENCE BLOCK — application, recipient, date sent, channel,
   *      subject. Stamped by us, not by the template;
   *   3. the council's letter, merged;
   *   4. a footer saying what this document IS, so somebody holding a printout
   *      in three years knows they are looking at a record of a send rather than
   *      at a draft.
   */
  private async render(council: string, tpl: { body: string }, req: IssueRequest): Promise<string> {
    const T = printTheme(await this.brand.tokens(council));
    const councilRow = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0];
    const councilName = councilRow?.name || 'Council';
    const sent = auDate(req.sentOn);

    const values: Record<string, string> = {
      councilName,
      today: sent,
      recipientName: req.recipientName,
      recipientRole: req.recipientRole || '',
      applicationNumber: req.reference,
      subject: req.subject,
      message: req.body,
      channel: CHANNEL_WORDS[req.channel] || req.channel,
      ...Object.fromEntries(Object.entries(req.merge || {}).map(([k, v]) => [k, String(v ?? '')])),
    };

    /* The council's template may be plain text (as the four shipped ones are) or
     * HTML (a council that has pasted its own letterhead in). The two need
     * opposite escaping and getting it backwards is either a letter full of
     * &amp; or a letter that renders whatever an officer typed:
     *
     *   plain text — merge RAW, then escape the WHOLE thing and print it
     *                pre-wrapped, so line breaks survive;
     *   HTML       — escape each merged VALUE, leave the council's markup alone.
     *
     * Either way the officer's typed message is escaped exactly once. Same
     * treatment as DocumentsService.printHtml, which is where a council's
     * templates are printed today.
     */
    const looksHtml = /<\w+[^>]*>/.test(tpl.body || '');
    const mergedRaw = applyMerge(tpl.body || '', values);
    let bodyHtml = looksHtml
      ? applyMerge(tpl.body || '', Object.fromEntries(Object.entries(values).map(([k, v]) => [k, esc(v)])))
      : `<div style="white-space:pre-wrap">${esc(mergedRaw)}</div>`;

    /* THE MESSAGE MUST BE ON THE DOCUMENT.
     *
     * A council whose template does not carry {{message}} — edited it out,
     * pasted a letterhead over it, wrote a template before this existed — would
     * otherwise get a beautifully branded letter that is not evidence of what
     * was actually said. Rather than refuse to issue it, the message is appended
     * under its own heading. The check is on the merged TEXT, so a message that
     * IS in the letter is not repeated. */
    const said = String(req.body || '').trim();
    if (said && !mergedRaw.includes(said)) {
      bodyHtml += `<h2>Message as sent</h2><div style="white-space:pre-wrap">${esc(said)}</div>`;
    }

    /* THE EVIDENCE BLOCK'S WORDS, AND THE EXTRA FACTS IN IT.
     *
     * Defaults are the correspondence words, so every caller that does not ask
     * for anything gets exactly the document it got before. A row whose value is
     * empty is DROPPED rather than printed blank — see the doc-block on
     * `evidence`: "Served at: —" reads as a fact somebody checked and could not
     * find, and deciding whether a missing fact is acceptable is the caller's
     * job, not this renderer's. */
    const L = {
      recipient: req.labels?.recipient || 'Recipient',
      date: req.labels?.date || 'Date sent',
      channel: req.labels?.channel || 'Sent by',
      verb: req.labels?.verb || 'sent to',
      /** The one-word stamp beside the date in the masthead. "Sent" is wrong on
       *  a notice affixed to a fence, and the masthead is the first thing read. */
      stamp: req.labels?.stamp || 'Sent',
    };
    const extra = (req.evidence || [])
      .filter((e) => String(e?.value ?? '').trim() !== '')
      .map((e) => `<tr><td class="k">${esc(e.label)}</td><td>${esc(e.value)}</td></tr>`)
      .join('\n    ');

    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(req.reference)} — ${esc(req.documentType)} — ${esc(req.recipientName)}</title>
<style>
  body{font-family:"Segoe UI",system-ui,Arial,sans-serif;color:#222;max-width:820px;margin:24px auto;padding:0 24px;line-height:1.55;font-size:14px}
  .head{border-bottom:3px solid ${T.brand};padding-bottom:12px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:flex-end}
  .council{font-size:22px;font-weight:700;color:${T.brand}}
  h1{font-size:17px;margin:6px 0 2px}
  h2{font-size:14px;color:${T.brand};margin:22px 0 6px;border-bottom:1px solid ${T.edge};padding-bottom:4px}
  table.kv{border-collapse:collapse;width:100%;margin:0 0 18px;font-size:13px;background:${T.wash}}
  table.kv td{padding:6px 10px;border-bottom:1px solid ${T.edge};vertical-align:top}
  table.kv td.k{width:190px;color:#555;font-weight:600}
  .foot{margin-top:34px;font-size:12px;color:#777;border-top:1px solid #eee;padding-top:12px}
  @media print{body{margin:0}}
</style></head><body>
  <div class="head">
    <div><div class="council">${esc(councilName)}</div><h1>${esc(req.documentType)}</h1></div>
    <div style="font-size:13px;color:#555;text-align:right">Application <b>${esc(req.reference)}</b><br>${esc(L.stamp)} ${esc(sent)}</div>
  </div>
  <table class="kv">
    <tr><td class="k">Application</td><td>${esc(req.reference)}</td></tr>
    <tr><td class="k">${esc(L.recipient)}</td><td>${esc(req.recipientName)}${req.recipientRole ? ` (${esc(req.recipientRole)})` : ''}</td></tr>
    <tr><td class="k">${esc(L.date)}</td><td>${esc(sent)}</td></tr>
    <tr><td class="k">${esc(L.channel)}</td><td>${esc(CHANNEL_WORDS[req.channel] || req.channel)}</td></tr>
    <tr><td class="k">Subject</td><td>${esc(req.subject)}</td></tr>
    ${extra}
  </table>
  ${bodyHtml}
  <div class="foot">This document is ${esc(councilName)}'s record of the correspondence ${esc(L.verb)} ${esc(req.recipientName)}
  on ${esc(sent)} in relation to application ${esc(req.reference)}, and is held on that application's file.</div>
</body></html>`;
  }

  /** A file name a person can read in a folder listing without opening it: who,
   *  what and when. Everything outside a small safe set becomes a hyphen, so a
   *  recipient called O'Brien & Sons cannot produce a name a share rejects. */
  private fileName(req: IssueRequest): string {
    const slug = (s: string) => String(s || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
    return `${slug(req.reference)}-${slug(req.documentType)}-${slug(req.recipientName)}-${req.sentOn}.html`.slice(0, 200);
  }
}

/* ---------------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------------ */

/** How the letter says it went. A council reading "sms" on a printed record of
 *  correspondence should not have to work out that it means a text message. */
const CHANNEL_WORDS: Record<string, string> = {
  email: 'Email', sms: 'SMS (text message)', letter: 'Letter (post)',
  notice: 'Notice', phone: 'Telephone',
  /* THE METHODS OF SERVICE (0231). These are not delivery preferences — they are
   * what has to be PROVED. Personal service is proved by the person who handed it
   * over; post is proved by the day it was posted; affixing is proved by where it
   * was affixed and usually by a photograph. Spelled out on the document so
   * nobody reading it three years later has to know that 'affixed' meant a notice
   * on a fence rather than an email attachment. */
  personal: 'Personal service', post: 'Post', affixed: 'Affixed to the land',
  agent: 'Service on an agent',
};

function esc(v: any): string {
  return String(v ?? '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[m]);
}

/**
 * {{field}} substitution, with the same rule the documents screen uses: a field
 * nobody supplied is LEFT STANDING rather than blanked. A mis-typed merge field
 * that shows up on a letter gets fixed the first time somebody reads one; one
 * that silently disappears is a sentence missing from every letter for ever.
 */
function applyMerge(body: string, vals: Record<string, string>): string {
  return String(body || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => (vals[k] !== undefined ? vals[k] : `{{${k}}}`));
}

/** dd/mm/yyyy — what a NSW council writes on a letter. */
function auDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
}
