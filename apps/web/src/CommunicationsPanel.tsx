import { useEffect, useRef, useState } from 'react';
import { DIcon } from './DashKit';
import { api, downloadSentAttachment, type CommunicationRow, type SentMessage } from './api';
import { RecordClassificationHeadline } from './RecordSentence';
import { StatusChip, fmtDateTime } from './ui';
import './styles/screens/batch2.css';

/**
 * Communications / notes timeline, shared by the customer and property modules.
 * Records letters, emails, SMS, phone calls, meetings, notices and free-text
 * notes against an entity (customer or property) with direction and timestamp.
 *
 * ========= "WHAT DID YOU SEND ME" IS NOT "WHAT DID THE TEMPLATE SAY" =========
 *
 * Until migration 0276 this panel was the whole of what a council kept about an
 * email it sent: a subject line, and the plain-text alternative part where the
 * sender supplied one — most do not — otherwise the sentence "Email “…” sent to
 * …". So an officer on the telephone read a paraphrase while the resident read
 * the message, and there was no way back to the original: the wording of a notice
 * is editable and so is the letterhead, so re-rendering the template today
 * reproduces what would be sent NOW and not what was sent in March.
 *
 * "Sent copy" opens the message itself. See `SentCopy` below for the security
 * argument about rendering it, which is the part of this file worth reading.
 */
const KINDS = [
  { v: 'note', l: 'Note' }, { v: 'phone', l: 'Phone call' }, { v: 'email', l: 'Email' },
  { v: 'sms', l: 'SMS' }, { v: 'letter', l: 'Letter' }, { v: 'meeting', l: 'Meeting' }, { v: 'notice', l: 'Notice' },
];

/* =============================================================================
 * AN ENTRY THIS READER MAY SEE AND MAY NOT READ.
 *
 * ---- WHAT THE SERVER SENDS -----------------------------------------------
 *
 * Deciding a rates hardship application writes the officer's own reason into the
 * notice the resident receives, and BOTH delivery channels write that sentence
 * onto this timeline: the SMS channel writes the text of the message as the body
 * of a row (that is the whole of the send in this build), and the email channel
 * writes a transcript row whose body is the plain-text part. This timeline opens
 * on `customers.view`, which carries no rates permission of any kind — so the
 * disclosure `rates.hardship_read` governs in the rates module, and that the
 * notice register closed, was open here, on the screen an officer opens most.
 *
 * A row whose wording the API withholds now arrives with `body: null`,
 * `bodyWithheld: true` and `bodyWithheldNote` — a sentence composed in
 * apps/api/src/notifications/message-sensitivity.ts, the one place in the product
 * that wording exists. The sent copy of the same message carries the same two
 * fields, with `html` and `text` null and its attachments marked.
 *
 * NOTHING ELSE ON THE ROW CHANGES, and that is the rule this whole change is
 * held to: the subject (for a notice, its title — "Hardship application not
 * approved" is the FACT of an application and its outcome, the tier
 * rates/hardship-access.ts deliberately keeps on `rates.view`), the kind, the
 * direction, the date, who logged it, the delivery chip, the failure reason, and
 * whether a sent copy exists. An officer looking at a resident's timeline needs
 * to see that the council wrote to them on the 14th, and that is not the same as
 * reading what it said.
 *
 * ---- WHY THE TYPES ARE DECLARED HERE --------------------------------------
 *
 * The fields are on the wire and not yet on `CommunicationRow` / `SentMessage` in
 * api.ts, which is not this file's to edit. They are declared as optional shapes
 * and intersected into this screen's state, so it is type-checked against them
 * rather than reaching through `any`; when api.ts carries them these types are
 * deleted and nothing else moves. Same shape, and for the same reason, as
 * `WithheldBody` in NotificationsWorkspace.tsx.
 *
 * ---- AND NOT COMPUTED HERE ------------------------------------------------
 *
 * `bodyWithheld` is READ, never derived. A second copy of an access rule, one of
 * them in the browser, is how a screen ends up describing a rule the server does
 * not apply — and this one would be the browser deciding it may show something
 * the server has already refused to send. The rates hardship register asks its
 * rows for `circumstancesRedacted` and the notifications drawer asks for
 * `bodyWithheld` for exactly this reason.
 * ========================================================================== */
type WithheldBody = {
  /** The server withheld this row's wording from this reader. */
  bodyWithheld?: boolean;
  /** What to say in place of it. Composed by the API, printed verbatim. */
  bodyWithheldNote?: string | null;
};
/** The same, for one attachment of a withheld message: listed, and not openable. */
type WithheldAttachment = { withheldReason?: string | null };

/**
 * WHAT STANDS WHERE THE WORDING WOULD HAVE BEEN.
 *
 * ---- IT IS NOT AN ERROR --------------------------------------------------
 *
 * Nothing has gone wrong. The message was composed, it was sent, the resident
 * received it, and this officer may not read its words. So this is the brand wash
 * and `role="status"`, never the error styling — the reasoning written at length
 * above CappedRegisterNotice.tsx applies unchanged: dressing a decision as a
 * failure trains officers to ignore the red boxes that do matter, and this panel
 * already has a red box, for a read that genuinely failed.
 *
 * It follows `WithheldLine` in the resident app (apps/mobile/src/components/
 * governance.tsx) rather than `WithheldNotice`, and the difference is the one
 * that matters here: `WithheldLine` is the per-record form, for one row inside a
 * list, which is exactly this. The staff notifications drawer
 * (WithheldBodyNotice in NotificationsWorkspace.tsx) is the per-screen form of
 * the same thing, and this matches its tint, its shape and its rule about the
 * sentence rather than being a second one.
 *
 * ---- THE SENTENCE IS THE SERVER'S, WHOLE ---------------------------------
 *
 * `note` is rendered exactly as it arrives, with nothing written around it. The
 * API composes it beside the table that decides which notices are marked,
 * precisely so there is ONE wording; a lead-in written here as well would be a
 * second decision about what an officer is told, taken in the place least likely
 * to be revisited. It needs no label of ours either, because the server's own
 * first clause is one: it opens "The wording of this entry is withheld", which is
 * the thing a tint and a box cannot say on their own (WCAG 1.4.1).
 *
 * ---- WHY THE CONTAINER IS ALWAYS RENDERED --------------------------------
 *
 * `role="status"` is a live region, and a live region only announces a CHANGE to
 * something already in the accessibility tree. A region inserted together with
 * its own text announces nothing, so the MESSAGE is what is conditional here and
 * never the region — and this sentence arrives when a fetch resolves, which is
 * the case that shape exists for. Mounted empty it draws nothing and takes no
 * height. Same rule as CappedRegisterNotice.tsx, WithheldBodyNotice and the
 * notices in the resident app; there is a gate assertion on it.
 *
 * ---- WHAT IT MUST NEVER BE GIVEN -----------------------------------------
 *
 * Only the sentence. Not a length, not a first line, not a character count, not a
 * greyed-out box the shape of the missing text: the wording is not in the
 * response at all and nothing here may reconstruct a trace of it.
 */
function WithheldBodyLine({ note }: { note?: string | null }) {
  return (
    <div role="status" aria-live="polite">
      {note ? (
        <div className="lg-fs-sm lg-communications-panel__withheld-body-line-card">
          {note}
        </div>
      ) : null}
    </div>
  );
}
const ICON: Record<string, string> = { note: 'edit', phone: 'phone', email: 'envelope', sms: 'chat', letter: 'letter', meeting: 'users', notice: 'megaphone' };
const DIRS = [{ v: 'internal', l: 'Internal' }, { v: 'outbound', l: 'Sent' }, { v: 'inbound', l: 'Received' }];

export function CommunicationsPanel({ entity, recordId }: { entity: 'customer' | 'property'; recordId: string }) {
  const [rows, setRows] = useState<(CommunicationRow & WithheldBody)[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState('note');
  const [direction, setDirection] = useState('internal');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  /** Which row's sent copy is open. One at a time: a timeline with six messages
   *  expanded is not a timeline. */
  const [openCopy, setOpenCopy] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  async function load() { try { setRows(await api.communications(entity, recordId)); } catch (e: any) { setError(e.message || String(e)); } }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [entity, recordId]);

  // Notes are internal by default; a letter/email/SMS defaults to "sent".
  function pickKind(k: string) { setKind(k); if (['email', 'sms', 'letter', 'notice'].includes(k) && direction === 'internal') setDirection('outbound'); }

  async function add() {
    if (!subject.trim() && !body.trim()) { setError('Add a subject or a note.'); return; }
    setBusy(true); setError(null);
    try {
      await api.addCommunication({ entityCode: entity, recordId, kind, direction, subject: subject.trim() || undefined, body: body.trim() || undefined });
      setSubject(''); setBody(''); setKind('note'); setDirection('internal'); setAdding(false);
      await load();
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  async function remove(id: string) {
    setError(null);
    try { await api.deleteCommunication(id); setConfirmId(null); await load(); } catch (e: any) { setError(e.message || String(e)); }
  }

  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {!adding && <button className="lg-btn" onClick={() => { setAdding(true); setTimeout(() => bodyRef.current?.focus(), 50); }}>＋ Log a communication</button>}

      {adding && (
        <div className="lg-p-4 lg-communications-panel__card">
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1">
              <label className="lg-label">Type</label>
              <select className="lg-input" value={kind} onChange={(e) => pickKind(e.target.value)}>{KINDS.map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}</select>
            </div>
            <div className="lg-flex-1">
              <label className="lg-label">Direction</label>
              <select className="lg-input" value={direction} onChange={(e) => setDirection(e.target.value)}>{DIRS.map((d) => <option key={d.v} value={d.v}>{d.l}</option>)}</select>
            </div>
          </div>
          <div className="lg-mb-3">
            <label className="lg-label">Subject</label>
            <input className="lg-input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Rates reminder sent" />
          </div>
          <div className="lg-mb-3">
            <label className="lg-label">Note / details</label>
            <textarea ref={bodyRef} className="lg-input lg-communications-panel__min-height-80px" value={body} onChange={(e) => setBody(e.target.value)} placeholder="What was said or sent…" />
          </div>
          <div className="lg-flex lg-justify-end lg-gap-2">
            <button className="lg-btn--ghost" onClick={() => { setAdding(false); setSubject(''); setBody(''); }}>Cancel</button>
            <button className="lg-btn" disabled={busy} onClick={add}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      )}

      <div className="lg-mt-4">
        {rows.length === 0 && <div className="lg-text-muted lg-fs-md lg-communications-panel__padding-sp-2-sp-1">No communications logged yet.</div>}
        {rows.map((r) => (
          <div key={r.id} className="lg-flex lg-gap-3 lg-communications-panel__box">
            <div className="lg-text-muted lg-inline-flex"><DIcon k={ICON[r.kind] || 'edit'} size={18} /></div>
            <div className="lg-flex-1 lg-communications-panel__div-i1">
              <div className="lg-flex lg-justify-between lg-gap-2 lg-items-baseline">
                <div className="lg-fw-600 lg-fs-base">
                  {r.subject || KINDS.find((k) => k.v === r.kind)?.l || r.kind}
                  <span className="lg-fw-400 lg-text-muted lg-ml-2 lg-fs-sm">
                    {KINDS.find((k) => k.v === r.kind)?.l}{r.direction !== 'internal' ? ` · ${r.direction === 'outbound' ? 'Sent' : 'Received'}` : ''}
                  </span>
                </div>
                <div className="lg-fs-sm lg-text-muted lg-nowrap">{(r.occurredAt || '').replace('T', ' ').slice(0, 16)}</div>
              </div>
              {/* THE ONLY PLACE A BODY REACHES THIS PAGE, and it is `null` for a
                  reader the API withholds it from. There is no snippet, no
                  `title=` tooltip, no column and no export on this timeline —
                  a preview of two lines is the same disclosure as the whole of
                  it, and a hardship decision reason fits inside two lines. The
                  one other screen that reads this endpoint (CustomerMerge) lists
                  `subject || kind` and never the body. If a snippet, a tooltip or
                  an export is ever added here it must ask the row for
                  `bodyWithheld` first, exactly as this does.
                  The timeline carries NO SEARCH, which is the other half of the
                  same decision: the notices register had to leave a marked body
                  out of its `q` predicate because the count beside it was
                  otherwise an oracle — type a guess, read the number. This
                  endpoint takes an entity and a record id and nothing else, and a
                  filter added to it would have to make the same arrangement. */}
              {r.body && <div className="lg-fs-md lg-mt-1 lg-pre-wrap lg-communications-panel__color-blue-750">{r.body}</div>}
              <WithheldBodyLine note={r.bodyWithheldNote} />
              {/* WHAT HAPPENED TO IT, beside the entry rather than on another
                  screen. "Queued", "failed", "withheld" and "delivered" are four
                  different answers a resident asks for, and read from two places
                  they can disagree. `deliveryStatus` is the fan-out's own word for
                  it; `sendOutcome` is what the mail server said when it was handed
                  the message, and it is the one that exists even for the emails
                  that never went near a notification. */}
              {(r.deliveryStatus || r.sendOutcome === 'failed') && (
                <div className="lg-mt-1 lg-flex lg-gap-2 lg-items-center lg-wrap">
                  {r.deliveryStatus && <StatusChip status={r.deliveryStatus} />}
                  {!r.deliveryStatus && r.sendOutcome === 'failed' && <StatusChip status="failed" label="Not sent" tone="bad" />}
                  {(r.deliveryError || (r.sendOutcome === 'failed' && !r.deliveryError)) && (
                    <span className="lg-fs-sm lg-text-muted">{r.deliveryError || 'The mail server refused it. Open the sent copy for the reason.'}</span>
                  )}
                </div>
              )}
              <div className="lg-flex lg-justify-between lg-mt-1 lg-gap-2">
                <div className="lg-fs-sm lg-text-muted">{r.createdBy ? `by ${r.createdBy}` : ''}</div>
                <div className="lg-flex lg-gap-2 lg-items-center">
                  {r.hasSentCopy && (
                    <button className="lg-btn--sm lg-fs-sm lg-text-brand lg-fw-600 lg-communications-panel__padding-sp-1-sp-2"
                            onClick={() => setOpenCopy(openCopy === r.id ? null : r.id)}
                            aria-expanded={openCopy === r.id}>
                      {openCopy === r.id ? 'Hide sent copy' : 'Sent copy'}
                    </button>
                  )}
                  {confirmId === r.id
                    ? <span className="lg-fs-sm"><span className="lg-text-danger lg-mr-2">Delete?</span><button className="lg-btn--sm lg-mr-2" onClick={() => setConfirmId(null)}>No</button><button className="lg-btn--sm lg-text-white lg-communications-panel__btn" onClick={() => remove(r.id)}>Yes</button></span>
                    : <button className="lg-btn--sm lg-fs-sm lg-text-muted lg-communications-panel__padding-sp-1-sp-2" onClick={() => setConfirmId(r.id)}>Delete</button>}
                </div>
              </div>
              {openCopy === r.id && <SentCopy communicationId={r.id} />}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* =============================================================================
 * THE MESSAGE AS THE RESIDENT RECEIVED IT.
 *
 * ================== RENDERING SOMEBODY ELSE'S HTML, SAFELY ===================
 *
 * THE THREAT. This body is HTML the council generated, which is a great deal
 * safer than an uploaded file — but it is not clean by construction. Merge fields
 * carry text a RESIDENT typed: the description of the pothole they reported, the
 * note on a property claim, their own name as they entered it. `brandedEmail`
 * escapes every merge value and the one unescaped path (a knowledge-base article)
 * is sanitised to an allow-list before it gets there, so an injected `<script>`
 * should never reach the stored bytes. "Should never" is the operative phrase: the
 * bytes are read back out of a database column, and a column is not a promise.
 *
 * WHAT WOULD HAPPEN IF IT WERE WRONG, because that is what decides how carefully
 * to defend it. The staff bearer token lives in `localStorage`. A script running
 * at THIS app's origin can read it and is therefore session theft, not a defaced
 * panel — and this product has already had that exact incident: a knowledge-base
 * article body reached `dangerouslySetInnerHTML` and an `<iframe srcDoc>` preview,
 * and the staff app opened attachment bytes with `URL.createObjectURL`, which
 * runs the document at the app's own origin where the application's own
 * Content-Security-Policy does not reach and the session token does. See
 * `inertFileHeaders` in apps/api/src/common/upload-types.ts for the response-side
 * half of that lesson.
 *
 * SO: `<iframe sandbox="" srcDoc={html}>`, and nothing else.
 *
 *   • `sandbox=""` — the empty attribute, every restriction on. No script of any
 *     kind runs, no form submits, no plugin loads, no top-level navigation
 *     happens, and the document gets an OPAQUE ORIGIN, so even if a script did
 *     run it could not read this app's `localStorage`, its cookies or its DOM.
 *   • `srcDoc`, not a `blob:` URL and not `URL.createObjectURL`. A blob URL
 *     inherits this origin; srcdoc inside a sandboxed frame does not.
 *   • Nothing is weakened to make it work. The API's CSP already carries
 *     `frame-src 'self'` precisely so a sandboxed srcdoc preview renders (see
 *     main.ts), `script-src 'self'` is untouched, and the two existing previews
 *     in this app — the letterhead and the message template — are the same three
 *     characters of attribute. This one is the third, not a new pattern.
 *   • A `cid:` image in the body resolves to nothing here, and that is correct
 *     rather than broken: the council's crest travelled INSIDE the message as an
 *     attachment, so a browser outside a mail client has nothing to resolve it
 *     against. It is listed below with the other attachments and the screen says
 *     so, which is more honest than substituting a copy of the current logo and
 *     letting an officer believe it is the one that was sent.
 *
 * ========================= AND IT SAYS WHAT IT IS ============================
 *
 * `fidelityNote` comes from the server, beside the column it describes, and is
 * printed rather than paraphrased. The archive holds the parts the mail server was
 * handed — subject, sender, recipients, body — and not the raw file the mail
 * server assembled from them. A council answering a complaint has to know whether
 * it is looking at the message or at a reconstruction, and it is not this screen's
 * place to decide that quietly.
 * ===========================================================================*/
function SentCopy({ communicationId }: { communicationId: string }) {
  const [msg, setMsg] = useState<(SentMessage & WithheldBody) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'html' | 'text'>('html');

  useEffect(() => {
    let live = true;
    api.sentMessage(communicationId)
      .then((m) => { if (live) { setMsg(m); setTab(m.html ? 'html' : 'text'); } })
      .catch((e: any) => { if (live) setError(e.message || String(e)); });
    return () => { live = false; };
  }, [communicationId]);


  /* ---- WHY THIS IS ONE RETURN AND NOT THREE --------------------------------
   *
   * This used to `return` early for the failure and for the wait, and the
   * withheld notice cannot live in a component shaped that way. `role="status"`
   * announces a CHANGE to something already in the accessibility tree, so a
   * region that is unmounted while the fetch is in flight and mounted again,
   * somewhere else, carrying its own sentence, announces nothing at all. The
   * region has to exist BEFORE it has anything to say — so the box is always the
   * box, the failure and the wait are two things drawn inside it, and the notice
   * is mounted from the first frame and empty until the fetch resolves.
   * Same rule, and the same fix, as the drawer in NotificationsWorkspace.tsx. */
  const inline = (msg?.attachments || []).filter((a) => a.cid);
  const files = (msg?.attachments || []).filter((a) => !a.cid) as Array<SentMessage['attachments'][number] & WithheldAttachment>;
  const withheld = !!msg?.bodyWithheld;
  const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
    <div className="lg-flex lg-gap-2 lg-fs-md lg-mb-1">
      <div className="lg-text-muted lg-communications-panel__div-i2">{k}</div><div className="lg-flex-1 lg-communications-panel__word-break-break-word lg-communications-panel__div-i1">{v}</div>
    </div>
  );

  return (
    <div className="lg-communications-panel__box-2">
      {error && <div className="lg-text-danger lg-fs-md lg-communications-panel__sent-copy-band" role="alert">{error}</div>}
      {!msg && !error && <div className="lg-text-muted lg-fs-md">Opening the sent copy…</div>}
      {/* MOUNTED FROM THE FIRST FRAME, DRAWING NOTHING UNTIL THERE IS SOMETHING
          TO SAY, and placed where the message itself is about to be rather than
          at the top of the panel: an explanation for something missing belongs
          where the missing thing was. */}
      <WithheldBodyLine note={msg?.bodyWithheldNote} />
      {msg && <>
      <Row k="From" v={msg.fromName ? `${msg.fromName} <${msg.fromEmail || ''}>` : (msg.fromEmail || '—')} />
      <Row k="To" v={msg.toAddress || '—'} />
      <Row k="Subject" v={msg.subject || '—'} />
      <Row k="Sent" v={msg.sentAt ? fmtDateTime(msg.sentAt) : `Not sent — attempted ${fmtDateTime(msg.attemptedAt)}`} />
      {msg.templateName && (
        <Row k="Wording" v={<>{msg.templateName}{msg.templateUpdatedAt ? <span className="lg-text-muted"> (as edited {fmtDateTime(msg.templateUpdatedAt)})</span> : null}</>} />
      )}
      {msg.messageId && <Row k="Message ID" v={<code className="lg-fs-sm">{msg.messageId}</code>} />}

      {/* A FAILED SEND IS NOT AN EMPTY PANEL. The council still has to be able to
          show what it tried to send and what the mail server said back. */}
      {msg.outcome === 'failed' && (
        <div className="lg-err lg-mt-2 lg-mb-2" role="alert">
          This message was not sent. The mail server said: {msg.error || 'no reason was recorded.'}
        </div>
      )}
      {msg.disposedAt && (
        <div className="lg-hint lg-mt-2 lg-fs-sm" >
          The stored copy of this message was disposed of on {fmtDateTime(msg.disposedAt)} under the
          archive retention. What it said is no longer held; the entry above is the record that it was sent.
        </div>
      )}

      {/* AND NOT DRAWN AT ALL WHEN THE WORDING IS NOT THIS READER'S, rather than
          drawn empty. `html` and `text` are both null on a withheld message, so
          neither tab is offered and neither view has anything to render — but the
          line below them says "This message had no body", which is a fact about
          the software and reads as one: the officer's next move is to conclude the
          council sent an empty email, and after that to send it again. The
          sentence above stands in its place instead. Same decision as the Message
          field on the notifications drawer. */}
      {!msg.disposedAt && !withheld && (
        <>
          {/* A part that is not there is NOT OFFERED, rather than offered and
              greyed out. A dead button tells an officer nothing about why. */}
          <div className="lg-flex lg-gap-2 lg-communications-panel__margin-sp-3-0-sp-2">
            {msg.html && (
              <button className={`lg-btn--sm lg-fs-sm lg-communications-panel__button-i3 ${((tab === 'html')) ? 'lg-communications-panel__button-i3--v1a' : ''}`}
                      onClick={() => setTab('html')}>The message</button>
            )}
            {msg.text && (
              <button className={`lg-btn--sm lg-fs-sm lg-communications-panel__button-i3 ${((tab === 'text')) ? 'lg-communications-panel__button-i4--v1a' : ''}`}
                      onClick={() => setTab('text')}>Plain text version</button>
            )}
          </div>
          {tab === 'html' && msg.html && (
            /* sandbox="" — see the note above this component. Every restriction on,
               opaque origin, no script, and srcDoc rather than a blob: URL that
               would inherit this app's origin. */
            <iframe title="The message as it was sent" sandbox="" srcDoc={msg.html}
                    className="lg-w-full lg-communications-panel__sent-copy-card" />
          )}
          {tab === 'text' && (
            <pre className="lg-m-0 lg-p-3 lg-fs-md lg-pre-wrap lg-communications-panel__sent-copy-card-2">{msg.text || ''}</pre>
          )}
          {!msg.html && !msg.text && <div className="lg-text-muted lg-fs-md">This message had no body.</div>}
        </>
      )}

      {files.length > 0 && (
        <div className="lg-mt-3">
          <div className="lg-group-head lg-communications-panel__margin-0-0-sp-1">Attached</div>
          {/* THE MANIFEST STANDS AND THE BYTES DO NOT. A file that travelled with
              a marked notice is the same disclosure as the notice in a different
              container — a generated statement of account rather than a sentence
              — so it is named, sized and checksummed here and is not openable.
              `withheldReason` is READ off the row like every other flag on this
              screen, and the server refuses the download route on the same
              marking regardless: a button this screen does not draw is not a
              permission check. It is a separate field from `omittedReason`
              because "we are not showing you this" and "this is no longer held"
              are different answers, and a screen that ran them together would
              tell an officer the council had lost a file it still has. */}
          {files.map((a) => (
            <div key={a.id} className="lg-fs-md lg-mb-1">
              {a.held && !a.withheldReason
                ? <button className="lg-btn--sm lg-fs-sm lg-text-brand lg-communications-panel__padding-sp-1-sp-2"
                          onClick={() => downloadSentAttachment(communicationId, a.id, a.filename || 'attachment').catch((e: any) => setError(e.message || String(e)))}>
                    {a.filename || 'attachment'}
                  </button>
                : <span>{a.filename || 'attachment'}</span>}
              <span className="lg-text-muted lg-ml-2">
                {a.contentType || 'unknown type'} · {a.byteLength.toLocaleString('en-AU')} bytes
              </span>
              {(a.omittedReason || a.withheldReason)
                && <div className="lg-hint lg-fs-sm" >{a.omittedReason || a.withheldReason}</div>}
            </div>
          ))}
        </div>
      )}

      {inline.length > 0 && (
        <div className="lg-hint lg-mt-2 lg-fs-sm" >
          {inline.length === 1 ? 'One image travelled' : `${inline.length} images travelled`} inside this
          message ({inline.map((a) => a.filename || a.cid).join(', ')}). Images sent that way only display in
          a mail program, so the space above them is blank here rather than wrong.
        </div>
      )}

      {msg.fidelityNote && <div className="lg-hint lg-mt-2 lg-fs-sm" >{msg.fidelityNote}</div>}

      <ArchiveRetention sentMessageId={msg.id} />
      </>}
    </div>
  );
}

/* =============================================================================
 * HOW LONG THE COUNCIL KEEPS WHAT IT SENT, BESIDE WHAT IT SENT.
 *
 * The sent-message archive is a records register of its own —
 * `outgoing_correspondence`, the NSW authorities' own noun for this material —
 * and it has been sentenced, counted and exported since migration 0276. What it
 * did not have was anywhere a person would look. The one screen that opens an
 * archived message is this one, and it said nothing at all about retention, so
 * an officer asked "how long do we keep that?" had to leave the resident's
 * timeline for the records mapping screen in Administration, which is a screen
 * about the register rather than about this message.
 *
 * ---- WHY THE HEADLINE AND NOT THE WHOLE FILE VIEW -------------------------
 *
 * `RecordSentencePanel` would draw a documents table under this, and the
 * documents of a sent message ARE its attachments, which are already listed
 * above with their sizes and a way to open each one. A second list of the same
 * files, in which none of them is openable — the bytes are served through the
 * timeline entry and not through the register, so the file view's links are all
 * absent here — is a strictly worse screen. That argument is written out in
 * db/recordfiletest.js, which names this register as deliberately excluded from
 * the generic file view and names this line as the thing worth adding instead.
 * So it is the record-level headline alone: what the message is classified as,
 * the disposal class behind it, and when it falls due.
 *
 * ---- A REFUSAL HERE IS ORDINARY, AND DRAWS NOTHING ------------------------
 *
 * The endpoint opens on `disposal.view`, which most officers who read a
 * resident's timeline do not hold, and there is no communications permission for
 * it to name (the timeline is polymorphic and every request against it is gated
 * by the module of the record it concerns). A 403 is therefore the common case
 * and not a fault: it draws nothing, exactly as RecordSentencePanel does with
 * the same read, because rendering an error where a permission boundary is turns
 * a boundary into something that looks broken. A council that has not mapped
 * this register yet has no `mapping` and the headline draws nothing either.
 * ========================================================================== */
function ArchiveRetention({ sentMessageId }: { sentMessageId: string }) {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    let live = true;
    setD(null);
    api.recordSentence('outgoing_correspondence', sentMessageId)
      .then((r) => { if (live) setD(r); })
      /* Swallowed on purpose. See the note above: not holding `disposal.view` is
         the ordinary case, and the retention is an extra answer on this panel
         rather than anything the message itself depends on. */
      .catch(() => { if (live) setD(null); });
    return () => { live = false; };
  }, [sentMessageId]);
  if (!d?.mapping) return null;
  return (
    <div className="lg-mt-3">
      <RecordClassificationHeadline mapping={d.mapping} outcome={d.outcome} route={d.route} recordType={d.recordType} />
    </div>
  );
}
