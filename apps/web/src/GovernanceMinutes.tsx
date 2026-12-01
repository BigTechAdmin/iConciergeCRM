import { useCallback, useEffect, useState } from 'react';
import { gov, GovAccess } from './api';
import { BRAND_CHIP, INK, MUT, useFlash } from './ui';
import { Drawer } from './Drawer';
import { useDialogForm, RequiredMark } from './Dialog';
import {
  AiDraftBlock, Chip, ConfidentialChip, ConfirmedBadge, DANGER, DANGER_BG, ErrorLine, Fact, NEUTRAL_BG,
  OK, OK_BG, Panel, WARN, WARN_BG, councillorsSaid, errText, fmtDate, fmtDateTime,
} from './GovernanceChrome';
import './styles/screens/batch5.css';

/* ===========================================================================
 * MINUTES, THE AI DRAFT, AND THE ACTIONS ARISING (§8.1, §9).
 *
 * §8.1 is one sentence — "This is a draft only: it never publishes
 * automatically. A governance officer reviews, edits and confirms each item"
 * — and the whole of this screen is built around making that sentence
 * impossible to misread:
 *
 *   * `body` and `aiDraft` are DIFFERENT FIELDS on the server and they are
 *     different regions here. The minute is what a person confirmed; the draft
 *     sits beside it in a fenced, hatched block that says whose words they are.
 *     The draft is never rendered as a fallback for an empty minute — an item
 *     nobody has written yet says so, in words, rather than quietly showing a
 *     machine's suggestion in the place the record goes.
 *
 *   * Confirming is a separate, deliberate act with a person's name attached,
 *     and the confirmed item then carries that name.
 *
 *   * Publishing is refused — by the server, with AI_DRAFT_UNCONFIRMED, and by
 *     this screen before the officer even presses it — while any item still
 *     carries an unconfirmed draft. The count is on screen the whole time.
 *
 * The confidential split runs through here too: MinutesService.get filters
 * confidential items out for an officer without governance.confidential and
 * reports how many it withheld, which this screen states rather than hides.
 * ========================================================================= */

export function MinutesScreen({ meetingId, access, onClose }: { meetingId: string; access: GovAccess; onClose: () => void }) {
  const [meeting, setMeeting] = useState<any>(null);
  const [minutes, setMinutes] = useState<any>(null);
  const [versions, setVersions] = useState<any[]>([]);
  const [transcripts, setTranscripts] = useState<any[]>([]);
  const [actions, setActions] = useState<any[]>([]);
  const [meetings, setMeetings] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  /* The confirmation is the shared one now: one duration for the whole product,
     cleared when the screen unmounts. This screen used to hold its own `msg`
     state and its own timer, which was one of the nine different lengths of
     time the product showed the same kind of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [busy, setBusy] = useState(false);
  const [notStarted, setNotStarted] = useState(false);
  /* Kept apart from `err`, which carries a refused write: these say that part
     of what is on screen could not be read. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [sideErr, setSideErr] = useState<string | null>(null);
  const flash = (t: string) => { setFlash(t); };

  const load = useCallback(async () => {
    setMeeting(await gov.meeting(meetingId));
    /* THE FALLBACK THAT INVITES A WRITE. Every failure of `gov.minutes` used to
       become "no minutes have been started for this meeting", which is an
       invitation to press Pre-populate, and pre-populating over minutes that
       DO exist is the one thing this screen must not offer by accident. Only a
       404 means not started; anything else is said as the failure it is. */
    try { setMinutes(await gov.minutes(meetingId)); setNotStarted(false); setLoadErr(null); }
    catch (e: any) {
      setMinutes(null);
      const missing = e?.status === 404 || /not found|no minutes/i.test(String(e?.message || ''));
      setNotStarted(missing);
      setLoadErr(missing ? null : `The minutes for this meeting could not be read, so nothing below says whether any exist. Do not pre-populate until they load. ${errText(e)}`);
    }
    /* These four were swallowed into empty answers. "No earlier versions", "no
       transcript" and "no actions from this meeting" are all statements about
       the record, and a failed read must not make them. */
    gov.minuteVersions(meetingId).then(setVersions).catch((e) => { setVersions([]); setSideErr(`The earlier versions could not be read, so none are listed. ${errText(e)}`); });
    gov.transcripts(meetingId).then(setTranscripts).catch((e) => { setTranscripts([]); setSideErr(`The transcripts could not be read, so none are listed. ${errText(e)}`); });
    gov.actions({ meetingId }).then(setActions).catch((e) => { setActions([]); setSideErr(`The actions from this meeting could not be read, so none are listed. ${errText(e)}`); });
    gov.meetings().then(setMeetings).catch((e) => setSideErr(`The other meetings could not be loaded, so none can be chosen. ${errText(e)}`));
  }, [meetingId]);
  useEffect(() => { load().catch((e) => setErr(errText(e))); }, [load]);

  const run = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null); setFlash(null);
    try { const r = await fn(); await load(); flash(ok(r)); }
    catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  };

  if (!meeting) return <Drawer page title="Minutes" onClose={onClose} onBack={onClose}><div className="lg-text-muted">{err || 'Loading…'}</div></Drawer>;

  const items: any[] = minutes?.items || [];
  const unconfirmedDrafts = items.filter((i) => i.aiDraft && !i.confirmedAt);
  const unconfirmedItems = items.filter((i) => !i.confirmedAt);
  const published = !!minutes?.publishedAt;
  const pendingAmendments = Number(minutes?.pendingAmendments || 0);
  const confirmed = minutes?.status === 'confirmed';
  const laterMeetings = meetings.filter((m) => m.id !== meetingId && new Date(m.meetingDate) >= new Date(meeting.meetingDate));

  return (
    <Drawer page onClose={onClose} onBack={onClose} title={`Minutes — ${meeting.title}`}>
      {flashRegion}
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      <ErrorLine error={loadErr} onDismiss={() => setLoadErr(null)} />
      <ErrorLine error={sideErr} onDismiss={() => setSideErr(null)} />

      <div className="lg-mb-4 lg-gov-card lg-gov-card--mb14">
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-center lg-mb-3">
          <Chip text={minutes ? String(minutes.status).replace(/_/g, ' ') : 'not started'} fg={confirmed ? OK : INK} bg={confirmed ? OK_BG : BRAND_CHIP} />
          {published && <Chip text={`Published ${fmtDate(minutes.publishedAt)}`} fg={OK} bg={OK_BG} />}
          {confirmed && <Chip text={`Confirmed by the council ${fmtDate(minutes.confirmedAt)}`} fg={OK} bg={OK_BG} />}
          {!!unconfirmedDrafts.length && <Chip text={`${unconfirmedDrafts.length} AI draft${unconfirmedDrafts.length === 1 ? '' : 's'} not confirmed`} fg={WARN} bg={WARN_BG} />}
          {!!minutes?.confidentialItemsHidden && <Chip text={`${minutes.confidentialItemsHidden} confidential item${minutes.confidentialItemsHidden === 1 ? '' : 's'} withheld from you`} fg={DANGER} bg={DANGER_BG} />}
        </div>
        <div className="lg-flex lg-gap-6 lg-wrap">
          <Fact label="Meeting">{fmtDate(meeting.meetingDate)}</Fact>
          <Fact label="Items">{items.length}</Fact>
          <Fact label="Version">{minutes?.versionNo ?? '—'}</Fact>
          <Fact label="Due to be published">{fmtDate(meeting.compliance?.minutesDueBy)}</Fact>
        </div>
      </div>

      {notStarted && (
        <div className="lg-gov-soft-card">
          No minutes have been started for this meeting. Pre-populating builds them from the agenda and the resolutions already captured in the chamber — the mover and seconder, the resolution number, the outcome, the division and the interests declared — so nothing is typed twice.
          {access.meeting && (
            <div className="lg-mt-3">
              <button type="button" className="lg-btn" disabled={busy}
                onClick={() => run(() => gov.prepopulateMinutes(meetingId), (r) => `${r.items} item${r.items === 1 ? '' : 's'} pre-populated from the agenda and the resolutions taken.`)}>
                Pre-populate the minutes
              </button>
            </div>
          )}
        </div>
      )}

      {minutes && (
        <>
          {/* ---- The publishing gate, stated before it is pressed --------- */}
          <Panel title="Publishing" tone="soft">
            {unconfirmedDrafts.length ? (
              <div className="lg-fs-base lg-governance-minutes__minutes-screen-box lg-governance-minutes__div-i1">
                <strong>These minutes cannot be published yet.</strong> {unconfirmedDrafts.length} item{unconfirmedDrafts.length === 1 ? '' : 's'} still carr{unconfirmedDrafts.length === 1 ? 'ies' : 'y'} wording drafted by the language model that no governance officer has confirmed:{' '}
                {unconfirmedDrafts.map((i) => `${i.itemNo || ''} ${i.title}`.trim()).join('; ')}. A draft is never published automatically — read each one and confirm it below.
              </div>
            ) : (
              <div className="lg-fs-base lg-governance-minutes__minutes-screen-box">
                {published
                  ? <>Published as draft minutes on {fmtDate(minutes.publishedAt)}. Every non-confidential resolution went into the public decision register at the same moment.{pendingAmendments > 0 ? <><br /><strong className="lg-governance-minutes__strong-i2">{pendingAmendments} correction{pendingAmendments === 1 ? '' : 's'} recorded since, and not yet public.</strong> The public reads the wording that was published; publish the amended minutes to release the correction{pendingAmendments === 1 ? '' : 's'}.</> : null}</>
                  : <>Nothing here has been published. Publishing releases the public minutes (confidential items excluded by the public views), notifies councillors, queues the capture to the records system and puts every non-confidential resolution into the public decision register.</>}
              </div>
            )}
            <div className="lg-flex lg-gap-2 lg-wrap lg-mt-3">
              {/* NEITHER OF THESE TWO IS A REQUIRED-FIELD GAP, so neither is
                  converted to require(): there is no box to put a cursor in, and
                  the reason is in the visible sentence DIRECTLY ABOVE this row —
                  which names every item still carrying an unconfirmed draft, one
                  by one. `!items.length` is answered by "No items. Pre-populate
                  the minutes from the agenda first" further down. The
                  unconfirmed-draft half is also asserted in db/residentmoduletest
                  ("An AI draft is never rendered as the minute"): §8.1 turns on
                  the officer seeing WHICH items are waiting before they press
                  Publish, rather than meeting AI_DRAFT_UNCONFIRMED after it.
                  See the SAVE_GAP_BUDGET note in db/staffnavtest.js. */}
              {access.publish && !published && (
                <button type="button" className="lg-btn" title="Publishing waits until the minutes have items and every unconfirmed draft above has been confirmed." disabled={busy || !!unconfirmedDrafts.length || !items.length}
                  onClick={() => run(() => gov.publishMinutes(meetingId), (r) => `Draft minutes published: ${r.publicItems} public item${r.publicItems === 1 ? '' : 's'}, ${r.confidentialItems} confidential, ${r.decisionsPublished} decision${r.decisionsPublished === 1 ? '' : 's'} added to the public register. ${councillorsSaid(r)}`)}>
                  Publish the draft minutes
                </button>
              )}
              {/* The only way a correction reaches the public, which is why it
                  is a button and not a side effect of saving one. */}
              {access.publish && published && !confirmed && pendingAmendments > 0 && (
                <button type="button" className="lg-btn" disabled={busy}
                  onClick={() => run(() => gov.publishMinutes(meetingId), (r) => `Amended minutes published: ${r.amendmentsPublished} correction${r.amendmentsPublished === 1 ? '' : 's'} released, each on the record with its reason. ${councillorsSaid(r)}`)}>
                  Publish {pendingAmendments} correction{pendingAmendments === 1 ? '' : 's'}
                </button>
              )}
              <button type="button" className="lg-btn--ghost" onClick={() => window.open(gov.paperUrl(meetingId, 'minutes-print', 'public'), '_blank', 'noopener')}>
                Open the public minutes
              </button>
              {access.confidential && (
                <button type="button" className="lg-btn--ghost lg-governance-minutes__button-i3"
                  onClick={() => window.open(gov.paperUrl(meetingId, 'minutes-print', 'confidential'), '_blank', 'noopener')}>
                  Open the confidential minutes
                </button>
              )}
            </div>
          </Panel>

          {/* ---- Confirmation at the NEXT meeting (§9) -------------------- */}
          {published && !confirmed && access.meeting && (
            <ConfirmPanel meetingId={meetingId} laterMeetings={laterMeetings} busy={busy}
              onConfirm={(atMeetingId) => run(() => gov.confirmMinutes(meetingId, { atMeetingId }), () => 'Minutes confirmed by the council. They are now the confirmed record and cannot be edited.')} />
          )}

          {/* ---- §8.1: the transcript and the drafting seam --------------- */}
          {access.meeting && !confirmed && (
            <TranscriptPanel meetingId={meetingId} transcripts={transcripts} busy={busy}
              onIngest={(text) => run(() => gov.ingestTranscript(meetingId, { text, source: 'pasted' }), (r) => `Transcript filed: ${r.segments} segments, ${r.aligned} aligned to an agenda item and ${r.unaligned} kept unaligned.`)}
              onRequest={() => run(() => gov.requestTranscription(meetingId), (r) => r.message || `Transcription ${r.status}.`)}
              onCollect={(id) => run(() => gov.collectTranscript(id), (r) => r.status === 'aligned' ? `Transcript filed: ${r.segments} segments, ${r.aligned} aligned to an agenda item.` : (r.message || `The transcript is ${r.status}.`))}
              onDraft={() => run(() => gov.aiDraft(meetingId), (r) => r.message)} />
          )}

          {/* ---- The items -------------------------------------------------- */}
          <Panel title={`Minute items (${items.length}${unconfirmedItems.length ? ` — ${unconfirmedItems.length} not confirmed` : ''})`}>
            {!items.length && <div className="lg-fs-md lg-text-muted">No items. Pre-populate the minutes from the agenda first.</div>}
            {items.map((it) => (
              <MinuteItem key={it.id} item={it} editable={access.meeting && !confirmed} published={published} busy={busy}
                onSave={(bodyText, confirmIt, amendmentReason) => run(
                  () => gov.saveMinuteItem(it.id, { body: bodyText, confirm: confirmIt, amendmentReason }),
                  (r) => r?.amended
                    ? `Item ${it.itemNo}: correction ${r.amendmentNo} recorded in your name, with the previous wording kept. It is not public until the amended minutes are published.`
                    : confirmIt ? `Item ${it.itemNo} confirmed in your name.` : `Item ${it.itemNo} saved, still unconfirmed.`)}
                onConfirmDraft={(bodyText) => run(() => gov.confirmAiDraft(it.id, bodyText), () => `Item ${it.itemNo}: the AI draft was reviewed and confirmed by you. It is now the minute.`)} />
            ))}
          </Panel>

          {/* ---- Actions arising (§9) --------------------------------------- */}
          <Panel title={`Actions arising (${actions.length})`}>
            {!actions.length && <div className="lg-fs-md lg-text-muted">No actions have been raised from this meeting yet. Every carried resolution raises one.</div>}
            {actions.map((a) => (
              <div key={a.id} className="lg-flex lg-gap-3 lg-items-start lg-governance-minutes__minutes-screen-box-2">
                <div className="lg-flex-1 lg-governance-minutes__div-i4">
                  <div className="lg-fs-base lg-fw-600">{a.reference} — {a.title}</div>
                  <div className="lg-fs-sm lg-text-muted lg-mt-1">
                    {a.assignedTo}{a.assignedPosition ? `, ${a.assignedPosition}` : ''} · item {a.itemNo} · resolution {a.resolutionNo}
                    {a.dueDate ? ` · due ${fmtDate(a.dueDate)}` : ' · no due date'}
                    {a.links?.length ? ` · linked to ${a.links.map((l: any) => String(l.entityCode).replace(/_/g, ' ')).join(', ')}` : ''}
                  </div>
                </div>
                {a.isOverdue && <Chip text="Overdue" fg={DANGER} bg={DANGER_BG} />}
                {a.isConfidential && <ConfidentialChip small />}
                {access.meeting ? (
                  <select aria-label={`Status of action ${a.reference}`} value={a.status} disabled={busy}
                    className="lg-input lg-mb-0 lg-governance-minutes__minutes-screen-select"
                    onChange={(e) => run(() => gov.updateAction(a.id, { status: e.target.value }), () => `${a.reference} marked ${e.target.value.replace(/_/g, ' ')}.`)}>
                    {['open', 'in_progress', 'completed', 'cancelled'].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
                  </select>
                ) : <Chip text={String(a.status).replace(/_/g, ' ')} fg={MUT} bg={NEUTRAL_BG} />}
              </div>
            ))}
          </Panel>

          {/* ---- Version history -------------------------------------------- */}
          <Panel title={`Version history (${versions.length})`}>
            <ol className="lg-m-0 lg-p-0 lg-governance-minutes__minutes-screen-list">
              {[...versions].reverse().map((v) => (
                <li key={v.versionNo} className="lg-fs-md lg-governance-minutes__minutes-screen-box-2">
                  <Chip text={`v${v.versionNo}`} fg={INK} bg={BRAND_CHIP} /> {v.reason}
                  <span className="lg-text-muted lg-fs-sm"> · {fmtDateTime(v.createdAt)}</span>
                </li>
              ))}
            </ol>
          </Panel>
        </>
      )}
    </Drawer>
  );
}

/**
 * One minute item.
 *
 * THE RECORD AND THE DRAFT ARE TWO DIFFERENT THINGS ON THIS CARD, and the code
 * says so: `item.body` is rendered in the record region and `item.aiDraft` is
 * rendered inside AiDraftBlock. Neither is ever substituted for the other.
 */
function MinuteItem({ item, editable, published, busy, onSave, onConfirmDraft }: {
  item: any; editable: boolean; published: boolean; busy: boolean;
  onSave: (body: string, confirm: boolean, amendmentReason?: string) => void;
  onConfirmDraft: (body?: string) => void;
}) {
  const form = useDialogForm();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.body || '');
  // Once the minutes are published, an edit is a CORRECTION to a public record
  // and the server will not take one without a reason. Asking for it here, next
  // to the wording, is the difference between a considered correction and a
  // refusal the officer has to go back and read.
  const [reason, setReason] = useState('');
  const [draftEdit, setDraftEdit] = useState<string | null>(null);
  useEffect(() => { if (!editing) setText(item.body || ''); }, [item.body, editing]);

  const hasUnconfirmedDraft = !!item.aiDraft && !item.confirmedAt;

  return (
    <section className={`lg-gov-card${hasUnconfirmedDraft ? ' lg-gov-card--warn' : ''}`}>
      <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap lg-mb-2">
        <h3 className="lg-m-0 lg-fs-lg lg-fw-800">{item.itemNo} — {item.title}</h3>
        {item.isConfidential && <ConfidentialChip small />}
        {item.resolutionNo && <Chip text={`Resolution ${item.resolutionNo}`} fg={INK} bg={BRAND_CHIP} />}
        <span className="lg-flex-1"/>
        {item.confirmedAt
          ? <ConfirmedBadge by={item.confirmedByName} at={item.confirmedAt} />
          : <Chip text="Not confirmed" fg={WARN} bg={WARN_BG} title="No governance officer has confirmed this wording yet." />}
      </div>

      {/* ---- The record: what a person confirmed ------------------------ */}
      <div className="lg-fs-xs lg-fw-700 lg-uppercase lg-text-muted lg-mb-1 lg-governance-minutes__minute-item-box">
        The minute {item.source === 'ai_draft' ? '(from a confirmed AI draft)' : item.source === 'resolution' ? '(from the resolution captured in the chamber)' : ''}
      </div>
      {editing ? (
        <>
          <label className="lg-label" htmlFor={`mi-${item.id}`}>Minute wording for item {item.itemNo}</label>
          <textarea id={`mi-${item.id}`} value={text} onChange={(e) => setText(e.target.value)} rows={Math.max(5, Math.min(20, String(text).split('\n').length + 2))}
            className="lg-input lg-governance-minutes__minute-item-textarea"/>
          {/* REQUIRED, BUT ONLY ONCE THE MINUTES ARE PUBLISHED. `require()` is
              called inside this branch on purpose: the hook empties its list on
              every render and reads the calls the JSX actually makes, so the
              reason is a required field exactly when the field is on screen.
              Before publication there is nothing to correct and no reason to
              give. */}
          {published && (
            <>
              <label className="lg-label" htmlFor={form.id('reason')}>Reason for the correction<RequiredMark /></label>
              <input {...form.require('reason', 'Reason for the correction', reason)} value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="What was wrong, and what is being corrected" className="lg-input"/>
              <div className="lg-fs-sm lg-text-muted lg-mb-2 lg-governance-minutes__minute-item-box-2">
                These minutes have been published. The previous wording is kept, the correction is recorded in your name, and the public keeps reading the wording that was published until the amended minutes are published again.
              </div>
            </>
          )}
          {form.banner}
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
            {/* WAS `disabled={busy || !reasonOk}`, where reasonOk folded two
                different things together — "there is no reason" and "the reason
                is under ten characters" — into one dead button that named
                neither. require() answers the first; the ten-character rule is
                the SERVER's (MIN_AMENDMENT_REASON in minutes.service.ts), so it
                is checked on the press and refused in the words the officer needs
                rather than by going grey. */}
            <button {...form.saveButton(() => {
              if (published && reason.trim().length < 10) {
                form.fail('Write a little more about what is being corrected. This becomes part of the record of a minute the public has already read, so "typo" does not explain anything — and nothing was saved.', 'reason');
                document.getElementById(form.id('reason'))?.focus();
                return;
              }
              onSave(text, true, reason.trim()); setEditing(false); setReason('');
            }, { busy })} className="lg-btn">
              {published ? 'Record the correction' : 'Save and confirm it'}
            </button>
            {form.whyDisabled}
            {!published && (
              <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => { onSave(text, false); setEditing(false); }}>Save without confirming</button>
            )}
            <button type="button" className="lg-btn--ghost" onClick={() => { setEditing(false); setText(item.body || ''); setReason(''); }}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <div className={`lg-pre-wrap lg-fs-base lg-governance-minutes__minutes-screen-box ${(item.body) ? 'lg-governance-minutes__div-i5--v1a' : 'lg-governance-minutes__div-i5--v1b'}`}>
            {item.body || 'Nothing has been written for this item yet. Nothing is published until a governance officer writes and confirms it.'}
          </div>
          {item.pendingAmendment && (
            <div className="lg-mt-2 lg-fs-md lg-governance-minutes__minute-item-box-3 lg-governance-minutes__div-i1">
              <strong>Corrected, not yet public.</strong> The public is still reading the wording published on {fmtDate(item.publishedBodyAt)}. Publish the amended minutes to release this correction.
            </div>
          )}
        </>
      )}

      {/* ---- The draft: fenced, and never in the record's place ---------- */}
      {hasUnconfirmedDraft && (
        <AiDraftBlock draft={item.aiDraft} model={item.aiModel} at={item.aiDraftedAt}>
          {editable && (
            <>
              <button type="button" className="lg-btn" disabled={busy}
                aria-label={`Confirm the AI draft for item ${item.itemNo} as the minute`}
                onClick={() => onConfirmDraft(undefined)}>
                I have read this — confirm it as the minute
              </button>
              <button type="button" className="lg-btn--ghost" aria-label={`Edit the AI draft for item ${item.itemNo} before confirming it`}
                onClick={() => setDraftEdit(item.aiDraft)}>Edit it before confirming</button>
            </>
          )}
        </AiDraftBlock>
      )}
      {draftEdit != null && (
        <div className="lg-mt-3">
          <label className="lg-label" htmlFor={`ai-${item.id}`}>Your wording, based on the draft</label>
          <textarea id={`ai-${item.id}`} value={draftEdit} onChange={(e) => setDraftEdit(e.target.value)} rows={6} className="lg-input lg-governance-minutes__minute-item-textarea-2"/>
          <div className="lg-flex lg-gap-2">
            <button type="button" className="lg-btn" disabled={busy} onClick={() => { onConfirmDraft(draftEdit); setDraftEdit(null); }}>Confirm this wording</button>
            <button type="button" className="lg-btn--ghost" onClick={() => setDraftEdit(null)}>Cancel</button>
          </div>
        </div>
      )}

      {editable && !editing && (
        <div className="lg-mt-3 lg-flex lg-gap-2 lg-wrap lg-items-center">
          <button type="button" className="lg-btn--sm" aria-label={`Edit the minute for item ${item.itemNo}`} onClick={() => setEditing(true)}>Edit the minute</button>
          {!item.confirmedAt && <button type="button" className="lg-btn--sm" disabled={busy}
            aria-label={`Confirm the wording of item ${item.itemNo}`}
            onClick={() => onSave(item.body || '', true)}>Confirm this wording</button>}
        </div>
      )}
    </section>
  );
}

function ConfirmPanel({ meetingId, laterMeetings, busy, onConfirm }: {
  meetingId: string; laterMeetings: any[]; busy: boolean; onConfirm: (atMeetingId: string) => void;
}) {
  const form = useDialogForm();
  const [at, setAt] = useState('');
  return (
    <Panel title="Confirmation by the council">
      <div className="lg-fs-base lg-mb-3 lg-governance-minutes__minutes-screen-box">
        Draft minutes are put to the NEXT meeting for confirmation. Recording that here makes them the confirmed record and closes them to editing; the confirmation is itself a version.
      </div>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('atMeetingId')}>Confirmed at<RequiredMark /></label>
      <select {...form.require('atMeetingId', 'Confirmed at', at)} value={at} onChange={(e) => setAt(e.target.value)} className="lg-input lg-governance-minutes__confirm-panel-select">
        <option value="">Choose the meeting that confirmed them…</option>
        {laterMeetings.map((m) => <option key={m.id} value={m.id}>{m.title} — {fmtDate(m.meetingDate)}</option>)}
      </select>
      {/* WAS `disabled={busy || !at}`. Confirming minutes closes them to editing
          for good, and the one control that knew what it was waiting for was the
          one control nobody could interrogate. */}
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap">
        <button {...form.saveButton(() => onConfirm(at), { busy })} className="lg-btn">Record the confirmation</button>
        {form.whyDisabled}
      </div>
    </Panel>
  );
}

/**
 * §8.1's transcript. The seam is stated rather than hidden: this install has no
 * speech-to-text provider, so "Ask the provider" says so out loud and files a
 * transcript row in `awaiting_provider` where somebody can see it, and the door
 * that actually works on an offline council PC — paste the chamber's transcript
 * — is the one presented first.
 */
function TranscriptPanel({ meetingId, transcripts, busy, onIngest, onRequest, onCollect, onDraft }: {
  meetingId: string; transcripts: any[]; busy: boolean;
  onIngest: (text: string) => void; onRequest: () => void; onCollect: (id: string) => void; onDraft: () => void;
}) {
  const form = useDialogForm();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const aligned = transcripts.filter((t) => t.status === 'aligned');
  return (
    <Panel title="Transcript and AI drafting" right={<button type="button" className="lg-btn--sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? 'Close' : 'Add a transcript'}</button>}>
      {!transcripts.length && <div className="lg-fs-md lg-text-muted">No transcript has been filed for this meeting.</div>}
      {transcripts.map((t) => (
        <div key={t.id} className="lg-fs-md lg-governance-minutes__minutes-screen-box-2">
          <Chip text={String(t.status).replace(/_/g, ' ')} fg={t.status === 'aligned' ? OK : WARN} bg={t.status === 'aligned' ? OK_BG : WARN_BG} />{' '}
          {t.source}{t.provider ? ` · ${t.provider}` : ''} · {t.segments} segments · {fmtDateTime(t.createdAt)}
          {t.statusDetail && <div className="lg-fs-sm lg-text-muted lg-mt-1">{t.statusDetail}</div>}
          {t.status === 'transcribing' && <button type="button" className="lg-btn--sm lg-mt-1" title={busy ? 'Working.' : undefined} disabled={busy === true} onClick={() => onCollect(t.id)}>Check whether it is ready</button>}
        </div>
      ))}
      {open && (
        <div className="lg-mt-3">
          <label className="lg-label" htmlFor={form.id('text')}>Paste the transcript<RequiredMark /></label>
          <textarea {...form.require('text', 'Paste the transcript', text)} value={text} onChange={(e) => setText(e.target.value)} rows={8} className="lg-input lg-governance-minutes__minute-item-textarea-2"
            placeholder={'Mark each item with its number at the start of a line — [8.1] or ITEM 8.1 — and the segments are filed against that agenda item.\n\n[8.1]\nThe General Manager: The report is before you…'} />
          {form.banner}
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
            {/* WAS `disabled={busy || !text.trim()}`, on a textarea eight rows
                tall whose emptiness is not always obvious on a laptop screen. */}
            <button {...form.saveButton(() => { onIngest(text); setText(''); setOpen(false); }, { busy })} className="lg-btn">File this transcript</button>
            {form.whyDisabled}
            <button type="button" className="lg-btn--ghost" disabled={busy} onClick={onRequest}>Ask the transcription provider</button>
          </div>
          <div className="lg-hint lg-mt-2">
            With the Meeting speech to text connection switched on (Administration, Integrations), the recording saved on the meeting is sent to the council's Australian-hosted service and the transcript appears here, aligned to the agenda, when it is ready. Without it, asking records the request and says so plainly rather than appearing to work.
          </div>
        </div>
      )}
      <div className="lg-mt-3 lg-flex lg-gap-2 lg-wrap lg-items-center">
        {/* NOT a required-field gap: `!aligned.length` is not a box anybody can
            fill in, and the sentence directly above it — "No transcript has been
            filed for this meeting" — is the answer. The model has nothing to
            draft from until a transcript is filed and aligned to the agenda. See
            the SAVE_GAP_BUDGET note in db/staffnavtest.js. */}
        <button type="button" className="lg-btn--ghost" title="No transcript has been filed and aligned to the agenda yet, so there is nothing to draft from." disabled={busy || !aligned.length} onClick={onDraft}>Draft the minute wording from the transcript</button>
        <span className="lg-fs-md lg-text-muted lg-governance-minutes__span-i7">
          The model drafts wording for the resolved items only, and never touches the resolution or the vote — those were captured live and are the record. Nothing it writes is published until a governance officer confirms it, item by item.
        </span>
      </div>
    </Panel>
  );
}
