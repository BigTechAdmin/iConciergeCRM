import { ReactNode } from 'react';
import { BRAND, BRAND_CHIP, BRAND_EDGE, BRAND_WASH, INK, MUT, BD, fmtDate, fmtDateTime, fmtMoneyRounded, StatusChip as KitChip, statusTone, type StatusTone, cssVars, cssPx } from './ui';
import './styles/screens/batch3.css';

/* ===========================================================================
 * The governance module's shared vocabulary.
 *
 * Four screens (report editor, agenda compiler, running sheet, minutes) all
 * have to say the same four things, and they are the four things this module
 * gets wrong most expensively if they are said differently in two places:
 *
 *   1. WHERE A REPORT IS. §3.4 is the claim that separates this product from
 *      Infocouncil — "a status a report author can check themselves rather
 *      than chasing people" — so the workflow state is drawn as a rail, in one
 *      component, and the register, the editor and the agenda compiler all
 *      draw the same one. A stage rendered as a different word on a different
 *      screen is a status nobody trusts.
 *
 *   2. WHAT IS CONFIDENTIAL, AND WHAT THAT MEANS FOR THE PUBLIC PAPER. Not a
 *      lock icon. The chip says the ground it is closed under, and the panel
 *      beside it says in words what will and will not be published, because
 *      "confidential" on its own is exactly the thing a governance officer at
 *      9pm has to be sure about.
 *
 *   3. WHAT AN AI DRAFT IS. §8.1: a draft never publishes. So a drafted item
 *      and a confirmed item are not the same card with a different tint — the
 *      draft is fenced inside a hatched block that says whose words they are
 *      and that nobody has confirmed them, and the confirmed record carries a
 *      person's name. See AiDraftBlock.
 *
 *   4. THE CUT-OFF. §6.3's deadline is shown wherever a report or an agenda is
 *      being worked on, before the refusal, not as an error afterwards.
 *
 * COLOUR. Every brand-derived value here is a token (BRAND / BRAND_WASH /
 * BRAND_TINT / BRAND_CHIP / BRAND_EDGE) so a council that configures navy gets
 * navy. The danger / warning / success colours below are deliberately NOT
 * brand-derived: "this is late", "this is confidential" and "this is confirmed"
 * must mean the same thing on every council's install, and a council whose
 * brand happens to be red must not end up with a warning strip that reads as
 * decoration.
 * ========================================================================= */

export const DANGER = 'var(--lg-red-600-6)';
export const DANGER_BG = 'var(--lg-danger-wash)';
export const WARN = 'var(--lg-warning-text)';
export const WARN_BG = 'var(--lg-orange-50)';
export const OK = 'var(--lg-green-750-6)';
export const OK_BG = 'var(--lg-grey-50-5)';
export const NEUTRAL_BG = 'var(--lg-grey-50-3)';

/* DATES AND MONEY ARE THE PRODUCT'S, NOT THIS MODULE'S.
 *
 * These were this module's own formatters, and two of them were wrong in a way
 * that only shows on somebody else's machine. `new Date('2026-09-26')` is
 * parsed as UTC midnight, and rendering that through a locale formatter in a
 * timezone BEHIND UTC prints the day before. A meeting date is the field that
 * decides whether a report made the business paper, and it was being drawn by
 * a function that could move it a day. The shared fmtDate does string
 * arithmetic on the ISO date instead, so nothing can move it.
 *
 * They stay exported under these names because four screens in this module
 * import them from here; they are now the product's single set of helpers
 * rather than a fifth date format. `money` keeps its whole-dollar rounding: a
 * delegation limit and a report's financial impact are stated in dollars. */
export { fmtDate, fmtDateTime };
export const money = fmtMoneyRounded;

/** Time of day on its own. There is no shared helper for a bare clock time:
 *  this is the minute a meeting opened or an item was reached, printed beside
 *  a date that is already on the screen. */
export const fmtTime = (v: any) => (v ? new Date(v).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' }) : '');

/** "3 days", "14 hours", "just now" — how long something has been sitting. */
export function ageOf(from: any): string {
  if (!from) return '';
  const ms = Date.now() - new Date(from).getTime();
  if (ms < 0) return 'just now';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return mins <= 1 ? 'just now' : `${mins} minutes`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
  return `${Math.floor(hours / 24)} days`;
}

export const card: any = { background: 'var(--lg-white)', border: `1px solid ${BD}`, borderRadius: 10, padding: 16, marginBottom: 16 };
export const softCard: any = { background: BRAND_WASH, border: `1px solid ${BRAND_EDGE}`, borderRadius: 10, padding: 14, marginBottom: 14 };

export function Panel({ title, right, children, tone }: { title: ReactNode; right?: ReactNode; children: ReactNode; tone?: 'plain' | 'soft' }) {
  return (
    <section className={`${((tone === 'soft')) ? 'lg-governance-chrome__section-i5--v1a' : 'lg-governance-chrome__section-i5--v1b'}`}>
      <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-mb-3">
        <h2 className="lg-m-0 lg-fs-md lg-fw-700 lg-uppercase lg-text-muted lg-governance-chrome__panel-heading">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

/** A small labelled fact. Used everywhere a screen states a date, a person or a
 *  delegation, so those never turn into unlabelled runs of text. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="lg-governance-chrome__div-i1">
      <div className="lg-fs-xs lg-fw-700 lg-uppercase lg-text-muted lg-governance-chrome__panel-heading">{label}</div>
      <div className="lg-fs-base lg-text-ink lg-mt-1">{children}</div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * `Chip` and `StatusChip` BELOW ARE NOW THE KIT'S CHIP, UNDER THESE NAMES.
 *
 * They were private builders: radius 11 rather than 20, and their own
 * DANGER / WARN / OK pairs, which were a tenth red, a tenth amber and a fourth
 * green on top of the nine of each the rest of the product had. Four screens in
 * this module import them from here by name, so the names stay and the
 * implementation moved: one shape, six meanings, one colour per meaning.
 *
 * `fg`/`bg` is still the signature `Chip` had, because that is what those four
 * screens pass. Only `fg` is read — it is the meaning's colour — and the fill is
 * derived from it by chipColors() exactly as every other chip's is, which is
 * also what makes the contrast guarantee hold for a chip this module draws.
 * ------------------------------------------------------------------------- */
export function Chip({ text, fg, bg, title }: { text: ReactNode; fg: string; bg: string; title?: string }) {
  void bg;                                   // derived from `fg`, see above
  return <KitChip label={text} color={fg} title={title} />;
}

// ---------------------------------------------------------------------------
//  1. The workflow state (§3.4)
// ---------------------------------------------------------------------------
/** The rail, in the words §3.4 uses. `match` maps the server's status onto it. */
export const WORKFLOW_STAGES: Array<{ key: string; label: string; match: string[] }> = [
  { key: 'drafting', label: 'Drafting', match: ['draft', 'changes_requested'] },
  { key: 'contributor', label: 'With contributor', match: [] },
  { key: 'reviewer', label: 'With reviewer', match: ['in_review'] },
  { key: 'authoriser', label: 'With authoriser', match: ['awaiting_authorisation'] },
  { key: 'approved', label: 'Approved', match: ['authorised'] },
  { key: 'agenda', label: 'On agenda', match: ['ready_for_agenda', 'on_agenda'] },
  { key: 'resolved', label: 'Resolved', match: ['resolved'] },
];

/** Which rail stage a report is at. "With contributor" is not a server status —
 *  it is the drafting stage with somebody else invited into it — so it is
 *  derived here rather than invented in the database. */
export function stageOf(status: string, hasContributors = false): number {
  if (status === 'draft' && hasContributors) return 1;
  const i = WORKFLOW_STAGES.findIndex((s) => s.match.includes(status));
  return i < 0 ? 0 : i;
}

export const STATUS_LABEL: Record<string, string> = {
  draft: 'Drafting', changes_requested: 'Changes requested', in_review: 'With reviewer',
  awaiting_authorisation: 'With authoriser', authorised: 'Approved', ready_for_agenda: 'Ready for agenda',
  on_agenda: 'On agenda', resolved: 'Resolved', withdrawn: 'Withdrawn', lapsed: 'Lapsed',
};

/* The four words statusTone cannot be asked to know, because they mean something
 * particular HERE: `changes_requested` is a refusal to a report author and reads
 * as one; `authorised` and `resolved` are this module's two "done"; and
 * `awaiting_authorisation` is a wait, not a warning. Everything else — draft,
 * withdrawn, lapsed, on_agenda, ready_for_agenda — statusTone already has. */
const GOV_TONE: Record<string, StatusTone> = {
  changes_requested: 'bad', authorised: 'good', resolved: 'good',
  in_review: 'waiting', awaiting_authorisation: 'waiting',
};
export function StatusChip({ status }: { status: string }) {
  const label = STATUS_LABEL[status] || String(status || '').replace(/_/g, ' ');
  return <KitChip status={status} label={label} tone={GOV_TONE[status] || statusTone(status)} />;
}

/**
 * The rail. An ordered list, because that is what it is — and `aria-current`
 * marks the stage the report is actually at, so the answer to "where is my
 * report?" is available to a screen reader in the same one glance a sighted
 * author gets it in.
 */
export function WorkflowRail({ status, hasContributors, compact }: { status: string; hasContributors?: boolean; compact?: boolean }) {
  const at = stageOf(status, hasContributors);
  const off = status === 'withdrawn' || status === 'lapsed';
  return (
    <ol aria-label="Report workflow" className="lg-flex lg-wrap lg-m-0 lg-p-0 lg-gap-1 lg-items-stretch lg-governance-chrome__workflow-rail-list">
      {WORKFLOW_STAGES.map((s, i) => {
        const done = !off && i < at;
        const now = !off && i === at;
        return (
          <li key={s.key} aria-current={now ? 'step' : undefined}
            className={`lg-text-center lg-governance-chrome__workflow-rail-item lg-governance-chrome__li-i2 ${(compact) ? 'lg-governance-chrome__li-i2--v1a' : 'lg-governance-chrome__li-i2--v1b'} ${(now) ? 'lg-governance-chrome__li-i2--v2a' : 'lg-governance-chrome__li-i2--v2b'} ${(off) ? 'lg-governance-chrome__li-i2--v3a' : 'lg-governance-chrome__li-i2--v3b'}`} style={cssVars({ '--lg-governance-chrome-i2-background': cssPx(now ? BRAND : done ? BRAND_CHIP : NEUTRAL_BG), '--lg-governance-chrome-i2-color': cssPx(now ? 'var(--lg-white)' : done ? INK : MUT), '--lg-governance-chrome-i2-border': cssPx(`1px solid ${now ? BRAND : done ? BRAND_EDGE : 'var(--lg-grey-100-2)'}`) })}>
            <span aria-hidden="true" className="lg-mr-1">{done ? '✓' : now ? '●' : '○'}</span>{s.label}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * WHO IS SITTING ON THIS REPORT, AND SINCE WHEN.
 *
 * The single sentence §3.4 promises and none of the incumbents show. It is
 * assembled from the approval rows: the first pending step of the current
 * round, the requirement it names (a manager, a position authorised to sign
 * reports, a delegation big enough for this report's dollars) and the moment it
 * became that person's turn — the previous step's decision, or the submission.
 */
export function WaitingOn({ report }: { report: any }) {
  const approvals: any[] = report?.approvals || [];
  const round = Math.max(0, ...approvals.map((a) => Number(a.round) || 0));
  const inRound = approvals.filter((a) => Number(a.round) === round).sort((a, b) => a.stepNo - b.stepNo);
  const pending = inRound.find((a) => a.status === 'pending');
  if (!pending) return null;
  const earlier = inRound.filter((a) => a.stepNo < pending.stepNo && a.decidedAt);
  const since = earlier.length ? earlier[earlier.length - 1].decidedAt : report.submittedAt;
  const need: string[] = [];
  if (pending.positionTitle) need.push(pending.positionTitle);
  else {
    if (pending.requiresManager) need.push('a manager on the organisation chart');
    if (pending.requiresReportAuthoriser) need.push('a position authorised to sign reports');
    if (pending.minPurchaseLimit) need.push(`a delegation of at least ${money(pending.minPurchaseLimit)}`);
  }
  return (
    <div className="lg-mb-3 lg-flex lg-gap-4 lg-wrap lg-items-baseline lg-governance-chrome__waiting-on-soft-card">
      <strong className="lg-fs-base">Waiting on {pending.name}</strong>
      <span className="lg-fs-md lg-text-ink">
        {need.length ? `Needs ${need.join(', and ')}.` : 'Awaiting a decision.'}
        {since ? ` It has been there for ${ageOf(since)} — since ${fmtDateTime(since)}.` : ''}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  2. Confidentiality — the sharpest edge in the module
// ---------------------------------------------------------------------------
export function ConfidentialChip({ ground, small }: { ground?: string | null; small?: boolean }) {
  return <Chip text={small ? 'Confidential' : `Confidential${ground ? ` — ${ground}` : ''}`} fg={DANGER} bg={DANGER_BG}
    title="Closed session. This item is excluded from the public business paper and the public minutes." />;
}

/**
 * What will, and will not, be published — stated in words rather than implied
 * by a red chip. §6.4's split is produced by the server from SQL views; this is
 * the officer's-eye account of what that split is about to do to THIS document.
 */
export function PublicationEffect({ isConfidential, ground, reason }: { isConfidential: boolean; ground?: string | null; reason?: string | null }) {
  return (
    <div className={`lg-fs-md lg-governance-chrome__publication-effect-box lg-governance-chrome__div-i3 ${(isConfidential) ? 'lg-governance-chrome__div-i3--v1a' : 'lg-governance-chrome__div-i3--v1b'}`} style={cssVars({ '--lg-governance-chrome-i3-border': cssPx(`1px solid ${isConfidential ? 'var(--lg-red-150)' : BRAND_EDGE}`) })}>
      <strong className={`lg-block lg-mb-1 ${(isConfidential) ? 'lg-governance-chrome__strong-i4--v1a' : 'lg-governance-chrome__strong-i4--v1b'}`}>
        {isConfidential ? 'This will NOT appear in the public papers' : 'This will be published in full'}
      </strong>
      {isConfidential ? (
        <>
          The report and its recommendation go in the confidential business paper only, under {ground || 'the ground recorded below'}.
          The public agenda shows that the meeting will resolve to close to the public, and nothing else about it.
          Any resolution taken on it stays out of the public decision register.
          {reason ? <div className="lg-mt-2 lg-text-muted">Recorded reason: {reason}</div> : null}
        </>
      ) : (
        <>The whole report, its attachments and any resolution taken on it are published with the business paper and the minutes, and the resolution enters the public decision register when the minutes are published.</>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
//  3. The AI draft (§8.1) — a draft must never look like the record
// ---------------------------------------------------------------------------
export const AI_DRAFT_NOTICE = 'Drafted by the council’s language model from the meeting transcript. Not confirmed, and not published.';

export function AiDraftBadge() {
  return <Chip text="AI DRAFT — NOT CONFIRMED" fg={WARN} bg={WARN_BG} title={AI_DRAFT_NOTICE} />;
}

export function ConfirmedBadge({ by, at }: { by?: string | null; at?: any }) {
  return <Chip text={`Confirmed${by ? ` by ${by}` : ''}${at ? ` · ${fmtDate(at)}` : ''}`} fg={OK} bg={OK_BG} />;
}

/**
 * The fence around an unconfirmed AI draft.
 *
 * Every element of this is deliberate, because §8.1 turns on a governance
 * officer never mistaking one for the other at a glance: the draft sits on its
 * own hatched, amber-edged surface, it is announced as a supplementary region
 * with its own heading, it carries the badge and the sentence saying who wrote
 * it, and it is drawn BESIDE the confirmed wording rather than in the place
 * where the confirmed wording goes. It is never a fallback for an empty body —
 * the record is what a person confirmed, and where nobody has confirmed
 * anything the record is empty and says so.
 */
export function AiDraftBlock({ draft, model, at, children }: { draft: string; model?: string | null; at?: any; children?: ReactNode }) {
  return (
    <section aria-label="Unconfirmed AI draft"
      className="lg-mt-3 lg-governance-chrome__ai-draft-block-section">
      <div className="lg-flex lg-items-center lg-gap-3 lg-wrap lg-mb-2">
        <AiDraftBadge />
        <span className="lg-fs-sm lg-fw-600 lg-text-warning">{AI_DRAFT_NOTICE}</span>
      </div>
      <div className="lg-pre-wrap lg-fs-base lg-text-ink lg-p-3 lg-governance-chrome__ai-draft-block-panel">{draft}</div>
      <div className="lg-fs-sm lg-text-muted lg-mt-2">
        {model ? `Model: ${model}. ` : ''}{at ? `Drafted ${fmtDateTime(at)}. ` : ''}
        A governance officer has to read this and confirm it before it can become the minute.
      </div>
      {children ? <div className="lg-mt-3 lg-flex lg-gap-2 lg-wrap">{children}</div> : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
//  4. The statutory cut-off (§3.7, §6.3)
// ---------------------------------------------------------------------------
/**
 * The business-paper deadline, shown while there is still time to do something
 * about it. The refusal is the server's and it is absolute; this is the part
 * that stops it being a surprise.
 */
export function CutoffStrip({ cutoffAt, meetingTitle, hasException }: { cutoffAt?: string | null; meetingTitle?: string | null; hasException?: boolean }) {
  if (!cutoffAt) {
    return (
      <div className="lg-text-muted lg-governance-chrome__cutoff-strip-strip">
        No business-paper cut-off is recorded for this meeting, so nothing here is late — and nothing is protected either.
      </div>
    );
  }
  const passed = Date.now() > new Date(cutoffAt).getTime();
  if (hasException) {
    return (
      <div className="lg-governance-chrome__cutoff-strip-strip-2">
        <strong>On the agenda under a signed late-item exception.</strong> The business paper for {meetingTitle || 'this meeting'} closed at {fmtDateTime(cutoffAt)}. The exception, its reason and who signed it are on the record.
      </div>
    );
  }
  return passed ? (
    <div className="lg-governance-chrome__cutoff-strip-strip-3">
      <strong>The business paper has closed.</strong> {meetingTitle ? `${meetingTitle} ` : ''}closed at {fmtDateTime(cutoffAt)}. This report cannot go on the agenda without a late-item exception signed by the General Manager or their delegate — which is a logged act, not an override.
    </div>
  ) : (
    <div className="lg-text-ink lg-governance-chrome__cutoff-strip-strip-4">
      <strong>Business paper closes {fmtDateTime(cutoffAt)}</strong> — {ageOf(new Date(Date.now() - (new Date(cutoffAt).getTime() - Date.now())))} from now{meetingTitle ? ` for ${meetingTitle}` : ''}. After that a late-item exception is the only way on.
    </div>
  );
}


/** A quiet, consistent error line. Every governance screen shows the server's
 *  own message: those messages carry the statutory reason (no quorum, unconfirmed
 *  drafts, a lapsed lock) and a paraphrase would lose it. */
export function ErrorLine({ error, onDismiss }: { error: string | null; onDismiss?: () => void }) {
  if (!error) return null;
  return (
    <div className="lg-err lg-flex lg-justify-between lg-gap-3 lg-items-start" role="alert">
      <span className="lg-pre-wrap">{error}</span>
      {onDismiss && <button type="button" onClick={onDismiss} aria-label="Dismiss this message" className="lg-pointer lg-fw-700 lg-governance-chrome__error-line-btn">×</button>}
    </div>
  );
}

/* `Banner` WAS HERE, AND IT WAS THE DEFECT IT LOOKED LIKE THE ANSWER TO.
 *
 * It read `if (!text) return null;` — so the live region and the words inside it
 * entered the accessibility tree in the SAME commit, and a region inserted
 * together with its content has nothing to announce a change against. On several
 * screen-reader and browser pairings that is silence. Both screens that drew it,
 * the reports register and the report editor, also cleared their own message on
 * their own timer, one after seven seconds and one after six, which were two of
 * the nine durations this product used for the same kind of sentence.
 *
 * Both use `useFlash()` from ui.ts now, whose two regions are unconditional and
 * whose MESSAGE is the conditional part. Nothing imports this any more, so it is
 * gone rather than left standing as a second way of doing it. `Chip` and
 * `StatusChip` above are kept under their names because four screens in this
 * module call them by those names, and that is the test for keeping an adapter.
 *
 * `ErrorLine` above is a different shape and stays: it is a refusal with a
 * dismiss control in it, and the screens that draw it render it unconditionally. */

/* ---------------------------------------------------------------------------
 * WHICH COMMITTEE A MEETING IS A MEETING OF, and when the question applies.
 *
 * The rule belongs to the meeting TYPE's category and is enforced twice on the
 * server — by MeetingService.assertCommitteeFits so an officer gets a sentence,
 * and by a trigger in migration 0269 so a seed or a data fix cannot walk round
 * it. This is the same rule as an AFFORDANCE, so the officer meets it while
 * filling the form in rather than as a refusal they have to decode:
 *
 *   'committee'      MUST have one. Without it every serving councillor would be
 *                    entitled to read the meeting's closed-session papers, which
 *                    is the defect committee membership exists to fix. Required
 *                    field, marked as one.
 *   'extraordinary'  MAY have one, deliberately, because an extraordinary
 *                    meeting OF a committee is a real thing councils hold.
 *                    Offered, optional, with the consequence of leaving it empty
 *                    stated.
 *   'ordinary'       MUST NOT have one: a meeting of the whole council. The
 *   'workshop'       picker is not offered at all, and anything already chosen is
 *                    dropped when the type changes, so the form cannot post a
 *                    committee the server would refuse.
 * ------------------------------------------------------------------------- */
/** How a category answers "does this meeting belong to a committee?". Lives in
 *  the module's shared chrome because BOTH the form that creates a meeting and the
 *  meeting's own screen ask it, and two copies of it could disagree about whether
 *  an officer is even offered the question. */
export const committeeFit = (category?: string | null): 'required' | 'optional' | 'never' =>
  (category === 'committee' ? 'required' : category === 'extraordinary' ? 'optional' : 'never');


/**
 * WHAT A PUBLICATION ACTUALLY DID, including the half that used to be silent.
 *
 * The response carries three counts about councillors and this screen reported
 * one of them. `councillorsNotEntitled` is the councillors who were NOT told,
 * because they are not members of the committee whose meeting this is — not a
 * failure, and the single most useful number on the whole response: a wrong
 * membership shows up here, at publication, instead of arriving days later as a
 * phone call from a councillor who cannot open a paper. `councillorsUnreachable`
 * IS a failure (no email address, a bounced channel) and was silent too.
 *
 * The not-entitled clause is written only when there is one, so an ordinary
 * meeting of the whole council — where nobody is ever out of it — does not carry
 * a nought that means nothing.
 *
 * ---- AND THE FOURTH THING IT NOW SAYS: A COMMITTEE MOVE ---------------------
 *
 * Re-pointing a published meeting at a different committee is the same event as a
 * publication happening to two sets of councillors at once, and the fan-out that
 * tells them goes through the same consent-checked path. So it is reported by the
 * same builder rather than by a second sentence written next to the drawer that
 * does it: `committeeMoved` carries gainedNotified, lostNotified and unreachable,
 * and one officer reading one sentence should not have to learn two shapes of it.
 *
 * TWO THINGS ARE DELIBERATELY NOT SAID, because they would be false:
 *
 *   • "3 of 4 were told" is NOT available. `gainedAccess` / `lostAccess` are the
 *     COMMITTEE SIZES, counted over property.committee_member before the write,
 *     while gainedNotified / lostNotified come from the diff of
 *     property.gov_may_read_pack across the change — which excludes a councillor
 *     who was already entitled and INCLUDES the Mayor arriving or leaving ex
 *     officio, who is in no membership row at all. They are not two ends of one
 *     ratio and are never printed as one.
 *
 *   • `unreachable` is a SINGLE figure spanning both directions, so it is stated
 *     on its own rather than split between the two clauses.
 *
 * WHAT `unreachable` MEANS, IN WORDS, because the number on its own is just
 * alarming: a councillor with no customer record and a councillor who has
 * switched this kind of notice off are reported under the same name, on purpose.
 * NotificationsService.notifyCustomer returns not-sent for both, and a
 * councillor is a resident who may turn a notification category off. The officer
 * does not need to know which it was, because the next step is the same either
 * way — ring them — and that is what the sentence says.
 */
export function councillorsSaid(r: any): string {
  const said: string[] = [];
  /* Both publish responses ALWAYS carry councillorsNotified (PublishingService),
     so its presence is what distinguishes a publication from a committee move
     rather than a count of nought being treated as "no publication". */
  if (r?.councillorsNotified !== undefined) {
    const n = Number(r?.councillorsNotified || 0);
    const ne = Number(r?.councillorsNotEntitled || 0);
    const un = Number(r?.councillorsUnreachable || 0);
    const parts = [`${n} councillor${n === 1 ? '' : 's'} notified`];
    if (ne) parts.push(`${ne} not entitled (not ${ne === 1 ? 'a member' : 'members'} of this committee, so not told)`);
    if (un) parts.push(`${un} unreachable — no way to reach them was on file`);
    said.push(parts.join(', ') + '.');
  }
  const moved = r?.committeeMoved;
  if (moved) {
    if (moved.recorded === false) {
      /* Nought with recorded:false beside it is the meeting whose agenda is not
         published yet. Nobody held its closed-session papers, so nobody had
         anything to be told, and printing three noughts would read as a fan-out
         that failed. */
      said.push('Its agenda is not published yet, so nobody held its closed-session papers and nobody had to be told.');
    } else {
      const gained = Number(moved.gainedNotified || 0);
      const lost = Number(moved.lostNotified || 0);
      const un = Number(moved.unreachable || 0);
      const parts: string[] = [];
      if (gained) parts.push(`${gained} councillor${gained === 1 ? '' : 's'} gained the closed-session papers and ${gained === 1 ? 'was' : 'were'} told`);
      if (lost) parts.push(`${lost} lost them and ${lost === 1 ? 'was' : 'were'} told`);
      said.push(parts.length
        ? parts.join(', ') + '.'
        : 'Nobody gained or lost the closed-session papers, so nobody was told.');
      if (un) {
        said.push(`${un} could not be reached: either no way to reach them is on file, or they have switched this kind of `
          + 'notice off. Both count the same here, because the next step is the same either way — ring them and say the '
          + 'papers have moved.');
      }
    }
  }
  return said.join(' ');
}
/** Pull the server's message off a thrown error, keeping the code where the
 *  screen needs to branch on it (LATE_ITEM_EXCEPTION_REQUIRED, NO_QUORUM,
 *  AI_DRAFT_UNCONFIRMED, STALE_SECTION). */
export function errText(e: any): string {
  const m = e?.body?.message ?? e?.message ?? String(e);
  return Array.isArray(m) ? m.join(' ') : String(m);
}
export function errCode(e: any): string | null {
  return e?.body?.code || e?.code || null;
}
