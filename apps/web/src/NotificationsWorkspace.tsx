import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Lead } from './ScreenTabs';
import {
  notifications,
  type NotificationCategory, type NotificationMessage, type NotificationMessageDetail,
  type NotificationRecipient, type NotificationAudience, type NotificationChannel,
  type NotificationDeliveryStatus, type NotificationRecipientTally,
} from './api';
import { MUT, PURPLE, BRAND_EDGE, fmtDate, fmtDateTime, useFlash, StatusChip, type StatusTone, TONE_HEX, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { Drawer } from './Drawer';
import { RowCog } from './RowCog';
import { CappedRegisterNotice, countUnavailable, countRead, countFailed, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { RequiredMark, useDialogForm } from './Dialog';
import './styles/screens/batch5.css';

/* Notifications — what the council tells residents, and the catalogue of
 * switches residents consent through.
 *
 * The screen is built around the one fact that makes this module different from
 * every other list-and-drawer in the app: THERE IS NO UN-SEND. A notice reaching
 * 1,240 phones cannot be recalled, corrected in place, or quietly deleted, so
 * two things are non-negotiable here — staff see the size of the audience before
 * they commit, and the commit is a separate, deliberate act.
 */

export const NOTIFICATION_TABS: Array<{ key: string; label: string }> = [
  { key: 'messages', label: 'Notifications' },
  { key: 'catalogue', label: 'Categories & Topics' },
  { key: 'subscribers', label: 'Subscribers' },
];

// Counts are the whole point of several of these screens, and "1240" reads as a
// different number from "1,240" at a glance — which is exactly the glance that
// decides whether an audience looks right before Send is pressed.
const num = (v: any) => Number(v || 0).toLocaleString('en-AU');
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/* The three words are statusTone's: draft is neutral, sent is progress, and
 * cancelled is the muted token it was already drawn in. Only the LABELS survive,
 * because "Sent" reads better than "sent" and that is all this map ever added.
 *
 * (What was here before: each word's own colour, drawn as `background: c + '22',
 * color: c` — the same colour at 13% behind itself at full strength, a pair
 * whose readability nothing checked. `chipColors`, which the shared chip runs
 * every colour through, is where that was fixed.) */
const STATUS_LABEL: Record<string, string> = { draft: 'Draft', sent: 'Sent', cancelled: 'Cancelled' };
function StatusPill({ status }: { status: string }) {
  return <StatusChip status={status} label={STATUS_LABEL[status] || status} />;
}

// The tone a category carries into the resident app's message cards. Kept as a
// small fixed list rather than a colour picker: the app renders these four, and
// offering a free colour would let staff choose one the app cannot draw.
const TONES: Array<[string, string]> = [['teal', 'var(--lg-teal-800)'], ['green', 'var(--lg-success)'], ['orange', 'var(--lg-orange-700-4)'], ['blue', 'var(--lg-info)']];
const toneColor = (t?: string | null) => TONES.find(([k]) => k === t)?.[1] || PURPLE;

/* ---------------------------------------------------------------------------
 *  Channels — the ways one notice travels.
 *
 * In-app is in every set and is never a checkbox anyone can clear. The copy in
 * the resident's inbox is the RECORD: it is where a resident answers "what was I
 * told?" and where the council answers "what did we send?". Email and a text
 * message are additional ways of saying the same thing, which is why they are
 * the only two an administrator or a sender actually decides. A resident who
 * does not want to hear about something switches the whole CATEGORY off, and
 * that stops every channel at once — so nothing is lost by making in-app fixed.
 */
const ALWAYS_ON: NotificationChannel = 'inapp';
// Every optional channel must be listed here. `withInApp` filters a saved list
// against it, so a channel that is missing is silently STRIPPED the next time an
// administrator opens a category and presses Save — the setting disappears with
// no error and no clue, which is exactly how `push` would have been lost.
const OPTIONAL_CHANNELS: NotificationChannel[] = ['email', 'sms', 'push'];
const CHANNEL_LABEL: Record<NotificationChannel, string> = {
  inapp: 'In the app',
  email: 'Email',
  sms: 'Text message',
  push: 'Alert on their device',
};
// The same four, phrased to sit inside a sentence about one resident.
const CHANNEL_PHRASE: Record<NotificationChannel, string> = {
  inapp: 'in the app',
  email: 'by email',
  sms: 'by text message',
  push: 'as an alert on their device',
};

/** In-app first, then whatever else was asked for, with nothing repeated. */
function withInApp(list?: NotificationChannel[] | null): NotificationChannel[] {
  const set = new Set<NotificationChannel>(list || []);
  set.add(ALWAYS_ON);
  return ([ALWAYS_ON, ...OPTIONAL_CHANNELS] as NotificationChannel[]).filter((c) => set.has(c));
}

/**
 * A channel set as a sentence rather than a row of codes.
 *
 * Staff are deciding what happens to a person, and "inapp, email" does not read
 * as anything that happens to a person. "in the app, and by email" does.
 */
function channelSentence(list?: NotificationChannel[] | null): string {
  const extras = withInApp(list).filter((c) => c !== ALWAYS_ON).map((c) => CHANNEL_PHRASE[c]);
  if (!extras.length) return 'in the app only';
  return `in the app, and ${extras.join(' and ')}`;
}

const AUDIENCE_LABEL: Record<NotificationAudience, string> = {
  subscribers: 'Subscribers',
  all: 'All residents',
  customer: 'One resident',
};

/**
 * `default_enabled` is the single most misread field in this module. On the
 * database it is a boolean; to a council officer it answers the question "if
 * someone installs the app tomorrow, do they get these?" — so it is never shown
 * as a bare checkbox labelled "Default enabled", which reads as "is this switch
 * on" and gets set the wrong way round.
 */
const defaultEnabledLabel = (on: boolean) => (on ? 'New residents: subscribed' : 'New residents: not subscribed');

// Labels are ReactNode rather than string so a mandatory field can carry the
// same red asterisk the rest of the app uses.
/* `htmlFor` points the label at the id require() minted, so a refused press
   lands on the right control. See the required-field rule in Dialog.tsx. */
function Field({ label, children, w, hint, htmlFor }: { label: ReactNode; children: any; w?: number; hint?: string; htmlFor?: string }) {
  return (
    <div className={`lg-field lg-notifications-workspace__div-i1 ${(w) ? '' : 'lg-notifications-workspace__div-i1--v1b'}`} style={cssVars({ '--lg-notifications-workspace-i1-width': cssPx(w) })}>
      <label className="lg-label" htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <div className="lg-hint">{hint}</div>}
    </div>
  );
}

export function NotificationsWorkspace({ tab = 'messages', canEdit = true, canSend = false, canAdmin = false }:
  { tab?: string; canEdit?: boolean; canSend?: boolean; canAdmin?: boolean }) {
  const [t, setT] = useState(tab);
  useEffect(() => { setT(tab); }, [tab]);
  const label = NOTIFICATION_TABS.find((x) => x.key === t)?.label || 'Notifications';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Notifications', label)} />
      <div className="lg-p-5">
        {t === 'messages' && <Messages canEdit={canEdit} canSend={canSend} />}
        {t === 'catalogue' && <Catalogue canAdmin={canAdmin} />}
        {t === 'subscribers' && <Subscribers />}
      </div>
    </div>
  );
}

// =============================================================================
//  Notifications — the list of messages
// =============================================================================
const FILTERS: Array<[string, string]> = [['', 'All'], ['draft', 'Draft'], ['sent', 'Sent']];

function Messages({ canEdit, canSend }: { canEdit: boolean; canSend: boolean }) {
  const [rows, setRows] = useState<NotificationMessage[]>([]);
  const [cats, setCats] = useState<NotificationCategory[]>([]);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     The two panels on this screen timed the same kind of sentence differently,
     7 seconds in one and 6 in the other, which were two of the nine different
     lengths of time the product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash();
  const [error, setError] = useState<string | null>(null);
  // Compose is one drawer for three jobs: a new draft, an existing draft, and a
  // read-only look at something already sent. `armSend` opens it with the send
  // confirmation already showing, which is what the row's "Send" action does.
  const [compose, setCompose] = useState<{ id?: string; armSend?: boolean } | null>(null);
  const [recipientsOf, setRecipientsOf] = useState<NotificationMessage | null>(null);
  // Deleting a draft is confirmed inline, in the page, rather than through a
  // browser dialog — the rest of the app never hands a decision to the browser
  // chrome, and a native dialog cannot show which notification is being deleted
  // in the council's own words.
  const [deleting, setDeleting] = useState<NotificationMessage | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { notifications.categories().then(setCats).catch(() => setCats([])); }, []);
  // `q` is a SERVER search — it matches the WORDING of a notification, which is
  // not a column in this list — and it applies as you type, which is what every
  // search field in the product now does. It was firing one query per letter
  // though, so it is debounced by the same 300ms the other server-searching
  // screens use. `loading` is set before the wait, not after it, so the list says
  // it is working rather than showing the previous answer as if it were the new
  // one.
  useEffect(() => {
    let live = true;
    setLoading(true);
    const h = setTimeout(() => {
      notifications.messages({ status: status || undefined, q: q.trim() || undefined })
        /* The error is cleared on a good answer as well as raised on a bad one.
           This list reloads on every filter press and every keystroke in the
           search box, so one refused search used to leave its red banner above
           a list that had since loaded perfectly well, for the rest of the
           session. */
        .then((r) => { if (live) { setRows(r); setError(null); } })
        .catch((e: any) => { if (live) { setRows([]); setError(e.message || String(e)); } })
        .finally(() => { if (live) setLoading(false); });
    }, 300);
    return () => { live = false; clearTimeout(h); };
  }, [status, q, reload]);
  /* THE REGISTER SAYS WHEN IT IS NOT SHOWING EVERYTHING.
     Most of what is in this table is not something anybody composed. Every
     module raises notifications: a request changing status, a bin day moved by a
     public holiday, a permit approaching expiry. A council pushing a few dozen a
     day fills the 300-row cap inside a fortnight, and the message an officer came
     here to find is then buried under machine traffic they cannot page past.
     The search above already runs on the SERVER, which is the one thing that
     makes this fixable rather than only sayable, so the notice points at it.
     Counted in step with the same status and search, on its own endpoint. A
     failed count is still not raised as a second error: the list itself loaded.
     But it used to be DROPPED into `null`, and "the screen falls back to saying
     nothing about completeness" is exactly the defect this notice exists to fix,
     restored whenever the count request is the one that fails.
     `countUnavailable()` keeps the notice and leaves out only the total. See
     CappedRegisterNotice.tsx. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => {
    let live = true;
    setCount(null);
    const h = setTimeout(() => {
      notifications.messagesCount({ status: status || undefined, q: q.trim() || undefined })
        .then((c) => { if (live) setCount(c); })
        .catch(() => { if (live) setCount(countUnavailable()); });
    }, 300);
    return () => { live = false; clearTimeout(h); };
  }, [status, q, reload]);

  const flash = (m: string) => { setFlash(m); };
  const refresh = () => setReload((k) => k + 1);

  async function doDelete(m: NotificationMessage) {
    setBusy(true); setError(null);
    try { await notifications.deleteMessage(m.id); setDeleting(null); flash(`Draft ${m.reference} deleted.`); refresh(); }
    catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  }

  const actionsFor = (m: NotificationMessage) => {
    const isDraft = m.status === 'draft';
    return [
      // A sent notification opens read-only. It is the record of what residents
      // were told; the drawer says so rather than silently disabling the fields.
      { label: isDraft ? 'Edit' : 'View', onClick: () => setCompose({ id: m.id }), hide: isDraft && !canEdit },
      { label: 'Send…', onClick: () => setCompose({ id: m.id, armSend: true }), hide: !isDraft || !canSend },
      { label: 'View recipients', onClick: () => setRecipientsOf(m), hide: m.status !== 'sent' },
      { label: 'Delete', onClick: () => setDeleting(m), danger: true, hide: !isDraft || !canEdit },
    ].filter((a) => !a.hide).map(({ label, onClick, danger }) => ({ label, onClick, danger }));
  };

  return (
    <Panel title="Notifications" blurb="Everything the council has told residents through the app — sent notices and drafts still being written. A notification goes to the residents who subscribe to its category and topic; “All residents” still excludes anyone who has switched that category off.">
      {flashRegion}
      {error && <div className="lg-err" role="alert">{error}</div>}

      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-3 lg-wrap">
        {FILTERS.map(([k, l]) => (
          <button key={k || 'all'} className={`${status === k ? 'lg-btn' : 'lg-btn--ghost'} lg-notifications-workspace__status-btn`} onClick={() => setStatus(k)}>{l}</button>
        ))}
        <input className="lg-input lg-mb-0 lg-notifications-workspace__messages-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title or wording…" />
        <div className="lg-ml-auto lg-flex lg-gap-3 lg-items-center">
          <span className="lg-fs-md lg-text-muted">{num(rows.length)} notification{rows.length === 1 ? '' : 's'}</span>
          {canEdit && <button className="lg-btn" onClick={() => setCompose({})}>+ New notification</button>}
        </div>
      </div>

      {deleting && (
        <div className="lg-mb-3 lg-flex lg-items-center lg-gap-3 lg-wrap lg-notifications-workspace__messages-box">
          <span className="lg-fs-base lg-text-danger">Delete draft <b>{deleting.reference}</b> — “{deleting.title}”? Nothing has been sent, so nobody has seen it.</span>
          <div className="lg-ml-auto lg-flex lg-gap-2">
            <button className="lg-btn--ghost" disabled={busy} onClick={() => setDeleting(null)}>Keep it</button>
            <button className="lg-btn lg-notifications-workspace__button-i2" disabled={busy} onClick={() => doDelete(deleting)}>{busy ? 'Deleting…' : 'Delete draft'}</button>
          </div>
        </div>
      )}

      <CappedRegisterNotice shown={rows.length} count={count} noun="notifications"
        advice={<>Type into the search box above instead. That one runs on the server across every notification the council has raised, not just the ones listed here.</>} />
      {/* THE REGISTER NEVER PRINTS A BODY, AND THAT IS LOAD-BEARING NOW.
          A notice whose wording the API withholds (see WithheldBody, below) has
          `body: null` on its row here as well as on the detail, so nothing on this
          table could leak it today. What would is a column, a snippet under the
          title, a `title=` tooltip on the title cell or a CSV export built from the
          row — a preview of two lines is the same disclosure as the whole of it,
          and the hardship decision reason fits inside two lines. There is no export
          on this register and no snippet; if one is ever added it must ask the row
          for `bodyWithheld` first, exactly as the drawer does.
          The other half of the same decision is the SEARCH box above. It runs on
          the server, and the server leaves a marked row's body out of the `q`
          predicate for a reader who may not read it — otherwise the count beside
          this register is an oracle: type a guess, read the number. So an officer
          without the permission searches those notices by title only. The
          reasoning is written out in apps/api/src/notifications/
          message-sensitivity.ts. */}
      <table className="lg-table">
        <thead><tr>
          <th className="lg-th--last lg-notifications-workspace__messages-head-cell">Reference</th>
          <th className="lg-th--last">Title</th>
          <th className="lg-th--last">Category / topic</th>
          <th className="lg-th--last lg-notifications-workspace__messages-head-cell-2">Audience</th>
          <th className="lg-th--last lg-notifications-workspace__messages-head-cell-3">Status</th>
          <th className="lg-th--last lg-notifications-workspace__messages-head-cell-4">Sent</th>
          <th className="lg-th--last lg-notifications-workspace__messages-head-cell-5">Delivered / read</th>
          <th className="lg-th--last lg-notifications-workspace__messages-head-cell-6"></th>
        </tr></thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.id}>
              <td className="lg-td lg-fw-600 lg-text-brand lg-nowrap">{m.reference}</td>
              <td className="lg-td">
                <span className="lg-pointer" onClick={() => setCompose({ id: m.id })}>{m.title}</span>
                {m.source === 'system' && <span className="lg-ml-2 lg-fs-xs lg-fw-700 lg-text-muted lg-notifications-workspace__messages-text">AUTOMATIC</span>}
              </td>
              <td className="lg-td">
                <span className="lg-inline-flex lg-items-center lg-gap-2">
                  <span className="lg-shrink-0 lg-notifications-workspace__messages-text-2 lg-notifications-workspace__span-i3" style={cssVars({ '--lg-notifications-workspace-i3-background': cssPx(toneColor(m.tone)) })} />
                  {m.category}{m.topic ? <span className="lg-text-muted">· {m.topic}</span> : null}
                </span>
              </td>
              <td className="lg-td">{m.audience === 'customer' ? (m.customer || 'One resident') : AUDIENCE_LABEL[m.audience]}</td>
              <td className="lg-td"><StatusPill status={m.status} /></td>
              <td className="lg-td lg-nowrap">{m.status === 'sent' ? fmtDate(m.sentAt) : '—'}</td>
              <td className="lg-td">
                {m.status === 'sent'
                  ? <span><b>{num(m.sentCount)}</b> · {num(m.readCount)} read <span className="lg-text-muted">({pct(m.readCount, m.sentCount)}%)</span></span>
                  : <span className="lg-empty">Not sent</span>}
              </td>
              <td className="lg-td lg-text-right"><RowCog actions={actionsFor(m)} /></td>
            </tr>
          ))}
          {!loading && rows.length === 0 && <tr><td className="lg-td" colSpan={8}>No notifications{status ? ` with status “${status}”` : ''} yet.</td></tr>}
          {loading && rows.length === 0 && <tr><td className="lg-td" colSpan={8}>Loading…</td></tr>}
        </tbody>
      </table>

      {compose && <Compose id={compose.id} armSend={compose.armSend} cats={cats} canEdit={canEdit} canSend={canSend}
        onClose={() => setCompose(null)}
        onSaved={(msg) => { setCompose(null); flash(msg); refresh(); }} />}
      {recipientsOf && <Recipients message={recipientsOf} onClose={() => setRecipientsOf(null)} />}
    </Panel>
  );
}

// =============================================================================
//  Compose — write a notification, see who it reaches, then send it
// =============================================================================
type Form = {
  categoryId: string; topicId: string; title: string; body: string;
  audience: NotificationAudience; linkScreen: string;
  // null is not "no channels" — it is "however the category is set", which is
  // what almost every notice wants and what keeps a draft following the category
  // if an administrator changes it before this one goes out. Only a deliberate
  // override for this single notice puts a list here.
  channels: NotificationChannel[] | null;
};
const EMPTY: Form = { categoryId: '', topicId: '', title: '', body: '', audience: 'subscribers', linkScreen: '', channels: null };

/* =============================================================================
 * A NOTICE THIS READER MAY SEE AND MAY NOT READ.
 *
 * ---- WHAT THE SERVER SENDS -----------------------------------------------
 *
 * Deciding a rates hardship application writes the officer's own reason into the
 * notice that goes to the resident, and the body of a notice sits in
 * `property.notification_message`, which this register reads on
 * `notifications.view` alone — the permission a council gives a communications
 * officer. So a resident's financial circumstances were readable through a door
 * that `rates.hardship_read` does not stand in front of. A notice raised for an
 * event the API marks as carrying personal circumstances now arrives here with
 * `body: null`, `bodyWithheld: true` and `bodyWithheldNote`, a sentence composed
 * in apps/api/src/notifications/message-sensitivity.ts. Nothing else on the row
 * changes: the title, the audience, the channels, every delivery figure and every
 * timestamp are exactly what they always were, because who a notice went to and
 * whether it was read are facts about the SEND rather than about its wording.
 *
 * ---- WHY THE TYPE IS DECLARED HERE ---------------------------------------
 *
 * The two fields are on the wire and not yet on `NotificationMessage` in api.ts,
 * which is not this file's to edit. They are declared as an optional shape and
 * intersected into the state below, so the screen is type-checked against them
 * rather than reaching through `any`; when api.ts carries them this type is
 * deleted and nothing else moves.
 *
 * ---- AND NOT COMPUTED HERE -----------------------------------------------
 *
 * `bodyWithheld` is READ, never derived. The rates hardship register asks its
 * rows for `circumstancesRedacted` and the governance screens take an `access`
 * object for exactly this reason: a second copy of an access rule, one of them in
 * the browser, is how a screen ends up describing a rule the server does not
 * apply — and this one would be the browser deciding it may show something the
 * server has already refused to send.
 * ========================================================================== */
/* The two fields now sit on NotificationMessageDetail in api.ts, beside the rest
 * of the shape the API actually returns and with the reasoning written out
 * there. This alias survives only so the references below read the same; it is
 * no longer this screen's private declaration of somebody else's contract. */
type WithheldBody = Pick<NotificationMessageDetail, 'bodyWithheld' | 'bodyWithheldNote'>;

/**
 * WHAT STANDS WHERE THE WORDING WOULD HAVE BEEN.
 *
 * ---- IT IS NOT AN ERROR --------------------------------------------------
 *
 * Nothing has gone wrong. The notice was composed, it was sent, residents read
 * it, and this officer may not read its words. So this is the brand wash and
 * `role="status"`, the same as the truncation notice — and the reasoning written
 * at length in CappedRegisterNotice.tsx applies unchanged: dressing a decision as
 * a failure trains officers to ignore the red boxes that do matter, and this
 * screen already has a red box, for a read that genuinely failed. Two reds on one
 * screen for two quite different situations is how people learn to ignore both.
 *
 * It follows the resident app's withheld-pack notice (apps/mobile/src/components/
 * governance.tsx) rather than `WhyNotYours`, and the difference is worth naming.
 * `WhyNotYours` explains an absent CONTROL — "you can see this and cannot change
 * it" — and sits in the space a control left behind. What is missing here is not
 * a control but a RECORD: the thing the council said. That is the shape
 * `WithheldNotice` and `WithheldLine` were written for, and they are the
 * precedent for the tint, the polite live region and the rule about the sentence.
 *
 * ---- THE SENTENCE IS THE SERVER'S, WHOLE ---------------------------------
 *
 * `note` is rendered exactly as it arrives, with nothing written around it. The
 * API composes it beside the table that decides which notices are marked,
 * precisely so there is ONE wording; a lead-in written here as well would be a
 * second decision about what an officer is told, taken in the place least likely
 * to be revisited, and two wordings for one refusal drift apart. It needs no
 * label of ours either, because the server's own first clause is one: it opens
 * "The wording of this notice is withheld", which is the thing a tint and a box
 * cannot say on their own (WCAG 1.4.1).
 *
 * ---- WHY THE CONTAINER IS ALWAYS RENDERED --------------------------------
 *
 * `role="status"` is a live region, and a live region only announces a CHANGE to
 * something already in the accessibility tree. A region inserted together with
 * its own text announces nothing, so the MESSAGE is what is conditional here and
 * never the region — and this sentence arrives when a fetch resolves, which is
 * the case that shape exists for. Mounted empty it draws nothing and takes no
 * height. Same rule as CappedRegisterNotice.tsx and the two notices in the
 * resident app; there is a gate assertion on it.
 *
 * ---- WHAT IT MUST NEVER BE GIVEN -----------------------------------------
 *
 * Only the sentence. Not a length, not a first line, not a character count, not a
 * greyed-out box the shape of the missing text: the body is not in the response
 * at all and nothing here may reconstruct a trace of it.
 */
function WithheldBodyNotice({ note }: { note?: string | null }) {
  return (
    <div role="status" aria-live="polite">
      {note ? (
        <div className="lg-banner lg-fs-md lg-notifications-workspace__withheld-body-notice-box lg-notifications-workspace__div-i4">
          {note}
        </div>
      ) : null}
    </div>
  );
}

function Compose({ id, armSend, cats, canEdit, canSend, onClose, onSaved }: {
  id?: string; armSend?: boolean; cats: NotificationCategory[]; canEdit: boolean; canSend: boolean;
  onClose: () => void; onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState<Form>(EMPTY);
  /* `form_` rather than `form`, because `form` is already this screen's notice
     state. */
  const form_ = useDialogForm();
  const [customer, setCustomer] = useState<CustomerPick | null>(null);
  const [detail, setDetail] = useState<(NotificationMessageDetail & WithheldBody) | null>(null);
  const [loading, setLoading] = useState(!!id);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The confirmation step. Nothing is sent while this is false, and the button
  // that sets it true is not itself a send.
  const [confirming, setConfirming] = useState(false);
  const [audience, setAudience] = useState<number | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // A notification that has been sent is a record of what residents were told.
  // Editing the words afterwards would leave the copy in somebody's inbox
  // disagreeing with the copy on file, with no way to tell which they read — so
  // the API refuses it, and the drawer says so instead of offering fields that
  // would fail on save.
  const sent = detail?.status === 'sent';
  /* WITHHELD FROM A WRITER IS ALSO READ-ONLY, and this is not belt and braces.
     `saveMessage` writes the whole row from this form — `body=$5`, no COALESCE —
     and the form's copy of the body is the empty string, because the server sent
     `null`. So an officer who may not read the wording, editing anything at all
     on this drawer and pressing Save, would BLANK the notice on file: the record
     of what a council told a resident, destroyed by somebody who was never shown
     it. Send is the same act plus a broadcast, because `send()` saves first.
     In practice a marked notice is raised by a module and is already sent, so
     `sent` catches it first; this does not depend on that staying true. */
  const bodyWithheld = !!detail?.bodyWithheld;
  const readOnly = sent || !canEdit || bodyWithheld;

  useEffect(() => {
    if (!id) return;
    let live = true;
    notifications.message(id).then((m) => {
      if (!live) return;
      setDetail(m);
      setForm({
        categoryId: m.categoryId || '', topicId: m.topicId || '', title: m.title || '', body: m.body || '',
        audience: m.audience, linkScreen: m.linkScreen || '',
        // An empty array from the API is treated as "no override" too: a saved
        // set that names nothing says nothing, and following the category is the
        // safer reading of it.
        channels: m.channels && m.channels.length ? withInApp(m.channels) : null,
      });
      if (m.customerId) setCustomer({ customerId: m.customerId, label: m.customer || 'Selected resident' });
    }).catch((e: any) => { if (live) setError(e.message || String(e)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [id]);

  const cat = cats.find((c) => c.id === form.categoryId) || null;
  const topics = (cat?.topics || []).filter((t) => t.isActive || t.id === form.topicId);

  /**
   * The live audience preview.
   *
   * It calls the same SQL the send uses, so the number on screen is the number
   * of deliveries that will be written. The sequence guard matters more here
   * than it would anywhere else: a stale response arriving after a newer one
   * would leave a number on screen that belongs to a different audience, and
   * that number is what somebody is about to act on irreversibly.
   */
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    setPreviewError(null);
    if (!form.categoryId) { setAudience(null); return; }
    if (form.audience === 'customer') { setAudience(customer?.customerId ? 1 : 0); return; }
    setPreviewing(true);
    notifications.audiencePreview({ categoryId: form.categoryId, topicId: form.topicId || null, audience: form.audience })
      .then((r) => { if (seq.current === mine) setAudience(Number(r?.count || 0)); })
      .catch((e: any) => { if (seq.current === mine) { setAudience(null); setPreviewError(e.message || String(e)); } })
      .finally(() => { if (seq.current === mine) setPreviewing(false); });
  }, [form.categoryId, form.topicId, form.audience, customer?.customerId]);

  // Opening straight into the confirmation (the list's "Send…" action) is only
  // honest once the message itself has loaded — otherwise the confirmation would
  // name a notification the staffer has not been shown.
  useEffect(() => { if (armSend && !loading && detail?.status === 'draft') setConfirming(true); }, [armSend, loading, detail?.status]);

  const dto = () => ({
    id, categoryId: form.categoryId, topicId: form.topicId || null,
    title: form.title.trim(), body: form.body,
    audience: form.audience, customerId: form.audience === 'customer' ? customer?.customerId || null : null,
    linkScreen: form.linkScreen.trim() || null,
    channels: form.channels ? withInApp(form.channels) : null,
  });
  /* `valid` stays, because the CONFIRM dialog's own send button needs it and
     that button is a second press on a question already asked. What it no longer
     does is silently disable the first press: the three things it tests are
     declared as required fields below, so pressing Save draft or Send… names the
     first one missing and puts the cursor in it. */
  const valid = !!form.categoryId && !!form.title.trim() && (form.audience !== 'customer' || !!customer?.customerId);

  async function save() {
    setSaving(true); setError(null);
    try {
      const r = await notifications.saveMessage(dto());
      // The reference only comes back on create, and an offline save has none at
      // all — so it is named when there is one and left out when there isn't.
      onSaved(id ? 'Draft saved.' : r?.reference ? `Draft ${r.reference} created.` : 'Draft created.');
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setSaving(false); }
  }

  /**
   * Save, then send. The save is not optional: the words that go out have to be
   * the words on file, and a staffer who edited the text and pressed Send would
   * otherwise broadcast the previously-saved version.
   */
  async function send() {
    setSending(true); setError(null);
    try {
      const saved: any = await notifications.saveMessage(dto());
      // A write made while the API is unreachable is queued in the outbox and
      // comes back with a placeholder id. There is nothing to send yet — saying
      // otherwise would report a broadcast that has not happened.
      if (saved?.queued || String(saved?.id || '').startsWith('pending:')) {
        onSaved('Saved as a draft — you are offline, so it has not been sent. Send it once the connection is back.');
        return;
      }
      const r: any = await notifications.send(saved.id || id);
      if (r?.queued) { onSaved('You are offline — this notification will send when the connection is back.'); return; }
      onSaved(`Sent to ${num(r?.delivered)} resident${Number(r?.delivered) === 1 ? '' : 's'}.`);
    } catch (e: any) { setError(e.message || String(e)); setConfirming(false); }
    finally { setSending(false); }
  }

  const countKnown = audience != null && !previewing;
  const audienceText = form.audience === 'customer'
    ? (customer?.customerId ? '1 resident' : 'nobody yet — choose a resident')
    : previewing ? 'counting…' : audience == null ? 'choose a category' : `${num(audience)} resident${audience === 1 ? '' : 's'}`;

  const footer = readOnly
    ? <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    : confirming
      // While the confirmation is up, Save and Send are deliberately gone: there
      // is exactly one thing to decide, and it is spelled out above.
      ? <span className="lg-fs-md lg-text-muted">Confirm or cancel the send above.</span>
      : (
        <>
          <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
          {form_.whyDisabled}
          <button {...form_.saveButton(save, { busy: saving })} className="lg-btn--ghost">{saving ? 'Saving…' : 'Save draft'}</button>
          {/* `!countKnown` stays and is not a required field: it is the audience
              COUNT still being read back, and this button opens a dialog that
              asks "send to N residents?" — offering that question before N is
              known would be asking somebody to confirm a number nobody has. The
              panel below says "…" in place of the count while it is unknown. */}
          {canSend && <button {...form_.saveButton(() => setConfirming(true), { busy: !countKnown })} className="lg-btn">Send…</button>}
        </>
      );

  return (
    <Drawer width={620} title={sent ? `Notification ${detail?.reference}` : id ? 'Edit notification' : 'New notification'} onClose={onClose} footer={footer}>
      {loading && <div className="lg-fs-md lg-text-muted">Loading…</div>}
      {error && <div className="lg-err" role="alert">{error}</div>}

      {sent && (
        <div className="lg-banner lg-notifications-workspace__compose-box" role="status">
          Sent {fmtDateTime(detail?.sentAt)} to <b>{num(detail?.stats?.delivered ?? detail?.sentCount)}</b> resident(s); {num(detail?.stats?.read)} have read it.
          A sent notification can’t be edited — it is the record of what residents were told. Write a follow-up instead.
        </div>
      )}

      {!loading && (
        <>
          {form_.banner}
          {form_.requiredLegend}
          <div className="lg-flex lg-gap-3">
            <Field label={<>Category<RequiredMark /></>} htmlFor={form_.id('categoryId')}>
              <select {...form_.require('categoryId', 'Category', form.categoryId)} className="lg-input" disabled={readOnly} value={form.categoryId}
                onChange={(e) => setForm({ ...form, categoryId: e.target.value, topicId: '' })}>
                <option value="">Choose a category…</option>
                {cats.filter((c) => c.isActive || c.id === form.categoryId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Topic" hint="A topic narrows who hears it — residents can switch topics off inside a category.">
              <select className="lg-input" disabled={readOnly || !form.categoryId} value={form.topicId}
                onChange={(e) => setForm({ ...form, topicId: e.target.value })}>
                <option value="">Whole category</option>
                {topics.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Field>
          </div>

          <Field label={<>Title<RequiredMark /></>} htmlFor={form_.id('title')}>
            <input {...form_.require('title', 'Title', form.title)} className="lg-input" disabled={readOnly} value={form.title} maxLength={140}
              onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Christmas bin collection days" />
          </Field>
          {/* NOT DRAWN AT ALL WHEN THE WORDING IS NOT THIS READER'S, rather than
              drawn empty or drawn greyed out. An empty box where a message should
              be is a fact about the software and reads as one: the officer's next
              move is to conclude the notice went out blank, and after that to send
              it again. A disabled textarea with nothing in it says the same thing
              slightly more slowly. The sentence below stands in its place. */}
          {!bodyWithheld && (
            <Field label="Message" hint="This is the whole notice on the resident's phone — plain words, no formatting.">
              <textarea className="lg-input lg-notifications-workspace__compose-textarea" disabled={readOnly} value={form.body}
                onChange={(e) => setForm({ ...form, body: e.target.value })} />
            </Field>
          )}
        </>
      )}

      {/* HERE, AND OUTSIDE THE `!loading` GATE, WHICH IS WHY THE BLOCK IS SPLIT.
          Where: the notice takes the Message field's own place in the drawer, not
          a banner at the top, because an explanation for a missing field belongs
          where the field was — that is what the hardship register and the
          governance screens do with `WhyNotYours`.
          Why outside the gate: everything above mounts in one commit when the
          message finishes loading, so a live region placed inside it would be
          inserted together with its own sentence and announced to nobody. The
          region has to exist before it has anything to say, so it is the one
          thing on this drawer that is mounted while the fetch is still in flight.
          It draws nothing and takes no height until there is something to say. */}
      <WithheldBodyNotice note={detail?.bodyWithheldNote} />

      {!loading && (
        <>
          <div className="lg-group-head">Who it goes to</div>
          <div className="lg-flex lg-col lg-gap-2 lg-mb-3">
            {([
              ['subscribers', 'Subscribers to this category / topic', 'Only residents who have this switched on.'],
              ['all', 'All residents', 'Everyone with an app account — except anyone who has switched the whole category off.'],
              ['customer', 'One resident', 'A notice about somebody’s own record.'],
            ] as Array<[NotificationAudience, string, string]>).map(([k, l, hint]) => (
              <label key={k} className={`lg-flex lg-gap-2 lg-items-start lg-fs-base ${(readOnly) ? 'lg-notifications-workspace__label-i5--v1a' : 'lg-notifications-workspace__label-i5--v1b'}`}>
                <input type="radio" name="audience" disabled={readOnly} checked={form.audience === k} onChange={() => setForm({ ...form, audience: k })} className="lg-mt-1"/>
                <span><b>{l}</b><div className="lg-hint lg-mt-0">{hint}</div></span>
              </label>
            ))}
          </div>
          {form.audience === 'customer' && (
            <Field label={<>Resident<RequiredMark /></>} htmlFor={form_.id('customer')}>
              {/* Required only on the "one resident" audience, and require() is
                  called from inside that branch, so on a broadcast the form does
                  not claim a field that is not on screen. */}
              {readOnly
                ? <div className="lg-fs-base">{customer?.label || detail?.customer || '—'}</div>
                : <CustomerTypeahead field={form_.require('customer', 'Resident', customer?.customerId)} value={customer} onChange={setCustomer} placeholder="Search residents by name, ID, email or mobile…" />}
            </Field>
          )}

          <Field label="Opens screen" hint="Optional. The resident app screen this notice opens when tapped (e.g. requests, waste). Leave blank for a notice that is just read.">
            <input className="lg-input" disabled={readOnly} value={form.linkScreen}
              onChange={(e) => setForm({ ...form, linkScreen: e.target.value })} placeholder="e.g. requests" />
          </Field>

          {/* How it travels, kept apart from who it goes to: the audience decides
              whether a resident is told at all, this decides how loudly. The
              resolved set is spelled out either way, because a sender should
              never have to open another screen to find out whether the notice
              they are about to send will also text 1,240 people. */}
          <div className="lg-group-head">How it’s sent</div>
          <Field label="Send by">
            <select className="lg-input" disabled={readOnly || !form.categoryId} value={form.channels ? 'custom' : 'category'}
              onChange={(e) => setForm({ ...form, channels: e.target.value === 'custom' ? withInApp(cat?.defaultChannels) : null })}>
              <option value="category">As the category is set ({channelSentence(cat?.defaultChannels)})</option>
              <option value="custom">Choose for this notice…</option>
            </select>
          </Field>
          {form.channels && (
            <div className="lg-flex lg-col lg-gap-2 lg-mb-3">
              {/* In-app is listed and fixed for the same reason it is in the
                  category drawer: it is the record of what residents were told,
                  so it is never something a sender chooses to leave out. */}
              <label className="lg-flex lg-gap-2 lg-items-start lg-fs-base lg-notifications-workspace__compose-label">
                <input type="checkbox" checked disabled className="lg-mt-1"/>
                <span><b>{CHANNEL_LABEL.inapp}</b><div className="lg-hint lg-mt-0">Always included — this is the copy that stays in the resident’s inbox.</div></span>
              </label>
              {OPTIONAL_CHANNELS.map((ch) => (
                <label key={ch} className={`lg-flex lg-gap-2 lg-items-start lg-fs-base ${(readOnly) ? 'lg-notifications-workspace__label-i6--v1a' : 'lg-notifications-workspace__label-i6--v1b'}`}>
                  <input type="checkbox" disabled={readOnly} checked={(form.channels || []).includes(ch)} className="lg-mt-1"
                    onChange={(e) => {
                      const set = new Set(form.channels || []);
                      if (e.target.checked) set.add(ch); else set.delete(ch);
                      setForm({ ...form, channels: withInApp([...set]) });
                    }} />
                  <span>
                    <b>{CHANNEL_LABEL[ch]}</b>
                    {/* The SMS line used to read "each text costs money", which
                        told a sender the opposite of the truth on the screen
                        where they choose the channel: no text is sent, nothing
                        is charged, and a council relying on this to reach people
                        would not find out until somebody complained. */}
                    <div className="lg-hint lg-mt-0">
                      {ch === 'email' ? 'Only reaches residents whose email address the council holds.'
                        : ch === 'sms' ? 'iConciergeCRM has no SMS gateway, so no text is sent. Each one is recorded against the resident so the send can be checked, and the resident still gets the copy in their app inbox.'
                        : 'Only reaches residents who have installed the app and turned alerts on.'}
                    </div>
                  </span>
                </label>
              ))}
            </div>
          )}
          <div className="lg-hint">
            {form.categoryId
              ? <>This notice goes out <b>{channelSentence(form.channels ?? cat?.defaultChannels)}</b>. A resident who has switched email or texts off for this category still gets the copy in the app.</>
              : 'Choose a category and this will say how the notice is sent.'}
          </div>
          {/* Repeated here as well as on the checkbox, because the channel list
              collapses to a one-line summary once a category default is used and
              a sender can reach the Send button without ever opening it. */}
          {(form.channels ?? cat?.defaultChannels ?? []).includes('sms') && (
            <div role="note" className="lg-mt-2 lg-fs-md lg-notifications-workspace__compose-box-2">
              <b>Text messages are recorded, not sent.</b> This build of iConciergeCRM has no SMS gateway. Residents will see
              this notice in the app; nobody will get a text. Use email as well if it has to be read today.
            </div>
          )}

          {/* The audience preview sits immediately above the send controls, not
              buried with the fields: it is the number a staffer must have seen
              before the irreversible act, and a mis-set audience shows up here
              as the difference between 4 and 4,000. */}
          {!sent && (
            <div className="lg-mt-2 lg-notifications-workspace__compose-box-3 lg-notifications-workspace__div-i7" style={cssVars({ '--lg-notifications-workspace-i7-border': cssPx(`1px solid ${countKnown && audience ? BRAND_EDGE : 'var(--lg-line)'}`) })}>
              <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-notifications-workspace__compose-box-4">Audience</div>
              <div className="lg-fs-2xl lg-fw-800 lg-text-brand lg-mt-1">
                This will go to {audienceText}
              </div>
              {previewError && <div className="lg-hint lg-text-danger">{previewError}</div>}
              {countKnown && audience === 0 && form.audience !== 'customer' && (
                <div className="lg-hint lg-text-danger">Nobody is subscribed to this category or topic right now, so sending it would reach no one.</div>
              )}
              <div className="lg-hint">Counted the same way the send is, so this is the number of residents who would receive it.</div>
            </div>
          )}

          {/* Send confirmation. Naming the number in the question is the point:
              "Send?" is answered yes reflexively, "Send to 1,240 residents?" is
              read. There is no un-send, so this is a second, separate act. */}
          {confirming && !readOnly && (
            <div className="lg-mt-3 lg-notifications-workspace__compose-box-5">
              <div className="lg-fs-lg lg-fw-700 lg-notifications-workspace__compose-box-6">
                Send to {countKnown ? `${num(audience)} resident${audience === 1 ? '' : 's'}` : '…'}? This cannot be undone.
              </div>
              <div className="lg-hint lg-mt-1">
                Each of them gets “{form.title.trim() || 'this notification'}” in their app inbox straight away. There is no way to recall or edit it afterwards.
              </div>
              <div className="lg-flex lg-gap-3 lg-mt-3">
                <button className="lg-btn--ghost" disabled={sending} onClick={() => setConfirming(false)}>Not yet</button>
                {/* LEFT DEAD DELIBERATELY, and neither half is a required field.
                    `!countKnown` is the audience count still being read back, and
                    nobody should confirm a broadcast whose size the screen could
                    not tell them — the question itself reads "…" in place of the
                    number while it is unknown. `!valid` cannot be answered from
                    here at all: this dialog has no fields, and the form behind it
                    is what names and focuses whatever is missing, on the press
                    that opened this. */}
                <button className="lg-btn" title="The number of residents is still being counted, or something on the form behind this is still missing." disabled={sending || !countKnown || !valid} onClick={send}>
                  {sending ? 'Sending…' : `Yes, send to ${countKnown ? num(audience) : '…'} resident${audience === 1 ? '' : 's'}`}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </Drawer>
  );
}

// =============================================================================
//  Recipients — who received a notice, and who has read it
// =============================================================================
/**
 * How one delivery ended up.
 *
 * 'skipped' is deliberately not coloured or worded as a failure. It means the
 * council holds no email address or mobile number for that resident, so there
 * was never anything to send to — nothing went wrong, and nothing will be fixed
 * by retrying. What it is instead is a list worth having: these are the people
 * the council can only reach in the app, and the way to change that is to ask
 * them for a contact detail, which is customer-service work rather than an
 * incident.
 */
/* Delivery is the one place on this screen where the tone has to be NAMED rather
 * than read off the word, because three of these six are the same meaning said
 * three ways and none of the three words carries it. See the note on
 * 'simulated' below: it is deliberately neither green nor red. */
const DELIVERY: Record<NotificationDeliveryStatus, { t: StatusTone; l: string }> = {
  delivered: { t: 'good', l: 'Delivered' },
  queued: { t: 'progress', l: 'Sending…' },
  /*
   * 'simulated' is amber and worded as the thing that did not happen.
   *
   * A simulated text used to be recorded and counted as delivered, so the answer
   * to "did the texts go out?" was a green tick over a message that never left
   * the machine. It is not red either: nothing failed and the council did nothing
   * wrong, and a red row invites somebody to retry a send that cannot succeed
   * while this product has no SMS gateway.
   */
  simulated: { t: 'waiting', l: 'Not sent (simulated)' },
  withheld: { t: 'waiting', l: 'Withheld by the test environment' },
  failed: { t: 'bad', l: 'Failed' },
  skipped: { t: 'waiting', l: 'Nothing to send to' },
};
function DeliveryPill({ status }: { status: NotificationDeliveryStatus }) {
  const s = DELIVERY[status] || { t: 'neutral' as StatusTone, l: status };
  return <StatusChip label={s.l} tone={s.t} />;
}
/** Why a row was skipped, said as the missing thing rather than as an error. */
const SKIPPED_REASON: Record<NotificationChannel, string> = {
  inapp: 'This resident has no app inbox.',
  email: 'No email address on file, so there was nothing to send to.',
  sms: 'No mobile number on file, so there was nothing to text.',
  push: 'No device signed up for alerts — the resident has not installed the app or has not turned alerts on.',
};

/* =============================================================================
 * WHO DID WE TELL? — the drawer a council opens when a notice was wrong.
 *
 * WHAT WAS WRONG WITH IT. It fetched the first 1,000 deliveries and did
 * everything else in the browser: the per-channel panels above the table were
 * `rows.filter(...).length`, four figures per channel, over that page. A
 * council-wide notice is ONE ROW PER RESIDENT PER CHANNEL — on a 45,000-customer
 * council a single "boil water" notice is tens of thousands of rows — so the
 * screen that answers "how many people did we actually text this to?" answered it
 * from the first thousand. Eight hundred delivered and three failed, out of
 * forty-five thousand. And the sentence under the table said "Showing the first
 * 500 deliveries" while the endpoint returned 1,000, so the screen was wrong
 * about its own cap as well.
 *
 * WHY THIS ONE GOT REAL PAGING RATHER THAN AN HONEST CAP. The table grows without
 * bound, and the question asked of it is almost always about ONE named resident —
 * "did Mrs Kelly at 14 Bindera Road get it?" — which no amount of candour about a
 * cap can answer. So the filters and the search run in the database and the list
 * is paged, with the figures above it counted over the WHOLE send by
 * `recipientsCount`.
 *
 * WHY THE CONTROLS ARE ALLOWED TO SIT ABOVE THE TABLE HERE. Because this is not a
 * register: it is a plain table inside a drawer with no DataGrid and therefore no
 * column-filter row to contradict. The rule the product holds to is that a screen
 * has ONE place to type and that on a register it is the grid's own filter row
 * (db/residentmoduletest.js asserts it); there is exactly one search box here and
 * nothing for it to disagree with. The three server filters are three controls
 * over one query, and the free text is one parameter over three columns — the
 * resident's name, their customer number and the address it went to — with a
 * placeholder that names all three, rather than three boxes that each look like
 * they narrow their own column and in fact all widen the same search.
 * ========================================================================== */
/** How many deliveries a page of the drawer holds. It matches the server's own
 *  default, so the last page is never a short one the screen did not ask for. */
const RECIPIENT_PAGE = 100;
/** Every delivery outcome, in the order the status filter offers them: the two
 *  that need acting on first, because that is the order the list itself uses. */
const DELIVERY_STATUSES: NotificationDeliveryStatus[] = ['failed', 'skipped', 'queued', 'delivered', 'simulated', 'withheld'];

function Recipients({ message, onClose }: { message: NotificationMessage; onClose: () => void }) {
  const [rows, setRows] = useState<NotificationRecipient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [channel, setChannel] = useState<NotificationChannel | ''>('');
  const [status, setStatus] = useState<NotificationDeliveryStatus | ''>('');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  /* The composition of the send, counted in the database. Three states, not two:
     the figures, `countUnavailable()` when the count refused or broke, and null
     before it has been asked — because a delivery summary that quietly reads as
     zeroes because a second request failed is how a council concludes a notice
     never went out. See CappedRegisterNotice.tsx. */
  const [size, setSize] = useState<CountState<{ byChannel: NotificationRecipientTally['byChannel'] }>>(null);

  // Every filter applies as you type or change it — no Search button, which would
  // only ever confirm what has already happened. 300ms is what the rest of the
  // app debounces at.
  useEffect(() => {
    const h = setTimeout(() => { setQ(qInput.trim()); setOffset(0); }, 300);
    return () => clearTimeout(h);
  }, [qInput]);
  useEffect(() => { setOffset(0); }, [channel, status]);

  const filters = { channel: channel || undefined, status: status || undefined, q: q || undefined };
  const filterKey = JSON.stringify(filters);

  useEffect(() => {
    let live = true;
    setLoading(true);
    notifications.recipients(message.id, { ...filters, limit: RECIPIENT_PAGE, offset })
      .then((r) => { if (live) { setRows(r.rows); setError(null); } })
      /* Emptied on failure as well as reported: a stale page left under a red
         banner is a list of residents somebody may still read as the answer. */
      .catch((e: any) => { if (live) { setRows([]); setError(e.message || String(e)); } })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    /* eslint-disable-next-line */
  }, [message.id, filterKey, offset]);

  // The count is its OWN request and does not repeat as the officer pages, only
  // when the filters change — a 45,000-delivery send must not be re-counted on
  // every click of Next.
  useEffect(() => {
    let live = true;
    setSize(null);
    notifications.recipientsCount(message.id, filters)
      .then((t) => { if (live) setSize({ total: t.total, cap: t.cap, byChannel: t.byChannel }); })
      .catch(() => { if (live) setSize(countUnavailable()); });
    return () => { live = false; };
    /* eslint-disable-next-line */
  }, [message.id, filterKey]);

  // Rows written before delivery was recorded per channel carry neither field.
  // They are in-app copies that were delivered, which is what they are read as
  // rather than dropping them out of a list whose whole job is completeness.
  const channelOf = (r: NotificationRecipient): NotificationChannel => r.channel || ALWAYS_ON;
  const statusOf = (r: NotificationRecipient): NotificationDeliveryStatus => r.status || 'delivered';

  const counted = countRead(size);
  // One panel per channel that actually has deliveries — across the whole send,
  // not across the page, so paging to the second page of an email-only send no
  // longer makes the email panel vanish. A notice sent in the app only still
  // displays no email or SMS panel implying it tried.
  const used = counted
    ? withInApp(Object.keys(counted.byChannel) as NotificationChannel[]).filter((ch) => !!counted.byChannel[ch])
    : [];
  const tally = (ch: NotificationChannel) => {
    const c = counted?.byChannel[ch];
    const st = (k: NotificationDeliveryStatus) => Number(c?.byStatus?.[k] || 0);
    return {
      total: Number(c?.total || 0),
      delivered: st('delivered'), queued: st('queued'), failed: st('failed'), skipped: st('skipped'),
      // Counted separately and never folded into `delivered`. These are the
      // residents the council believes it texted.
      simulated: st('simulated'), withheld: st('withheld'),
    };
  };
  // Any text on this notice that was recorded but not sent, over the whole send.
  // It drives one plain sentence above the summary, because the counts alone would
  // leave an officer to work out for themselves why the SMS card reads zero
  // delivered — and when it was counted over the page, a send whose simulated
  // texts all sat past row 1,000 got no sentence at all.
  const simulatedTexts = counted
    ? (Object.values(counted.byChannel) as NotificationRecipientTally['byChannel'][string][])
      .reduce((n: number, c) => n + Number(c.byStatus?.simulated || 0), 0)
    : 0;
  const inApp = counted?.byChannel[ALWAYS_ON];
  const total = counted?.total ?? null;
  const filtered = !!(channel || status || q);
  const from = rows.length ? offset + 1 : 0;
  const to = offset + rows.length;
  /* "This is the end of the list" is a fact when the total is known and an
     inference from a short page when it is not — and a last page that happens to
     be exactly full would then offer a Next that lands on nothing, so the empty
     state below says which nothing it is in words rather than leaving the officer
     looking at a blank table.
     Written as `atEnd` rather than `!hasNext` on purpose: the pager buttons below
     are disabled by it, and db/staffnavtest.js counts every `!something` inside a
     button's `disabled` as a field whose absence is being announced only by the
     button going grey. That rule is about required fields and these are Prev and
     Next, so the honest way past the check is to spell the condition positively
     rather than to add an exemption to it — the same shape DataGrid's own pager
     uses (`disabled={page >= totalPages}`). */
  const atEnd = total != null ? to >= total : rows.length < RECIPIENT_PAGE;

  return (
    <Drawer width={760} title={`Recipients — ${message.reference}`} onClose={onClose}
      footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      {error && <div className="lg-err" role="alert">{error}</div>}
      <div className="lg-banner lg-notifications-workspace__compose-box" role="status">
        <b>{message.title}</b><br />
        Delivered to {num(message.sentCount)} resident(s) on {fmtDateTime(message.sentAt)}; {num(message.readCount)} have read it ({pct(message.readCount, message.sentCount)}%).
      </div>

      {/*
        The one sentence that has to come before the counts.

        This product has no SMS gateway. A text is recorded against the resident
        and no phone rings, and until now the summary below reported those rows
        as delivered. An officer who has just told four hundred residents their
        bins are not being collected needs to know, in words, at the top, that
        the texts did not go, so they can pick up the phone or send an email.
        Amber is the second signal; the sentence is the first (WCAG 1.4.1).
      */}
      {simulatedTexts > 0 && (
        <div role="note" className="lg-mb-3 lg-fs-md lg-notifications-workspace__recipients-box">
          <b>No text message reached a phone.</b> iConciergeCRM has no SMS gateway, so {num(simulatedTexts)} text
          {simulatedTexts === 1 ? ' was' : 's were'} written to the resident&rsquo;s own communications timeline and
          went no further. The in-app copy did reach them. If this notice has to be read today, contact these
          residents another way.
        </div>
      )}

      {/* The summary sits above the list because the shape of a send is the
          first question — "did the texts go out?" is answered here, and only
          then does anybody want to know which particular person missed out.

          Every figure in it is now counted in the database over the whole send.
          They were `rows.filter().length` over a page of 1,000, so on a
          council-wide notice each one was the composition of the first thousand
          rows presented as the composition of the send — and smaller, which is
          the direction that stops somebody picking up the phone. */}
      {/* The live region is mounted whether or not there is anything in it, and the
          MESSAGE is what is conditional: role="status" only announces a CHANGE to
          something already in the accessibility tree, so a region inserted together
          with its own text announces nothing — and the officer who most needs this
          sentence is the one whose count failed after the drawer was already open.
          Same rule as CappedRegisterNotice.tsx. */}
      <div role="status" aria-live="polite">
        {countFailed(size) ? (
          <Lead>
            <b>The delivery figures for this notice could not be read.</b> The residents listed below did receive it, but
            how many were emailed, texted or had no contact details on file is not known — so nothing is shown in place of
            those numbers rather than a nought that would read as an answer. Close the drawer and open it again.
          </Lead>
        ) : null}
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
        {used.map((ch) => {
          const t = tally(ch);
          return (
            <div key={ch} className="lg-notifications-workspace__recipients-box-2 lg-notifications-workspace__div-i8">
              <div className="lg-fs-md lg-fw-700 lg-notifications-workspace__recipients-box-3">{CHANNEL_LABEL[ch]}</div>
              <div className="lg-fs-2xl lg-fw-800 lg-text-brand lg-mt-1">{num(t.delivered)}<span className="lg-fs-md lg-fw-600 lg-text-muted"> delivered</span></div>
              {/* COLOURED TEXT, not chips, and left as text: these are sentence
                  fragments inside a paragraph. They take their colour from the
                  same tone the matching pill does, so the two cannot drift. */}
              <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-flex lg-gap-3 lg-wrap">
                {t.queued > 0 && <span className="lg-notifications-workspace__span-i9" style={cssVars({ '--lg-notifications-workspace-i9-color': cssPx(TONE_HEX[DELIVERY.queued.t]) })}>{num(t.queued)} sending</span>}
                {t.failed > 0 && <span className="lg-notifications-workspace__span-i10" style={cssVars({ '--lg-notifications-workspace-i10-color': cssPx(TONE_HEX[DELIVERY.failed.t]) })}>{num(t.failed)} failed</span>}
                {/* Spelt out rather than shortened to "N simulated": the word on
                    its own is jargon to a communications officer, and this line
                    is the explanation for a headline count of zero above it. */}
                {t.simulated > 0 && <span className="lg-notifications-workspace__span-i11" style={cssVars({ '--lg-notifications-workspace-i11-color': cssPx(TONE_HEX[DELIVERY.simulated.t]) })}>{num(t.simulated)} recorded but not sent</span>}
                {t.withheld > 0 && <span className="lg-notifications-workspace__span-i12" style={cssVars({ '--lg-notifications-workspace-i12-color': cssPx(TONE_HEX[DELIVERY.withheld.t]) })}>{num(t.withheld)} withheld by the test environment</span>}
                {/* Shown even at zero for email and SMS: "0 with no contact
                    details" is a genuinely useful answer, and its absence would
                    read as the count simply not being collected. */}
                {ch !== ALWAYS_ON && <span className="lg-notifications-workspace__span-i13" style={cssVars({ '--lg-notifications-workspace-i13-color': cssPx(t.skipped ? TONE_HEX[DELIVERY.skipped.t] : MUT) })}>{num(t.skipped)} with no {ch === 'sms' ? 'mobile number' : 'email address'}</span>}
              </div>
            </div>
          );
        })}
      </div>

      {/* THE ONE PLACE TO TYPE ON THIS SCREEN, and the two scopes beside it.
          They run in the database over every delivery on this notice, which is
          the whole point: on a send of forty-five thousand, finding one resident
          by narrowing the rows that happened to come back is not finding them.
          The free text is ONE server parameter over three columns, so it is one
          box whose placeholder names all three rather than three that would each
          appear to narrow their own column and in fact all widen the search. */}
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-center lg-mb-3">
        <input className="lg-flex-1 lg-input lg-notifications-workspace__recip-ctl lg-notifications-workspace__input-i14" value={qInput} onChange={(e) => setQInput(e.target.value)}
          aria-label="Search every delivery on this notice by resident name, customer number or the address it was sent to"
          placeholder="Name, customer number, address sent to…" />
        <select className="lg-input lg-notifications-workspace__recip-ctl" value={channel} onChange={(e) => setChannel(e.target.value as NotificationChannel | '')}
          aria-label="Show only one channel">
          <option value="">Every channel</option>
          {withInApp(OPTIONAL_CHANNELS).map((ch) => <option key={ch} value={ch}>{CHANNEL_LABEL[ch]}</option>)}
        </select>
        <select className="lg-input lg-notifications-workspace__recip-ctl" value={status} onChange={(e) => setStatus(e.target.value as NotificationDeliveryStatus | '')}
          aria-label="Show only one delivery outcome">
          <option value="">Every outcome</option>
          {DELIVERY_STATUSES.map((st) => <option key={st} value={st}>{DELIVERY[st].l}</option>)}
        </select>
        {filtered && <button className="lg-btn--ghost lg-fs-md lg-notifications-workspace__recipients-btn"
          onClick={() => { setQInput(''); setQ(''); setChannel(''); setStatus(''); setOffset(0); }}>Clear</button>}
      </div>
      <table className="lg-table">
        <thead><tr>
          <th className="lg-th--last">Resident</th>
          <th className="lg-th--last lg-notifications-workspace__recipients-head-cell">Customer no.</th>
          <th className="lg-th--last lg-notifications-workspace__recipients-head-cell">Channel</th>
          <th className="lg-th--last lg-notifications-workspace__recipients-head-cell-2">Status</th>
          <th className="lg-th--last lg-notifications-workspace__recipients-head-cell-3">Sent</th>
          <th className="lg-th--last lg-notifications-workspace__recipients-head-cell-3">Read</th>
        </tr></thead>
        <tbody>
          {rows.map((r) => {
            const ch = channelOf(r);
            const st = statusOf(r);
            return (
              <tr key={r.id}>
                <td className="lg-td">{r.customer}</td>
                <td className="lg-td">{r.customerNumber || '—'}</td>
                <td className="lg-td">{CHANNEL_LABEL[ch]}</td>
                <td className="lg-td">
                  <DeliveryPill status={st} />
                  {/* The provider's own words for a failure, verbatim: "failed"
                      alone tells nobody whether to retype an address or ring the
                      mail host. */}
                  {st === 'failed' && r.error && <div className="lg-hint lg-text-danger lg-mt-1">{r.error}</div>}
                  {st === 'skipped' && <div className="lg-hint lg-mt-1">{SKIPPED_REASON[ch]}</div>}
                  {st !== 'skipped' && r.sentTo && <div className="lg-hint lg-mt-1">{r.sentTo}</div>}
                </td>
                <td className="lg-td lg-nowrap">{st === 'skipped' ? <span className="lg-empty">—</span> : fmtDateTime(r.sentAt || r.receivedAt)}</td>
                {/* Read is only knowable for the copy in the app. An email that
                    was opened, or a text that was glanced at, leaves no trace the
                    council can honestly report, so the cell says nothing rather
                    than implying it went unread. */}
                <td className="lg-td">{ch !== ALWAYS_ON ? <span className="lg-empty">—</span> : r.readAt ? fmtDateTime(r.readAt) : <span className="lg-empty">Not yet</span>}</td>
              </tr>
            );
          })}
          {/* Three different nothings, and they are not interchangeable: a
              notice nobody received, a search that matched nobody, and a page
              past the end of the list. The last one is the one an off-by-one in a
              paged query produces, so it says which it is and offers the way
              back rather than looking like the second. */}
          {!loading && rows.length === 0 && !error && (
            <tr><td className="lg-td" colSpan={6}>
              {offset > 0
                ? <>There is nothing on this page. <button type="button" className="lg-p-0 lg-text-brand lg-fw-600 lg-pointer lg-notifications-workspace__recipients-btn-2" onClick={() => setOffset(0)}>Go back to the first page</button>.</>
                : filtered
                  ? 'No delivery on this notice matches that. This looked at every resident it went to, not just the ones on the page, so nothing here matches what you typed.'
                  : 'Nobody received this notification.'}
            </td></tr>
          )}
          {loading && <tr><td className="lg-td" colSpan={6}>Loading…</td></tr>}
        </tbody>
      </table>
      {/* THE PAGER, and the count that makes it mean something. "Showing 1–100 of
          43,912" is the sentence that was missing: the old screen showed a page
          and said nothing, or said "the first 500" when it held a thousand. */}
      <div className="lg-flex lg-items-center lg-gap-3 lg-mt-3 lg-wrap">
        <button className="lg-page-btn" disabled={offset <= 0 || loading} onClick={() => setOffset(Math.max(0, offset - RECIPIENT_PAGE))}>‹ Prev</button>
        <span role="status" className="lg-fs-md lg-text-muted">
          {loading
            ? 'Loading…'
            : total != null
              ? `Showing ${num(from)}–${num(to)} of ${num(total)} deliver${total === 1 ? 'y' : 'ies'}${filtered ? ' matching this search' : ''}`
              : `Showing ${num(from)}–${num(to)}; the total ${COUNT_UNREAD}`}
        </span>
        <button className="lg-page-btn" disabled={atEnd || loading} onClick={() => setOffset(offset + RECIPIENT_PAGE)}>Next ›</button>
      </div>
      <div className="lg-hint lg-mt-2">
        One row per person per channel, so somebody emailed as well as notified appears twice. Anything that failed or had
        nowhere to go is listed first, then anyone who has not opened the in-app copy.
        {inApp ? ` ${num(Math.max(0, inApp.total - inApp.read))} of the ${num(inApp.total)} in-app copies on this notice have not been opened.` : ''}
      </div>
    </Drawer>
  );
}

// =============================================================================
//  Categories & topics — the catalogue residents subscribe through
// =============================================================================
function Catalogue({ canAdmin }: { canAdmin: boolean }) {
  const [cats, setCats] = useState<NotificationCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const [editCat, setEditCat] = useState<Partial<NotificationCategory> | null>(null);
  const [editTopic, setEditTopic] = useState<{ categoryId: string; id?: string; name?: string; description?: string | null; sortOrder?: number; defaultEnabled?: boolean; isActive?: boolean; code?: string } | null>(null);
  const [removing, setRemoving] = useState<{ kind: 'category' | 'topic'; id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    setLoading(true);
    // Deliberately NOT activeOnly: this is the screen where a switched-off
    // category is administered, so hiding them here would make them unreachable.
    return notifications.categories().then(setCats).catch((e: any) => { setCats([]); setError(e.message || String(e)); }).finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);
  const flash = (m: string) => { setFlash(m); };

  async function remove() {
    if (!removing) return;
    setBusy(true); setError(null);
    try {
      if (removing.kind === 'category') await notifications.deleteCategory(removing.id);
      else await notifications.deleteTopic(removing.id);
      setRemoving(null); flash(`${removing.name} deleted.`); await load();
    } catch (e: any) {
      // The API refuses to delete a category or topic that already carries
      // messages, and explains why in words worth showing verbatim.
      setError(e.message || String(e)); setRemoving(null);
    } finally { setBusy(false); }
  }

  return (
    <Panel title="Categories & Topics" blurb="The switches residents see in the app. A category is the switch (“Events & alerts”); a topic is a finer choice inside it (“Road closures”). A notification reaches a resident only when the category is on and — if it names a topic — that topic is on too.">
      {flashRegion}
      {error && <div className="lg-err" role="alert">{error}</div>}
      {canAdmin && (
        <div className="lg-flex lg-justify-end lg-mb-3">
          <button className="lg-btn" onClick={() => setEditCat({ tone: 'teal', sortOrder: 100, defaultEnabled: true, isActive: true })}>+ New category</button>
        </div>
      )}

      {removing && (
        <div className="lg-mb-3 lg-flex lg-items-center lg-gap-3 lg-wrap lg-notifications-workspace__messages-box">
          <span className="lg-fs-base lg-text-danger">Delete the {removing.kind} <b>{removing.name}</b>? Residents lose this switch and any preference they set on it.</span>
          <div className="lg-ml-auto lg-flex lg-gap-2">
            <button className="lg-btn--ghost" disabled={busy} onClick={() => setRemoving(null)}>Keep it</button>
            <button className="lg-btn lg-notifications-workspace__button-i2" disabled={busy} onClick={remove}>{busy ? 'Deleting…' : 'Delete'}</button>
          </div>
        </div>
      )}

      {loading && <div className="lg-fs-md lg-text-muted">Loading…</div>}
      {cats.map((c) => (
        <div key={c.id} className="lg-mb-4 lg-notifications-workspace__catalogue-box">
          <div className="lg-flex lg-items-center lg-gap-3 lg-notifications-workspace__catalogue-box-2 lg-notifications-workspace__div-i16" style={cssVars({ '--lg-notifications-workspace-i16-border-left': cssPx(`4px solid ${toneColor(c.tone)}`) })}>
            <div className="lg-flex-1 lg-notifications-workspace__div-i17">
              <div className="lg-flex lg-items-center lg-gap-2 lg-wrap">
                <span className="lg-fs-lg lg-fw-700">{c.name}</span>
                {/* A system category is where the software puts service updates.
                    It can be renamed and switched off, but not deleted, so the
                    badge is there to explain the missing action. */}
                {c.isSystem && <span className="lg-fs-xs lg-fw-700 lg-text-muted lg-notifications-workspace__messages-text">SYSTEM</span>}
                {!c.isActive && <span className="lg-fs-xs lg-fw-700 lg-text-danger lg-notifications-workspace__catalogue-text">SWITCHED OFF</span>}
                <span className="lg-fs-sm lg-text-muted">{c.code}</span>
              </div>
              {c.description && <div className="lg-fs-md lg-text-muted lg-mt-1">{c.description}</div>}
              <div className={`lg-fs-md lg-mt-1 lg-fw-600 ${(c.defaultEnabled) ? 'lg-notifications-workspace__div-i18--v1a' : 'lg-notifications-workspace__div-i18--v1b'}`}>{defaultEnabledLabel(c.defaultEnabled)}</div>
              {/* Said the way a resident would experience it, because that is the
                  thing being decided — not a list of transport names. */}
              <div className="lg-fs-md lg-mt-1 lg-text-muted">Sent {channelSentence(c.defaultChannels)}</div>
              {/* Setting a category to text is setting it to nothing extra, and
                  an administrator choosing defaults for every future notice in
                  the category is the person who most needs to know that. */}
              {withInApp(c.defaultChannels).includes('sms') && (
                <div className="lg-fs-sm lg-mt-1 lg-notifications-workspace__compose-box-6">Texts are recorded but not sent: this build has no SMS gateway.</div>
              )}
            </div>
            {canAdmin && <RowCog actions={[
              { label: 'Edit category', onClick: () => setEditCat({ ...c }) },
              { label: '+ Add a topic', onClick: () => setEditTopic({ categoryId: c.id, sortOrder: 100, defaultEnabled: true, isActive: true }) },
              // No delete on a system category — the action is absent rather than
              // present-and-failing, so the rule is visible before it is hit.
              ...(c.isSystem ? [] : [{ label: 'Delete category', onClick: () => setRemoving({ kind: 'category' as const, id: c.id, name: c.name }), danger: true }]),
            ]} />}
          </div>
          <table className="lg-table">
            <tbody>
              {(c.topics || []).map((t) => (
                <tr key={t.id}>
                  <td className="lg-td lg-pl-9">
                    <span className="lg-fw-600">{t.name}</span>
                    {!t.isActive && <span className="lg-ml-2 lg-fs-xs lg-fw-700 lg-text-danger lg-notifications-workspace__catalogue-text">SWITCHED OFF</span>}
                    <span className="lg-ml-2 lg-fs-sm lg-text-muted">{t.code}</span>
                    {t.description && <div className="lg-fs-md lg-text-muted lg-mt-1">{t.description}</div>}
                  </td>
                  <td className={`lg-td lg-fs-md lg-fw-600 lg-notifications-workspace__recipients-head-cell-2 ${(t.defaultEnabled) ? 'lg-notifications-workspace__td-i19--v1a' : 'lg-notifications-workspace__td-i19--v1b'}`}>{defaultEnabledLabel(t.defaultEnabled)}</td>
                  <td className="lg-td lg-text-right lg-notifications-workspace__messages-head-cell-6">
                    {canAdmin && <RowCog actions={[
                      { label: 'Edit topic', onClick: () => setEditTopic({ categoryId: c.id, id: t.id, name: t.name, description: t.description, sortOrder: t.sortOrder, defaultEnabled: t.defaultEnabled, isActive: t.isActive }) },
                      { label: 'Delete topic', onClick: () => setRemoving({ kind: 'topic', id: t.id, name: t.name }), danger: true },
                    ]} />}
                  </td>
                </tr>
              ))}
              {(c.topics || []).length === 0 && <tr><td className="lg-td lg-pl-9 lg-text-muted" colSpan={3}>No topics — everything in this category is one switch.</td></tr>}
            </tbody>
          </table>
        </div>
      ))}
      {!loading && cats.length === 0 && <div className="lg-fs-md lg-text-muted">No categories yet.</div>}

      {editCat && <CategoryDrawer initial={editCat} onClose={() => setEditCat(null)}
        onSaved={async (m) => { setEditCat(null); flash(m); await load(); }} />}
      {editTopic && <TopicDrawer initial={editTopic} cats={cats} onClose={() => setEditTopic(null)}
        onSaved={async (m) => { setEditTopic(null); flash(m); await load(); }} />}
    </Panel>
  );
}

/** Shown wherever `defaultEnabled` is set — as a question about new residents,
 *  which is what the field actually decides. */
function DefaultEnabledPicker({ value, onChange, thing }: { value: boolean; onChange: (v: boolean) => void; thing: string }) {
  return (
    <Field label="New residents" hint={`Existing residents keep whatever they have chosen — this only decides what someone who has never touched their ${thing} settings gets.`}>
      <select className="lg-input" value={value ? 'yes' : 'no'} onChange={(e) => onChange(e.target.value === 'yes')}>
        <option value="yes">Subscribed by default</option>
        <option value="no">Not subscribed — they must opt in</option>
      </select>
    </Field>
  );
}

/**
 * The channels a category ships with, as a set of checkboxes.
 *
 * In-app is drawn ticked and disabled rather than left out. Leaving it out would
 * invite the reasonable-but-wrong reading that an unticked box means "not sent
 * in the app"; showing it fixed says what actually happens and why, in the one
 * place somebody would go looking to change it.
 */
function ChannelPicker({ value, onChange, thing }: {
  value: NotificationChannel[]; onChange: (v: NotificationChannel[]) => void; thing: string;
}) {
  const on = new Set(withInApp(value));
  const toggle = (ch: NotificationChannel, checked: boolean) => {
    const next = new Set(on);
    if (checked) next.add(ch); else next.delete(ch);
    onChange(withInApp([...next]));
  };
  return (
    <Field label="How residents are told" hint={`A resident can still choose differently for themselves — this is what ${thing} does for someone who has never changed it.`}>
      <div className="lg-flex lg-col lg-gap-2 lg-pt-1">
        <label className="lg-flex lg-gap-2 lg-items-start lg-fs-base lg-notifications-workspace__compose-label">
          <input type="checkbox" checked disabled className="lg-mt-1"/>
          <span>
            <b>{CHANNEL_LABEL.inapp}</b>
            <div className="lg-hint lg-mt-0">
              Always sent, and can’t be switched off — the notice in the app is the record of what you told residents.
              Someone who doesn’t want to hear about this switches the whole category off instead.
            </div>
          </span>
        </label>
        {OPTIONAL_CHANNELS.map((ch) => (
          <label key={ch} className="lg-flex lg-gap-2 lg-items-start lg-fs-base lg-pointer">
            <input type="checkbox" checked={on.has(ch)} onChange={(e) => toggle(ch, e.target.checked)} className="lg-mt-1"/>
            <span>
              <b>{CHANNEL_LABEL[ch]}</b>
              <div className="lg-hint lg-mt-0">
                {ch === 'email'
                  ? 'Also emailed, to residents whose email address you hold.'
                  : 'Also texted, to residents whose mobile number you hold. Texts cost money to send.'}
              </div>
            </span>
          </label>
        ))}
      </div>
      <div className="lg-hint lg-mt-2">New residents get this {channelSentence(value)}.</div>
    </Field>
  );
}

function CategoryDrawer({ initial, onClose, onSaved }: { initial: Partial<NotificationCategory>; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<Partial<NotificationCategory> & { code?: string }>({ tone: 'teal', sortOrder: 100, defaultEnabled: true, isActive: true, defaultChannels: ['inapp'], ...initial });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isNew = !f.id;
  const form_ = useDialogForm();
  async function save() {
    setSaving(true); setError(null);
    try {
      await notifications.saveCategory({
        id: f.id, code: isNew ? (f.code || undefined) : undefined, name: String(f.name || '').trim(),
        description: f.description || null, icon: f.icon || null, tone: f.tone || 'teal',
        sortOrder: Number(f.sortOrder) || 100, defaultEnabled: f.defaultEnabled !== false, isActive: f.isActive !== false,
        // Sent through withInApp so what is saved is what was shown. The server
        // adds in-app back regardless, but a DTO that quietly disagrees with the
        // screen is how a "why did it save something else?" bug starts.
        defaultChannels: withInApp(f.defaultChannels),
      });
      onSaved(isNew ? 'Category created.' : 'Category saved.');
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setSaving(false); }
  }
  return (
    <Drawer width={560} title={isNew ? 'New category' : `Edit ${f.name}`} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form_.whyDisabled}<button {...form_.saveButton(save, { busy: saving })} className="lg-btn">{saving ? 'Saving…' : 'Save'}</button></>}>
      {form_.banner}
      {error && <div className="lg-err" role="alert">{error}</div>}
      <Field label={<>Name<RequiredMark /></>} htmlFor={form_.id('name')} hint="What residents see on their notification settings screen.">
        <input {...form_.require('name', 'Name', f.name)} className="lg-input" value={f.name ?? ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
      </Field>
      {/* The code is fixed after creation: the software raises its own messages
          by looking a category up by code, so a renamed code would silently
          break service updates with no error anywhere. The name is theirs. */}
      {isNew
        ? <Field label="Code" hint="Optional — built from the name if left blank. It can’t be changed later, because the software finds categories by code."><input className="lg-input" value={f.code ?? ''} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="e.g. events_alerts" /></Field>
        : <Field label="Code" hint="Fixed once created — the software raises its own notifications by code."><input className="lg-input lg-notifications-workspace__category-drawer-input" value={f.code ?? ''} readOnly /></Field>}
      <Field label="Description" hint="One line, shown under the name in the app.">
        <input className="lg-input" value={f.description ?? ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>
      <div className="lg-flex lg-gap-3">
        <Field label="Colour" hint="The accent the app draws this category’s cards in.">
          <select className="lg-input" value={f.tone || 'teal'} onChange={(e) => setF({ ...f, tone: e.target.value })}>
            {TONES.map(([k]) => <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}</option>)}
          </select>
        </Field>
        <Field label="Icon" hint="An Ionicons name used by the resident app, e.g. calendar.">
          <input className="lg-input" value={f.icon ?? ''} onChange={(e) => setF({ ...f, icon: e.target.value })} />
        </Field>
        <Field label="Order" w={90}>
          <input className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: Number(e.target.value) })} />
        </Field>
      </div>
      <DefaultEnabledPicker value={f.defaultEnabled !== false} onChange={(v) => setF({ ...f, defaultEnabled: v })} thing="notification" />
      <ChannelPicker value={withInApp(f.defaultChannels)} onChange={(v) => setF({ ...f, defaultChannels: v })} thing="this category" />
      <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base">
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} />
        Show this category in the app
      </label>
      <div className="lg-hint">Switching a category off stops everything in it, including a notification addressed to all residents.</div>
    </Drawer>
  );
}

function TopicDrawer({ initial, cats, onClose, onSaved }: {
  initial: { categoryId: string; id?: string; code?: string; name?: string; description?: string | null; sortOrder?: number; defaultEnabled?: boolean; isActive?: boolean };
  cats: NotificationCategory[]; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [f, setF] = useState({ sortOrder: 100, defaultEnabled: true, isActive: true, ...initial });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isNew = !f.id;
  const form_ = useDialogForm();
  async function save() {
    setSaving(true); setError(null);
    try {
      await notifications.saveTopic({
        id: f.id, categoryId: f.categoryId, code: isNew ? (f.code || undefined) : undefined,
        name: String(f.name || '').trim(), description: f.description || null,
        sortOrder: Number(f.sortOrder) || 100, defaultEnabled: f.defaultEnabled !== false, isActive: f.isActive !== false,
      });
      onSaved(isNew ? 'Topic created.' : 'Topic saved.');
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setSaving(false); }
  }
  return (
    <Drawer width={560} title={isNew ? 'New topic' : `Edit ${f.name}`} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form_.whyDisabled}<button {...form_.saveButton(save, { busy: saving })} className="lg-btn">{saving ? 'Saving…' : 'Save'}</button></>}>
      {form_.banner}
      {error && <div className="lg-err" role="alert">{error}</div>}
      <Field label="Category">
        {/* A topic cannot change category once it exists: residents' preferences
            hang off the topic, and moving it would silently re-point decisions
            they made about something else. */}
        <select className={`lg-input ${((isNew)) ? '' : 'lg-notifications-workspace__select-i15--v1b'}`} disabled={!isNew} value={f.categoryId}
          onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
          {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      <Field label={<>Name<RequiredMark /></>} htmlFor={form_.id('name')}>
        <input {...form_.require('name', 'Name', f.name)} className="lg-input" value={f.name ?? ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Road closures" />
      </Field>
      {isNew && <Field label="Code" hint="Optional — built from the name if left blank. Fixed once created.">
        <input className="lg-input" value={f.code ?? ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
      </Field>}
      <Field label="Description">
        <input className="lg-input" value={f.description ?? ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>
      <Field label="Order" w={110}>
        <input className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: Number(e.target.value) })} />
      </Field>
      <DefaultEnabledPicker value={f.defaultEnabled !== false} onChange={(v) => setF({ ...f, defaultEnabled: v })} thing="topic" />
      <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base">
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} />
        Show this topic in the app
      </label>
    </Drawer>
  );
}

// =============================================================================
//  Subscribers — is a topic worth having?
// =============================================================================
function Bar({ value, whole, color }: { value: number; whole: number; color: string }) {
  const p = pct(value, whole);
  return (
    <div className="lg-flex lg-items-center lg-gap-3">
      <div className="lg-flex-1 lg-notifications-workspace__bar-box lg-notifications-workspace__div-i20">
        <div className="lg-notifications-workspace__bar-box-2 lg-notifications-workspace__div-i21" style={cssVars({ '--lg-notifications-workspace-i21-width': cssPx(`${p}%`), '--lg-notifications-workspace-i21-background': cssPx(color) })} />
      </div>
      <span className="lg-fs-sm lg-text-muted lg-text-right lg-notifications-workspace__bar-text">{p}%</span>
    </div>
  );
}

function Subscribers() {
  const [data, setData] = useState<{ accounts: number; categories: NotificationCategory[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { notifications.subscribers().then(setData).catch((e: any) => setError(e.message || String(e))); }, []);
  const accounts = data?.accounts || 0;
  return (
    <Panel title="Subscribers" blurb="How many residents would receive a notification on each category and topic today, out of everyone with an app account. This is the number that says whether a topic is worth keeping — and whether a notice about it is worth writing.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-5 lg-wrap">
        <div className="lg-notifications-workspace__subscribers-box lg-notifications-workspace__div-i22">
          <div className="lg-fw-800 lg-text-brand lg-notifications-workspace__subscribers-box-2">{num(accounts)}</div>
          <div className="lg-fs-md lg-text-muted lg-mt-1">Residents with an app account</div>
        </div>
      </div>
      {accounts === 0 && !error && <div className="lg-hint lg-mb-3">Nobody has an app account yet, so every count below is zero — the categories are still set up and ready.</div>}

      {(data?.categories || []).map((c) => (
        <div key={c.id} className="lg-mb-3 lg-notifications-workspace__subscribers-box-3">
          <div className="lg-flex lg-items-center lg-gap-4 lg-notifications-workspace__catalogue-box-2 lg-notifications-workspace__div-i23" style={cssVars({ '--lg-notifications-workspace-i23-border-left': cssPx(`4px solid ${toneColor(c.tone)}`) })}>
            <div className="lg-notifications-workspace__subscribers-box-4 lg-notifications-workspace__div-i24">
              <div className="lg-fs-base lg-fw-700">{c.name}</div>
              <div className="lg-fs-sm lg-text-muted">{defaultEnabledLabel(c.defaultEnabled)}</div>
            </div>
            <div className="lg-fs-lg lg-fw-700 lg-text-right lg-notifications-workspace__messages-head-cell-3">{num(c.subscribers)}</div>
            <div className="lg-flex-1"><Bar value={Number(c.subscribers || 0)} whole={accounts} color={toneColor(c.tone)} /></div>
          </div>
          {(c.topics || []).map((t) => (
            <div key={t.id} className="lg-flex lg-items-center lg-gap-4 lg-notifications-workspace__subscribers-box-5">
              <div className="lg-notifications-workspace__subscribers-box-6 lg-notifications-workspace__div-i25">
                <div className="lg-fs-base">{t.name}</div>
                <div className="lg-fs-sm lg-text-muted">{defaultEnabledLabel(t.defaultEnabled)}</div>
              </div>
              <div className="lg-fs-base lg-fw-600 lg-text-right lg-notifications-workspace__messages-head-cell-3">{num(t.subscribers)}</div>
              {/* A topic's bar is drawn against the same total as its category's,
                  not against the category's own subscribers: the comparison a
                  council needs is "how much of the town is listening", and
                  rebasing each bar would make a tiny topic look popular. */}
              <div className="lg-flex-1"><Bar value={Number(t.subscribers || 0)} whole={accounts} color={toneColor(c.tone)} /></div>
            </div>
          ))}
        </div>
      ))}
      {data && data.categories.length === 0 && <div className="lg-fs-md lg-text-muted">No active categories.</div>}
      {!data && !error && <div className="lg-fs-md lg-text-muted">Loading…</div>}
    </Panel>
  );
}
