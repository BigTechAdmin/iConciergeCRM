import { useCallback, useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { gov, GovAccess } from './api';
import { BRAND, BRAND_CHIP, BRAND_EDGE, INK, MUT, BD, useFlash, StatusChip as KitChip, type StatusTone, cssVars, cssPx } from './ui';
import { Drawer } from './Drawer';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import {
  Chip, ConfidentialChip, DANGER, DANGER_BG, ErrorLine, Fact, NEUTRAL_BG, OK, OK_BG,
  Panel, StatusChip, WARN, WARN_BG, committeeFit, councillorsSaid, errCode, errText, fmtDate, fmtDateTime, fmtTime,
} from './GovernanceChrome';
import './styles/screens/batch1.css';

/* ===========================================================================
 * THE MEETING — compiling the agenda (§7) and running the meeting (§8).
 *
 * Two screens with one thing in common and one thing utterly different.
 *
 * In common: BOTH of them have to be honest about the confidential split. The
 * agenda compiler states, before anything is published, how many items are
 * going out and how many are not; the running sheet marks a closed-session item
 * on the row itself. Neither of them decides that for itself — an officer
 * without governance.confidential is handed the item with `restricted` set and
 * no summary by MeetingService.itemsFor, and that is what gets rendered.
 *
 * Utterly different: WHO IS HOLDING THE MOUSE. The agenda compiler is used at a
 * desk, days ahead, by somebody who can read. The running sheet is used in the
 * chamber, live, by a governance officer with the chair leaning over their
 * shoulder and a councillor mid-sentence — so it is one page with no
 * navigation, the current item is the biggest thing on the screen, every target
 * is a real button rather than a link, and the two numbers that decide whether
 * a resolution is valid at all (who is in the chamber, and how many are
 * required) are on screen at all times rather than one click away.
 * ========================================================================= */

/* WHERE AN AGENDA ITEM IS. "Current" is the item the meeting is ON, which is the
 * only one of the six that is not a status in any other module's sense, and it
 * was the one reversed-out brand fill in the product. The fg/bg pairs are gone:
 * six meanings, six tones. */
const ITEM_STATUS: Array<{ key: string; label: string; tone: StatusTone }> = [
  { key: 'not_reached', label: 'Not reached', tone: 'neutral' },
  { key: 'current', label: 'Current', tone: 'progress' },
  { key: 'resolved', label: 'Resolved', tone: 'good' },
  { key: 'noted', label: 'Noted', tone: 'good' },
  { key: 'deferred', label: 'Deferred', tone: 'warning' },
  { key: 'withdrawn', label: 'Withdrawn', tone: 'neutral' },
];
const statusMeta = (k: string) => ITEM_STATUS.find((s) => s.key === k) || ITEM_STATUS[0];

/**
 * The heading over each block of the agenda.
 *
 * The order of business is a council's own: `property.agenda_section` is
 * configurable per meeting type, and its `label` is the wording that council
 * adopted. GET /api/governance/running-order publishes those labels, and this
 * screen already loads them (`order`) in order to show the ordering rule — so
 * the heading is taken from there, and NOT from a list written down here.
 *
 * It WAS a list written down here, and it was already wrong on the data we
 * ship: the seeded `opening` section is "Opening of Meeting and Acknowledgement
 * of Country" and `apologies` is "Apologies and Applications for Leave of
 * Absence", while this file said "Opening" and "Apologies". The printed business
 * paper takes its headings from the database (publishing.service.ts), so the
 * screen and the paper disagreed on every agenda — and a council that renamed a
 * section, or added one of its own, saw our wording rather than theirs.
 *
 * The fallback is only for a code with no section row at all, which is a data
 * problem rather than a naming choice.
 */
const sectionLabel = (order: any[], code: string): string =>
  order.find((o) => o.code === code)?.label
  || String(code).replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());

// ===========================================================================
//  AGENDA COMPILATION (§7)
// ===========================================================================
export function AgendaCompiler({ meetingId, access, onClose, onOpenReport, onRunMeeting, onOpenMinutes }: {
  meetingId: string; access: GovAccess; onClose: () => void;
  onOpenReport?: (id: string) => void; onRunMeeting?: (id: string) => void; onOpenMinutes?: (id: string) => void;
}) {
  const confirm = useConfirm();
  const [m, setM] = useState<any>(null);
  const [order, setOrder] = useState<any[]>([]);
  const [exceptions, setExceptions] = useState<any[]>([]);
  const [publications, setPublications] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 7-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [pickingCommittee, setPickingCommittee] = useState(false);
  const flash = (t: string) => { setFlash(t); };

  const load = useCallback(async () => {
    const meeting = await gov.meeting(meetingId);
    setM(meeting);
    /* Each of these ended in an empty array, and each empty array is a claim
       about the council's governance rather than about the load: no running
       order means the agenda's sections vanish, no late exceptions means an
       item added after the deadline shows no authority for it, and no
       publications means the agenda reads as never published. */
    gov.runningOrder(meeting.meetingTypeId).then(setOrder).catch((e) => { setOrder([]); setErr(`The running order for this meeting type could not be loaded, so the agenda's sections are not shown. ${errText(e)}`); });
    gov.lateExceptions(meetingId).then(setExceptions).catch((e) => { setExceptions([]); setErr(`The late-item exceptions could not be loaded, so none are offered when adding an item after the deadline. ${errText(e)}`); });
    gov.publications(meetingId).then(setPublications).catch((e) => { setPublications([]); setErr(`The publication history could not be loaded, so this meeting may read as never published when it has been. ${errText(e)}`); });
  }, [meetingId]);
  useEffect(() => { load().catch((e) => setErr(errText(e))); }, [load]);

  const run = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null); setFlash(null);
    try { const r = await fn(); await load(); flash(ok(r)); }
    catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  };

  if (!m) return <Drawer page title="Meeting" onClose={onClose} onBack={onClose}><div className="lg-text-muted">{err || 'Loading…'}</div></Drawer>;

  const items = (m.items || []).filter((i: any) => i.status !== 'withdrawn');
  const withdrawn = (m.items || []).filter((i: any) => i.status === 'withdrawn');
  const confidential = items.filter((i: any) => i.isConfidential);
  const publicItems = items.length - confidential.length;
  const ready = (m.readyReports || []).filter((r: any) => r.status !== 'on_agenda');
  const bySection = groupBySection(items, order);
  /* WHICH BODY IS MEETING, and who its closed session therefore reaches. The
     server answers both: `committeeName` is the body, and
     `committeeMayorExOfficio` says whether the Mayor is entitled to this
     committee's pack without being appointed to it. `committeeFit` is the same
     rule the new-meeting form uses, so an officer is offered the question here on
     exactly the meetings it applies to. */
  const fit = committeeFit(m.category);
  const needsCommittee = fit === 'required' && !m.committeeId;

  /** Swap one item with its neighbour and send the section's whole order. The
   *  server renumbers; after publication it keeps the numbers and moves only the
   *  order, which is what "taken out of order" means on the night. */
  const moveWithinSection = async (group: any[], idx: number, dir: -1 | 1) => {
    const next = [...group];
    const [moved] = next.splice(idx, 1);
    next.splice(idx + dir, 0, moved);
    let reason: string | undefined;
    if (m.agendaPublishedAt) {
      /* The ten-character rule was enforced by silently returning: type "ok"
         into a browser prompt and the running order simply did not change, with
         nothing said. On a published agenda that is a statutory record, and the
         officer is entitled to be told why their answer was not accepted. */
      const answer = await confirm.ask({
        title: 'Why is the running order changing?',
        consequence: 'This agenda has already been published, so the change is recorded against it and the reason is part of the public record. '
          + 'For example: "Taken out of order on the chair\u2019s ruling so the applicant could be heard first."',
        confirmLabel: 'Change the running order',
        reason: {
          label: 'Reason', placeholder: 'Taken out of order on the chair\u2019s ruling…',
          requiredMessage: 'A reason is required. The agenda is published, so this becomes part of the public record of the meeting.',
          validate: (x) => (x.trim().length >= 10 ? null : 'Write a little more — this is read by anybody looking at the meeting record, so "ok" does not explain anything.'),
        },
      });
      if (answer === null) return;
      reason = answer;
    }
    run(() => gov.reorderAgenda(meetingId, { order: next.map((x: any) => ({ itemId: x.id })), reason }),
      (r) => r.republished
        ? `Running order changed and recorded against the published agenda. Item numbers are unchanged; ${r.moved} item${r.moved === 1 ? '' : 's'} moved.`
        : `Running order updated — ${r.items} item${r.items === 1 ? '' : 's'} renumbered.`);
  };

  return (
    <Drawer page onClose={onClose} onBack={onClose} title={`${m.reference} — ${m.title}`}>
      {flashRegion}
      <ErrorLine error={err} onDismiss={() => setErr(null)} />

      <div className="lg-mb-4 lg-p-4 lg-governance-meeting__box-bg-white-bordered">
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-center lg-mb-3">
          <Chip text={String(m.status).replace(/_/g, ' ')} fg={INK} bg={BRAND_CHIP} />
          <Chip text={m.meetingTypeName} fg={MUT} bg={NEUTRAL_BG} />
          {/* WHICH BODY IS MEETING, first, beside the stage. It is what decides
              who may read the closed session, and until committees existed this
              product could not say it at all. */}
          {m.committeeName && <Chip text={m.committeeName} fg={INK} bg={BRAND_CHIP} />}
          {m.agendaPublishedAt && <Chip text={`Agenda published ${fmtDate(m.agendaPublishedAt)}`} fg={OK} bg={OK_BG} />}
          {m.minutesPublishedAt && <Chip text={`Minutes published ${fmtDate(m.minutesPublishedAt)}`} fg={OK} bg={OK_BG} />}
        </div>
        <div className="lg-flex lg-gap-6 lg-wrap">
          <Fact label="Date">{fmtDate(m.meetingDate)}, {m.startTime}</Fact>
          <Fact label="Where">{m.location || '—'}</Fact>
          <Fact label="Chair">{m.chairName || '—'}</Fact>
          <Fact label="Quorum">{m.quorumRequired} councillors</Fact>
          <Fact label="Body meeting">{m.committeeName || 'The whole council'}</Fact>
          <Fact label="Notice due">{fmtDate(m.compliance?.noticeDueBy)}{m.compliance?.noticeGivenAt ? ` · given ${fmtDate(m.compliance.noticeGivenAt)}` : ' · not given'}</Fact>
        </div>
        {/* WHO THE CLOSED SESSION OF THIS MEETING REACHES, in a sentence, on the
            meeting rather than on the committee. An officer standing here is
            about to publish, and "which councillors" is the question the
            publication answers whether or not anybody asked it. */}
        <div className="lg-fs-md lg-text-muted lg-mt-3 lg-governance-meeting__box-lh1_55">
          {m.committeeName
            ? <>This is a meeting of the <b>{m.committeeName}</b>. Only that committee's members may read its
              confidential papers{m.committeeMayorExOfficio ? ', and the Mayor, who is an ex officio member of it' : '. The Mayor is not an ex officio member of it, so she reads them only if she is appointed to the committee'}.
              Every other serving councillor is shown this meeting with its public agenda and a sentence saying they are
              not a member. The Deputy Mayor is not ex officio anywhere.</>
            : fit === 'never'
              ? <>This is a meeting of the <b>whole council</b>, so every serving councillor may read its confidential papers.</>
              : <>This meeting does not say which committee it is a meeting of, so <b>every serving councillor</b> may read
                its confidential papers.</>}
          {needsCommittee && (
            <div className="lg-fw-600 lg-mt-1 lg-governance-meeting__box-red-600-6">
              A committee meeting has to say which committee it is a meeting of. Until it does, its closed session is open
              to the whole chamber.
            </div>
          )}
        </div>
        {access.edit && fit !== 'never' && !m.minutesPublishedAt && (
          <div className="lg-mt-3">
            {/* THE SERVER ASKS FOR governance.confidential ON THIS, and it said so
                only after the officer had filled the drawer in and pressed Save:
                committeeMoveGate refuses the change outright without it, because
                which committee a meeting belongs to decides who may read its
                closed session exactly as committee membership does. So the
                explanation goes where the control was, which is the pattern the
                committee membership surface already uses. */}
            {access.confidential ? (
              <button type="button" className="lg-btn--sm" disabled={busy} onClick={() => setPickingCommittee(true)}>
                {m.committeeId ? 'Change which committee this is a meeting of' : 'Say which committee this is a meeting of'}
              </button>
            ) : (
              <Lead tone="plain" className="lg-governance-meeting__lead-i1">
                You can see which committee this is a meeting of and cannot change it. That choice decides who may read this
                meeting's confidential papers, so it needs the <b>governance.confidential</b> permission as well as
                governance.edit: you should not be able to hand out access to papers you are not allowed to read yourself.
              </Lead>
            )}
          </div>
        )}
      </div>

      {/* ---- Compliance, stated as the ruleset states it ------------------- */}
      <Panel title={`Compliance — ${m.compliance?.jurisdiction || ''}`} tone="soft">
        <div className="lg-fs-md lg-governance-meeting__box-lh1_6">
          {m.compliance?.legislation}
          <ul className="lg-pl-5 lg-governance-meeting__list-spaced">
            <li>
              Notice: {m.compliance?.noticeDaysRequired} {m.compliance?.noticeBasis} days, due by {fmtDate(m.compliance?.noticeDueBy)}.{' '}
              {m.compliance?.noticeGivenAt
                ? <>Given {fmtDate(m.compliance.noticeGivenAt)} — {m.compliance.businessDaysNoticeGiven} business days, {m.compliance.noticeSatisfied ? 'which satisfies the Act' : <strong className="lg-governance-meeting__box-red-600-6">which is short of the Act</strong>}.</>
                : <strong className="lg-text-warning">Not yet given.</strong>}
            </li>
            <li>Business paper closes {fmtDateTime(m.compliance?.businessPaperCutoffAt)}{m.compliance?.cutoffPassed ? ' — closed' : ''}.</li>
            <li>Quorum: {m.compliance?.quorumRequired} ({String(m.compliance?.quorumBasis || '').replace(/_/g, ' ')} of the councillors holding office).</li>
            <li>Minutes due to be published by {fmtDate(m.compliance?.minutesDueBy)}.</li>
          </ul>
        </div>
        {!m.compliance?.noticeGivenAt && access.meeting && (
          <button type="button" className="lg-btn--sm lg-mt-3" disabled={busy} onClick={() => run(() => gov.giveNotice(meetingId), () => 'Notice of the meeting recorded as given today.')}>Record that notice has been given</button>
        )}
      </Panel>

      {/* ---- What is available to put on it ------------------------------- */}
      <Panel title={`Authorised reports waiting for this agenda (${ready.length})`}>
        {!ready.length && <div className="lg-fs-md lg-text-muted">Every authorised report tagged for this meeting is already on the agenda.</div>}
        {ready.map((r: any) => (
          <div key={r.id} className="lg-flex lg-gap-3 lg-items-baseline lg-governance-meeting__box-rule-bottom-padded">
            <button type="button" className="lg-flex-1 lg-p-0 lg-text-brand lg-pointer lg-text-left lg-governance-meeting__btn-bg-none-borderless" onClick={() => onOpenReport?.(r.id)}>{r.reference} — {r.title}</button>
            {r.isConfidential && <ConfidentialChip small />}
            <StatusChip status={r.status} />
            <span className="lg-fs-sm lg-text-muted">{r.directorate}</span>
          </div>
        ))}
        {access.meeting && (
          <div className="lg-mt-3 lg-flex lg-gap-2 lg-wrap lg-items-center">
            <button type="button" className="lg-btn" disabled={busy}
              onClick={() => run(() => gov.compile(meetingId), (r) => `Business paper compiled: ${r.reportsPulled} report${r.reportsPulled === 1 ? '' : 's'} pulled in, ${r.items} item${r.items === 1 ? '' : 's'} numbered in the council's running order.`)}>
              Compile the business paper
            </button>
            <span className="lg-fs-md lg-text-muted">
              Pulls in every report that has cleared the cut-off gate, applies your council's order of business and numbers the whole agenda. Safe to run again.
            </span>
          </div>
        )}
      </Panel>

      {/* ---- The agenda itself -------------------------------------------- */}
      <Panel title={`The agenda (${items.length} item${items.length === 1 ? '' : 's'})`}
        right={access.meeting ? <button type="button" className="lg-btn--sm" onClick={() => setAdding(true)}>Add an item</button> : undefined}>
        {!items.length && <div className="lg-fs-md lg-text-muted">Nothing on the agenda yet. Compile it, or add a mayoral minute or notice of motion by hand.</div>}
        {bySection.map(([code, group]) => (
          <div key={code} className="lg-mb-4">
            <div className="lg-fs-sm lg-fw-700 lg-uppercase lg-text-muted lg-governance-meeting__box-tracked-padded">
              {sectionLabel(order, code)}
              {orderRule(order, code) ? <span className="lg-fw-400 lg-governance-meeting__text-tracked-none"> — ordered by {orderRule(order, code)}</span> : null}
            </div>
            {group.map((it: any, idx: number) => (
              <div key={it.id} className="lg-flex lg-gap-3 lg-items-start lg-governance-meeting__box-rule-bottom-padded">
                <span className="lg-fw-800 lg-fs-base lg-governance-meeting__span-i2">{it.itemNo}</span>
                <div className="lg-flex-1 lg-governance-meeting__div-i3">
                  <div className="lg-fs-base lg-fw-600">{it.title}</div>
                  <div className="lg-fs-sm lg-text-muted lg-mt-1">
                    {it.reportReference ? `${it.reportReference} · ` : ''}{it.department ? `${it.department} · ` : ''}
                    {it.addedByName ? `added by ${it.addedByName} ${fmtDate(it.addedAt)}` : ''}
                    {it.movedByName ? ` · moved by ${it.movedByName}` : ''}
                  </div>
                  {it.restricted && <div className="lg-fs-sm lg-mt-1 lg-governance-meeting__box-red-600-6">{it.restricted}</div>}
                  {!it.restricted && it.summary && <div className="lg-fs-md lg-mt-1">{it.summary}</div>}
                </div>
                {it.isLateItem && <Chip text="Late item" fg={WARN} bg={WARN_BG} />}
                {it.isConfidential && <ConfidentialChip ground={it.closureGroundCode} />}
                <ItemStatusChip status={it.status} />
                {access.meeting && it.reportId && onOpenReport && (
                  <button type="button" className="lg-btn--sm" onClick={() => onOpenReport(it.reportId)}>Open report</button>
                )}
                {/* THE RUNNING ORDER (§7). Arranging a draft agenda is
                    housekeeping; moving an item on a PUBLISHED one changes a
                    document the council has given notice of, so the server asks
                    for a reason and records the change — this only asks for it
                    up front rather than after the refusal. Item numbers do not
                    move once the agenda is out; the order does. */}
                {access.meeting && !m.minutesPublishedAt && group.length > 1 && (
                  <span className="lg-flex lg-gap-1">
                    <button type="button" className="lg-btn--sm" disabled={busy || idx === 0}
                      aria-label={`Move item ${it.itemNo} earlier in the running order`}
                      onClick={() => moveWithinSection(group, idx, -1)}>↑</button>
                    <button type="button" className="lg-btn--sm" disabled={busy || idx === group.length - 1}
                      aria-label={`Move item ${it.itemNo} later in the running order`}
                      onClick={() => moveWithinSection(group, idx, 1)}>↓</button>
                  </span>
                )}
                {access.meeting && !m.minutesPublishedAt && (
                  <button type="button" className="lg-btn--sm" disabled={busy}
                    aria-label={`Withdraw item ${it.itemNo} from the agenda`}
                    onClick={async () => {
                      const reason = await confirm.ask({
                        title: `Withdraw item ${it.itemNo} from the agenda?`,
                        consequence: 'The item comes off the agenda and the reason is recorded against the meeting, so the record shows what was withdrawn and why.',
                        confirmLabel: 'Withdraw the item', danger: true,
                        reason: {
                          label: 'Why is it coming off?',
                          requiredMessage: 'A reason is required. An item that disappears from an agenda with nothing beside it is the thing this register exists to prevent.',
                        },
                      });
                      if (reason === null) return;
                      run(() => gov.removeItem(it.id, reason), () => `Item ${it.itemNo} withdrawn from the agenda.`);
                    }}>Withdraw</button>
                )}
              </div>
            ))}
          </div>
        ))}
        {!!withdrawn.length && (
          <div className="lg-fs-md lg-text-muted lg-mt-2">
            Withdrawn from this agenda: {withdrawn.map((w: any) => w.title).join('; ')}.
          </div>
        )}
      </Panel>

      {/* ---- The split, stated before anything is published ---------------- */}
      <Panel title="What the public will get" tone="soft">
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3">
          <Fact label="In the public paper">{publicItems} item{publicItems === 1 ? '' : 's'}</Fact>
          <Fact label="Closed session">{confidential.length} item{confidential.length === 1 ? '' : 's'}</Fact>
          <Fact label="Late items">{items.filter((i: any) => i.isLateItem).length}</Fact>
        </div>
        <div className="lg-fs-md lg-governance-meeting__box-lh1_55">
          {confidential.length
            ? <>The {confidential.length} confidential item{confidential.length === 1 ? '' : 's'} {confidential.length === 1 ? 'is' : 'are'} excluded from the public business paper and the public minutes by the SQL views the public endpoints read — they are not filtered out of the response, they are not in the source it is built from. The public agenda shows only that the council will resolve to close the meeting, and the ground.</>
            : <>Nothing on this agenda is confidential, so the public paper and the councillors' paper are the same document.</>}
        </div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-mt-3">
          <button type="button" className="lg-btn--ghost" onClick={() => window.open(gov.paperUrl(meetingId, 'business-paper', 'public'), '_blank', 'noopener')}>
            Open the public business paper
          </button>
          {access.confidential && (
            <button type="button" className="lg-btn--ghost lg-governance-meeting__btn-red-600-6-border-color"
              onClick={() => window.open(gov.paperUrl(meetingId, 'business-paper', 'confidential'), '_blank', 'noopener')}>
              Open the confidential paper (councillors only)
            </button>
          )}
          {/* NOT a required-field gap, so it is not converted to require():
              `!items.length` is not a box anybody can fill in, and the reason is
              already on the screen — the item count is in the Facts two lines
              above, and the agenda panel says "Nothing on the agenda yet.
              Compile it". See the SAVE_GAP_BUDGET note in db/staffnavtest.js. */}
          {access.publish && !m.agendaPublishedAt && (
            <button type="button" className="lg-btn" title="Nothing is on the agenda yet, so compile it first." disabled={busy || !items.length}
              onClick={() => run(() => gov.publishAgenda(meetingId), publishedAgendaSaid)}>
              Publish the agenda
            </button>
          )}
        </div>
        {/* THE CONSEQUENCE OF PUBLISHING, BEFORE IT IS PRESSED. Publishing a
            committee agenda notifies a specific set of councillors and not the
            others, and the number that comes back afterwards is only useful to
            somebody who knew what to expect. */}
        {access.publish && !m.agendaPublishedAt && m.committeeName && !!confidential.length && (
          <Lead tone="plain" className="lg-governance-meeting__lead-i4">
            Publishing tells the members of the {m.committeeName} that the closed-session paper is ready, and tells
            nobody else. The councillors who are not members are reported back as <b>not entitled</b>, which is not a
            failure: it is the number to check against the committee's membership. If it is not the number you expect,
            the membership is wrong — open <b>Committees</b> and look at it before a councillor rings to say they cannot
            see a paper.
          </Lead>
        )}
        {!!publications.length && (
          <div className="lg-fs-sm lg-text-muted lg-mt-3">
            Published: {publications.map((p: any) => `${p.artefact.replace(/_/g, ' ')} (${p.visibility}, ${p.itemCount} items, ${fmtDate(p.publishedAt)})`).join('; ')}.
          </div>
        )}
      </Panel>

      {!!exceptions.length && (
        <Panel title={`Late-item exceptions (${exceptions.length})`}>
          {exceptions.map((x: any) => (
            <div key={x.id} className="lg-governance-meeting__box-rule-bottom-padded">
              <div className="lg-fs-base lg-fw-600">{x.reportReference ? `${x.reportReference} — ${x.reportTitle}` : String(x.kind).replace(/_/g, ' ')}</div>
              <div className="lg-fs-sm lg-text-muted">Signed by {x.approvedByName} ({x.approverTitle}) {fmtDateTime(x.approvedAt)}; the paper had closed at {fmtDateTime(x.cutoffAt)}.</div>
              <div className="lg-fs-md lg-mt-1">{x.reason}</div>
            </div>
          ))}
        </Panel>
      )}

      <div className="lg-flex lg-gap-2 lg-wrap lg-mb-6">
        {access.meeting && onRunMeeting && <button type="button" className="lg-btn" onClick={() => onRunMeeting(meetingId)}>Open the running sheet</button>}
        {access.meeting && onOpenMinutes && <button type="button" className="lg-btn--ghost" onClick={() => onOpenMinutes(meetingId)}>Minutes and actions</button>}
      </div>

      {adding && <AddItemDrawer meetingId={meetingId} access={access} exceptions={exceptions}
        /* `await load()` had no catch, so a reload that failed after a
           successful add threw away the confirmation as well: the item was on
           the agenda and the screen said nothing at all. */
        onClose={() => setAdding(false)} onAdded={async () => { setAdding(false); try { await load(); } catch (e: any) { setErr(`The item was added, but this meeting could not be re-read, so the agenda below is from before it. ${errText(e)}`); } flash('Item added to the agenda, logged with your name and the time.'); }} />}
      {pickingCommittee && (
        <MeetingCommitteeDrawer meeting={m} fit={fit} onClose={() => setPickingCommittee(false)}
          onSaved={async (msg) => {
            setPickingCommittee(false);
            try { await load(); } catch (e: any) { setErr(`The committee was changed, but this meeting could not be re-read, so what is shown is from before it. ${errText(e)}`); }
            flash(msg);
          }} />
      )}
      {confirm.node}
    </Drawer>
  );
}

const publishedAgendaSaid = (r: any) =>
  `Agenda published: ${r.publishedItems} public item${r.publishedItems === 1 ? '' : 's'}, ${r.confidentialItems} confidential. `
  + `${councillorsSaid(r)} ${r.recordsCaptureQueued} record${r.recordsCaptureQueued === 1 ? '' : 's'} queued for capture.`;

/**
 * WHICH COMMITTEE THIS MEETING IS A MEETING OF — changed on the meeting itself.
 *
 * Moving a meeting between committees MOVES THE ENTITLEMENT to its closed session
 * with it, from the next read, which is why this is a deliberate act with the
 * consequence written next to it rather than a field in a list of fields. The
 * rule about which meetings may have one is `committeeFit` in GovernanceChrome,
 * the same rule the new-meeting form applies, so an officer is never offered the
 * question on a meeting of the whole council.
 *
 * A committee meeting cannot be left without one: the server refuses it, and the
 * refusal is the right answer — without a committee every serving councillor is
 * entitled to the papers. So on a `required` meeting the field is a required
 * field, marked as one, and the empty option is not offered.
 *
 * ---- THE TWO THINGS THE SERVER ASKS FOR, AND THIS FORM DID NOT OFFER --------
 * Both of them made the move unreachable from this drawer in exactly the cases
 * that matter, so the officer met a refusal with nowhere to answer it:
 *
 *   A REASON, on a meeting whose agenda is PUBLISHED. committeeMoveGate refuses
 *   the change with COMMITTEE_MOVE_REASON_REQUIRED until it has at least ten
 *   characters, and writes what it is given to the meeting's publication history
 *   as an amendment where the governance team can read it. That is the only path
 *   on which the councillors who gain and lose the papers are TOLD, so without
 *   this box the whole fan-out was a thing the product could not reach.
 *
 *   AN ACKNOWLEDGEMENT, on CLEARING a committee. A meeting with no committee is a
 *   meeting of the whole council, which the entitlement rule reads as "every
 *   serving councillor", so the server refuses it once with
 *   COMMITTEE_CLEARED_UNACKNOWLEDGED and its count of who would gain the papers.
 *   The checkbox is that refusal met before it happens; it is offered only where
 *   the choice would actually clear one, because an acknowledgement on a form
 *   where nothing is being cleared is a tick people learn to give.
 */
function MeetingCommitteeDrawer({ meeting, fit, onClose, onSaved }: {
  meeting: any; fit: 'required' | 'optional' | 'never'; onClose: () => void; onSaved: (msg: string) => void;
}) {
  const form = useDialogForm();
  const [committees, setCommittees] = useState<any[]>([]);
  const [committeeId, setCommitteeId] = useState(meeting.committeeId || '');
  const [reason, setReason] = useState('');
  const [ackWholeCouncil, setAckWholeCouncil] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /* Swallowed, this read leaves the picker empty, which on the screen that has to
     say which committee a meeting belongs to reads as a council with no
     committees at all. */
  useEffect(() => {
    gov.committees().then(setCommittees).catch((e) => { setCommittees([]); setErr(`The committees could not be loaded, so none can be chosen. ${errText(e)}`); });
  }, []);
  const chosen = committees.find((c) => c.id === committeeId) || null;
  /* The gate only runs on an actual CHANGE, so the reason and the acknowledgement
     are only asked for on one. Re-saving the committee a meeting already has is
     not a move and must not demand either. */
  const changing = (committeeId || null) !== (meeting.committeeId || null);
  const clearing = changing && !committeeId && !!meeting.committeeId;
  const reasonWanted = changing && !!meeting.agendaPublishedAt;

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      /* THE RESPONSE WAS THROWN AWAY, AND IT CARRIES THE HALF THE OFFICER NEEDS.
         `committeeMoved` says how many councillors gained the closed-session
         papers and were told, how many lost them and were told, and how many could
         not be reached — which is the officer's next phone call. It is reported
         through `councillorsSaid`, the one builder the agenda publish and both
         minutes publishes already use, rather than a second sentence written here:
         nobody should have to learn two shapes of the same fact. */
      const r = await gov.updateMeeting(meeting.id, {
        committeeId: committeeId || null,
        /* Sent only where the server asks for it, so an unpublished meeting's
           committee is still the ordinary edit it has always been. */
        ...(changing && meeting.agendaPublishedAt ? { reason: reason.trim() } : {}),
        ...(clearing ? { acknowledgeWholeCouncil: ackWholeCouncil } : {}),
      });
      const whoWasTold = r?.committeeMoved ? ` ${councillorsSaid(r)}` : '';
      onSaved((chosen
        ? `This is now a meeting of the ${chosen.name}. Only that committee's members${chosen.mayorExOfficio ? ', and the Mayor,' : ''} may read its confidential papers, from the next read.`
        : 'This is now a meeting of the whole council, so every serving councillor may read its confidential papers.')
        + whoWasTold);
    } catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer title="Which committee is this a meeting of?" onClose={onClose} width={600}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(save, { busy })} className="lg-btn">Save the committee</button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {form.banner}
      {form.requiredLegend}
      <Lead tone="plain" className="lg-gov-soft-card lg-gov-soft-card--lead">
        This decides <b>who may read the closed session of this meeting</b>. Named as a committee's, only that
        committee's members may, plus the Mayor where she is an ex officio member of it; every other serving councillor
        sees the meeting with its public agenda and a sentence saying they are not a member. It takes effect on the next
        read, so it moves the entitlement to a pack that may already be published.
      </Lead>
      {fit === 'required' ? (
        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('committeeId')}>Which committee<RequiredMark /></label>
          <select {...form.require('committeeId', 'Which committee', committeeId)} value={committeeId}
            onChange={(e) => setCommitteeId(e.target.value)} className="lg-input">
            <option value="">Choose the committee…</option>
            {committees.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <div className="lg-hint">
            A meeting of this kind is a meeting of a committee, so it has to name one. Without a committee, every serving
            councillor would be entitled to read its closed-session papers.
          </div>
        </div>
      ) : (
        <div className="lg-field">
          <label className="lg-label" htmlFor="mc-cttee">Which committee, if this is a meeting of one</label>
          <select id="mc-cttee" value={committeeId} onChange={(e) => setCommitteeId(e.target.value)} className="lg-input">
            <option value="">The whole council</option>
            {committees.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <div className="lg-hint">
            An extraordinary meeting can be either, which is why this is a choice: an extraordinary meeting OF a
            committee is a real thing councils hold.
          </div>
        </div>
      )}
      {chosen && (
        <div className="lg-fs-md lg-text-muted lg-governance-meeting__box-lh1_55">
          {chosen.currentMembers} councillor{chosen.currentMembers === 1 ? '' : 's'} are appointed to the {chosen.name}
          {chosen.mayorExOfficio ? ', and the Mayor is an ex officio member of it' : ', and the Mayor is not an ex officio member of it'}.
          Its membership is maintained under <b>Council Meetings → Committees</b>.
        </div>
      )}

      {/* ---- Clearing it is a move to the WHOLE COUNCIL, acknowledged ------- */}
      {clearing && (
        <div className="lg-mt-4 lg-p-4 lg-mb-4 lg-governance-meeting__box-bg-white-bordered-2">
          <strong className="lg-governance-meeting__box-red-600-6">This would make it a meeting of the whole council</strong>
          <p className="lg-fs-md lg-governance-meeting__box-lh1_55">
            A meeting with no committee is a meeting of the whole council, and that is what the entitlement rule reads as
            every serving councillor. Its closed-session papers would go from the members of the committee it belongs to
            now to the entire chamber. The server refuses this once and asks you to confirm it, so confirm it here.
          </p>
          {/* A REQUIRED FIELD, through the same hook as any other, so the Save
              button stays enabled, names this as what is still needed and puts the
              cursor in it. An unticked box that silently does nothing is how an
              officer comes to believe the screen is broken. */}
          <label htmlFor={form.id('ackWholeCouncil')} className="lg-fs-md lg-flex lg-gap-2 lg-items-start">
            <input type="checkbox" {...form.require('ackWholeCouncil', 'The whole-council acknowledgement', ackWholeCouncil || '')}
              checked={ackWholeCouncil} onChange={(e) => setAckWholeCouncil(e.target.checked)} />
            <span>This really is a meeting of the whole council, and every serving councillor may read its closed session.<RequiredMark /></span>
          </label>
        </div>
      )}

      {/* ---- The agenda is out, so the move needs a reason on the record ---- */}
      {reasonWanted && (
        <div className="lg-mt-4 lg-p-4 lg-mb-4 lg-governance-meeting__box-bg-white-bordered-3">
          <strong className="lg-text-warning">The agenda for this meeting has been published</strong>
          <p className="lg-fs-md lg-governance-meeting__box-lh1_55">
            Its committee is already deciding who may read its closed session, so moving it takes those papers off one set
            of councillors and hands them to another. Both sets are told, through the council's ordinary notifications, and
            the reason you write here is filed in this meeting's publication history where the governance team can read it.
          </p>
          <label className="lg-label" htmlFor={form.id('reason')}>Why this meeting is moving<RequiredMark /></label>
          <textarea {...form.require('reason', 'Why this meeting is moving', reason)} value={reason}
            onChange={(e) => setReason(e.target.value)} rows={3} className="lg-input lg-governance-meeting__textarea-inherit-font"
            placeholder="Council resolved that the drainage business belongs to the Works committee…" />
          <div className="lg-hint">
            Write a sentence. The server refuses anything shorter than ten characters, for the same reason a re-issued
            running order does: this is read by whoever asks afterwards who was entitled to these papers and when.
          </div>
        </div>
      )}
    </Drawer>
  );
}

const ItemStatusChip = ({ status }: { status: string }) => { const m = statusMeta(status); return <KitChip label={m.label} tone={m.tone} />; };
const orderRule = (order: any[], code: string) => {
  const rule = order.find((o) => o.code === code)?.ordersBy;
  return rule === 'department' ? 'department order on the organisation chart' : rule === 'report_number' ? 'report number' : null;
};
function groupBySection(items: any[], order: any[]): Array<[string, any[]]> {
  const seq = order.map((o) => o.code);
  const map = new Map<string, any[]>();
  for (const it of items) {
    const arr = map.get(it.sectionCode) || [];
    arr.push(it); map.set(it.sectionCode, arr);
  }
  return [...map.entries()].sort((a, b) => {
    const ai = seq.indexOf(a[0]), bi = seq.indexOf(b[0]);
    return (ai < 0 ? 900 : ai) - (bi < 0 ? 900 : bi);
  });
}

// ---------------------------------------------------------------------------
//  Adding a mayoral minute / notice of motion / question / late item
// ---------------------------------------------------------------------------
function AddItemDrawer({ meetingId, access, exceptions, onClose, onAdded }: {
  meetingId: string; access: GovAccess; exceptions: any[]; onClose: () => void; onAdded: () => void;
}) {
  const itemForm = useDialogForm();
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [section, setSection] = useState('notice_of_motion');
  const [movedBy, setMovedBy] = useState('');
  const [isConf, setIsConf] = useState(false);
  const [ground, setGround] = useState('');
  const [councillors, setCouncillors] = useState<any[]>([]);
  const [grounds, setGrounds] = useState<any[]>([]);
  const [lateNeeded, setLateNeeded] = useState<string | null>(null);
  const [lateReason, setLateReason] = useState('');
  const [exceptionId, setExceptionId] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /* Both swallowed. An empty councillor list leaves the "moved by" picker
     blank, and an empty grounds list means an item cannot be marked
     confidential against the section of the Act that closes it, which is the
     thing the minutes have to record. */
  useEffect(() => {
    gov.councillors().then(setCouncillors).catch((e) => setErr(`The councillors could not be loaded, so no mover can be chosen. ${errText(e)}`));
    gov.closureGrounds().then(setGrounds).catch((e) => setErr(`The grounds for closing a meeting could not be loaded, so a confidential item cannot be given the ground that closes it. ${errText(e)}`));
  }, []);

  const add = async (useException?: string) => {
    setBusy(true); setErr(null);
    try {
      await gov.addItem(meetingId, {
        title: title.trim(), summary: summary.trim() || undefined, sectionCode: section,
        movedByCouncillorId: movedBy || undefined, isConfidential: isConf,
        closureGroundId: isConf ? ground : undefined,
        lateExceptionId: useException || exceptionId || undefined,
      });
      onAdded();
    } catch (e: any) {
      if (errCode(e) === 'LATE_ITEM_EXCEPTION_REQUIRED') setLateNeeded(errText(e));
      setErr(errText(e));
    } finally { setBusy(false); }
  };

  const signAndAdd = async () => {
    setBusy(true); setErr(null);
    try {
      const x = await gov.signLateException({ meetingId, reason: lateReason.trim(), kind: section === 'notice_of_motion' ? 'notice_of_motion' : 'late_item' });
      await add(x.id);
    } catch (e: any) { setErr(errText(e)); setBusy(false); }
  };

  return (
    <Drawer title="Add an item to the agenda" onClose={onClose} width={620}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {itemForm.whyDisabled}
        <button {...itemForm.saveButton(() => add(), { busy })} className="lg-btn">Add the item</button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      <div className="lg-field">
        <label className="lg-label" htmlFor="ai-section">What kind of item</label>
        <select id="ai-section" value={section} onChange={(e) => setSection(e.target.value)} className="lg-input">
          <option value="mayoral_minute">Mayoral minute</option>
          <option value="notice_of_motion">Notice of motion</option>
          <option value="question">Question with notice</option>
          <option value="late_item">Late item</option>
          <option value="confirmation">Confirmation of minutes</option>
        </select>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor={itemForm.id('title')}>Title<RequiredMark /></label>
        <input {...itemForm.require('title', 'Title', title)} value={title} onChange={(e) => setTitle(e.target.value)} className="lg-input" />
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="ai-summary">Summary (optional)</label>
        <textarea id="ai-summary" value={summary} onChange={(e) => setSummary(e.target.value)} rows={3} className="lg-input lg-governance-meeting__textarea-inherit-font" />
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="ai-moved">Moved by</label>
        <select id="ai-moved" value={movedBy} onChange={(e) => setMovedBy(e.target.value)} className="lg-input">
          <option value="">Not set</option>
          {councillors.map((c) => <option key={c.id} value={c.id}>{c.fullName}{c.isMayor ? ' (Mayor)' : ''}</option>)}
        </select>
      </div>
      <div className="lg-field">
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
          <input type="checkbox" checked={isConf} onChange={(e) => setIsConf(e.target.checked)} />
          This item is confidential (closed session)
        </label>
      </div>
      {isConf && (
        <div className="lg-field">
          <label className="lg-label" htmlFor="ai-ground">Ground the meeting would be closed under</label>
          <select id="ai-ground" value={ground} onChange={(e) => setGround(e.target.value)} className="lg-input">
            <option value="">Choose a ground…</option>
            {grounds.map((g) => <option key={g.id} value={g.id}>{g.code} — {g.shortName}</option>)}
          </select>
        </div>
      )}
      {!!exceptions.length && (
        <div className="lg-field">
          <label className="lg-label" htmlFor="ai-exc">Use an existing late-item exception</label>
          <select id="ai-exc" value={exceptionId} onChange={(e) => setExceptionId(e.target.value)} className="lg-input">
            <option value="">None</option>
            {exceptions.map((x) => <option key={x.id} value={x.id}>{String(x.kind).replace(/_/g, ' ')} — {x.approverTitle}, {fmtDate(x.approvedAt)}</option>)}
          </select>
        </div>
      )}
      {lateNeeded && (
        <div className="lg-p-4 lg-mb-4 lg-governance-meeting__box-bg-white-bordered-3">
          <strong className="lg-text-warning">The business paper has closed</strong>
          <p className="lg-fs-md lg-pre-wrap">{lateNeeded}</p>
          {access.lateItem ? (
            <>
              <label className="lg-label" htmlFor="ai-late">Why the deadline is being set aside</label>
              <textarea id="ai-late" value={lateReason} onChange={(e) => setLateReason(e.target.value)} rows={3} className="lg-input lg-governance-meeting__textarea-inherit-font" />
              <button type="button" className="lg-btn" disabled={busy || lateReason.trim().length < 10} onClick={signAndAdd}>
                Sign the exception and add the item
              </button>
            </>
          ) : (
            <p className="lg-fs-md lg-text-muted">Only the General Manager or their delegate can sign a late-item exception, and a notice of motion is not a way round the deadline.</p>
          )}
        </div>
      )}
    </Drawer>
  );
}

// ===========================================================================
//  THE RUNNING SHEET (§8) — used live, in the chamber
// ===========================================================================
export function RunningSheet({ meetingId, access, onClose, onOpenMinutes }: {
  meetingId: string; access: GovAccess; onClose: () => void; onOpenMinutes?: (id: string) => void;
}) {
  const [m, setM] = useState<any>(null);
  const [councillors, setCouncillors] = useState<any[]>([]);
  const [declarations, setDeclarations] = useState<any[]>([]);
  const [resolutions, setResolutions] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [busy, setBusy] = useState(false);
  const [declaring, setDeclaring] = useState<any | null>(null);
  const flash = (t: string) => { setFlash(t); };

  const load = useCallback(async () => {
    const meeting = await gov.meeting(meetingId);
    setM(meeting);
    /* The most consequential pair in the module. An empty declarations list on
       the running sheet says no councillor has declared an interest in anything
       before the chamber, and an empty resolutions list says nothing has been
       resolved. Both are answers the minutes are written from. */
    gov.interestRegister({ meetingId }).then(setDeclarations).catch((e) => { setDeclarations([]); setErr(`The declarations of interest could not be loaded, so this sheet does NOT show who has declared an interest. ${errText(e)}`); });
    gov.resolutions(meetingId).then(setResolutions).catch((e) => { setResolutions([]); setErr(`The resolutions already carried could not be loaded, so this sheet does NOT show what the meeting has resolved. ${errText(e)}`); });
  }, [meetingId]);
  useEffect(() => {
    load().catch((e) => setErr(errText(e)));
    gov.councillors().then(setCouncillors).catch((e) => setErr(`The councillors could not be loaded, so the attendance and voting lists will be empty. ${errText(e)}`));
  }, [load]);

  const run = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true); setErr(null); setFlash(null);
    try { await fn(); await load(); flash(ok); }
    catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  };

  if (!m) return <Drawer page title="Running sheet" onClose={onClose} onBack={onClose}><div className="lg-text-muted">{err || 'Loading…'}</div></Drawer>;

  const items = (m.items || []).filter((i: any) => i.status !== 'withdrawn');
  const current = items.find((i: any) => i.status === 'current');
  // THE ROSTER. Attendance is a row per councillor, written when somebody marks
  // it — so before the meeting there are no rows and every councillor is "not
  // recorded", NOT "present". Showing them as present would put a number in the
  // quorum panel that nobody had asserted, and the quorum is the one number in
  // this module that must never be assumed: a resolution taken without one is
  // not a resolution. (This screen showed nine ticked chips over a count of
  // zero the first time it was driven, which is exactly that mistake.)
  const attendance: any[] = m.attendance || [];
  const byCouncillor = new Map<string, any>(attendance.map((a: any) => [a.councillorId, a]));
  const roster: any[] = councillors.map((c: any) => byCouncillor.get(c.id) || { councillorId: c.id, name: c.fullName, ward: c.ward, status: 'not_recorded' });
  const present = roster.filter((a: any) => a.status === 'present');
  const taken = attendance.length > 0;
  const required = Number(m.quorumRequired || 0);
  const excludedHere = current ? declarations.filter((d) => d.agendaItemId === current.id && d.actionTaken !== 'remained') : [];
  const inChamber = Math.max(0, present.length - excludedHere.length);
  const quorumOk = inChamber >= required;

  return (
    <Drawer page onClose={onClose} onBack={onClose} title={`Running sheet — ${m.title}`}>
      {flashRegion}
      <ErrorLine error={err} onDismiss={() => setErr(null)} />

      {/* ---- The two numbers that decide whether anything here is valid ---- */}
      <div className={`lg-flex lg-gap-4 lg-wrap lg-items-center lg-mb-4 lg-governance-meeting__box-rounded-padded lg-governance-meeting__div-i5 ${(quorumOk) ? 'lg-governance-meeting__div-i5--v1a' : 'lg-governance-meeting__div-i5--v1b'}`} style={cssVars({ '--lg-governance-meeting-i5-border': cssPx(`2px solid ${quorumOk ? BRAND_EDGE : DANGER}`) })}>
        <div>
          <div className="lg-fs-xs lg-fw-700 lg-uppercase lg-text-muted lg-governance-meeting__box-tracked">In the chamber</div>
          <div className={`lg-fw-800 lg-governance-meeting__box-lh1_1-fs30 ${(quorumOk) ? 'lg-governance-meeting__div-i6--v1a' : 'lg-governance-meeting__div-i6--v1b'}`}>{inChamber}</div>
        </div>
        <div className="lg-text-muted lg-governance-meeting__box-fs26" aria-hidden="true">/</div>
        <div>
          <div className="lg-fs-xs lg-fw-700 lg-uppercase lg-text-muted lg-governance-meeting__box-tracked">Quorum required</div>
          <div className="lg-fw-800 lg-governance-meeting__box-lh1_1-fs30">{required}</div>
        </div>
        <div className={`lg-flex-1 lg-fs-base lg-fw-600 lg-governance-meeting__div-i7 ${(quorumOk) ? 'lg-governance-meeting__div-i7--v1a' : 'lg-governance-meeting__div-i7--v1b'}`}>
          {quorumOk ? 'Quorum present.' : taken ? 'NO QUORUM — a resolution taken now is not a resolution.' : 'Attendance has not been taken. Mark who is in the chamber before anything is put to the vote.'}
          {excludedHere.length ? ` ${excludedHere.length} councillor${excludedHere.length === 1 ? ' is' : 's are'} out of the count on this item, having declared an interest.` : ''}
        </div>
        <div className="lg-flex lg-gap-2">
          {access.meeting && !m.openedAt && <button type="button" className="lg-governance-meeting__button-i10" disabled={busy} onClick={() => run(() => gov.openMeeting(meetingId), 'Meeting opened.')}>Open the meeting</button>}
          {access.meeting && m.openedAt && !m.closedAt && <button type="button" className="lg-governance-meeting__button-i13" disabled={busy} onClick={() => run(() => gov.closeMeeting(meetingId), 'Meeting closed.')}>Close the meeting</button>}
          {m.openedAt && <span className="lg-fs-sm lg-text-muted lg-governance-meeting__text-self-center">Opened {fmtTime(m.openedAt)}{m.closedAt ? `, closed ${fmtTime(m.closedAt)}` : ''}</span>}
        </div>
      </div>

      {/* ---- Attendance: one tap per councillor -------------------------- */}
      <Panel title={taken ? `Attendance — ${present.length} present of ${roster.length}` : `Attendance — not taken (${roster.length} councillors holding office)`}
        right={access.meeting && !taken ? (
          <button type="button" className="lg-btn--sm" disabled={busy}
            onClick={() => run(async () => { for (const c of roster) await gov.setAttendance(meetingId, { councillorId: c.councillorId, status: 'present' }); },
              'Every councillor recorded as present. Change anyone who is an apology.')}>
            Mark everyone present
          </button>
        ) : undefined}>
        {!taken && (
          <div className="lg-fs-md lg-text-muted lg-mb-3">
            Nobody has been marked yet, so the chamber count is zero and the running sheet will refuse a resolution. Tap each councillor who is here, or mark them all and correct the apologies.
          </div>
        )}
        <div className="lg-flex lg-gap-2 lg-wrap">
          {roster.map((a: any) => {
            const isPresent = a.status === 'present';
            return (
              /* NOT a required-field gap: `!access.meeting` is a PERMISSION, not a
                 box anybody can fill in, and the rest of this screen's controls
                 are absent for the same reason. See the SAVE_GAP_BUDGET note in
                 db/staffnavtest.js. */
              <button key={a.councillorId} type="button" title="You do not have permission to change this meeting." disabled={busy || !access.meeting}
                aria-pressed={isPresent}
                className={`lg-governance-meeting__button-i16 ${(isPresent) ? 'lg-governance-meeting__button-i16--v1a' : 'lg-governance-meeting__button-i16--v1b'}`} style={cssVars({ '--lg-governance-meeting-i16-border': `1px solid ${isPresent ? BRAND_CHIP : NEUTRAL_BG}` })}
                onClick={() => run(() => gov.setAttendance(meetingId, { councillorId: a.councillorId, status: isPresent ? 'apology' : 'present' }),
                  `${a.name} recorded as ${isPresent ? 'an apology' : 'present'}.`)}>
                <span aria-hidden="true">{isPresent ? '✓ ' : '· '}</span>{a.name}
                <span className="lg-fs-xs lg-fw-400 lg-ml-2">{isPresent ? 'present' : String(a.status).replace(/_/g, ' ')}</span>
              </button>
            );
          })}
        </div>
      </Panel>

      {/* ---- The current item, as the biggest thing on the screen --------- */}
      {current ? (
        <CurrentItem item={current} meeting={m} councillors={councillors} present={present}
          declarations={declarations.filter((d) => d.agendaItemId === current.id)}
          access={access} busy={busy}
          onDeclare={() => setDeclaring(current)}
          onStatus={(status) => run(() => gov.itemStatus(current.id, { status, quorumPresent: present.length }), `Item ${current.itemNo} marked ${status.replace(/_/g, ' ')}.`)}
          onResolution={(dto) => run(() => gov.recordResolution(current.id, dto), `Resolution recorded against item ${current.itemNo}, and the action arising raised.`)}
          onError={setErr} />
      ) : (
        <div className="lg-fs-base lg-p-4 lg-mb-4 lg-governance-meeting__box-bg-brand-wash-bordered">
          No item is current. Press <strong>Take this item</strong> on the item the chair has moved to.
        </div>
      )}

      {/* ---- The order of business ---------------------------------------- */}
      <Panel title={`Order of business (${items.length})`}>
        {items.map((it: any) => {
          const isCurrent = it.status === 'current';
          const res = resolutions.find((r: any) => r.agendaItemId === it.id);
          return (
            <div key={it.id} className={`lg-flex lg-gap-3 lg-items-center lg-mb-2 lg-governance-meeting__box-rounded-padded-2 lg-governance-meeting__div-i8 ${(isCurrent) ? 'lg-governance-meeting__div-i8--v1a' : 'lg-governance-meeting__div-i8--v1b'}`} style={cssVars({ '--lg-governance-meeting-i8-border': cssPx(`1px solid ${isCurrent ? BRAND : 'var(--lg-row-rule)'}`) })}>
              <span className="lg-fw-800 lg-fs-lg lg-governance-meeting__span-i9">{it.itemNo}</span>
              <div className="lg-flex-1 lg-governance-meeting__div-i3">
                <div className={`lg-fs-lg ${(isCurrent) ? 'lg-governance-meeting__div-i11--v1a' : 'lg-governance-meeting__div-i11--v1b'}`}>{it.title}</div>
                {res && <div className="lg-fs-sm lg-text-muted">Resolution {res.resolutionNo} — {String(res.outcome).replace(/_/g, ' ')}{res.divisionCalled ? ', on a division' : ''}</div>}
              </div>
              {it.isConfidential && <ConfidentialChip small />}
              <ItemStatusChip status={it.status} />
              {/* Every row carries the same words, so each button says WHICH
                  item it takes — otherwise a screen-reader user hears "Take
                  this item" twenty times with nothing to tell them apart. */}
              {access.meeting && !isCurrent && it.status !== 'resolved' && (
                <button type="button" className="lg-governance-meeting__button-i10" disabled={busy}
                  aria-label={`Take item ${it.itemNo} — ${it.title}`}
                  onClick={() => run(() => gov.itemStatus(it.id, { status: 'current', quorumPresent: present.length }), `Item ${it.itemNo} is now before the chamber.`)}>
                  Take this item
                </button>
              )}
            </div>
          );
        })}
      </Panel>

      {onOpenMinutes && (
        <div className="lg-mb-6">
          <button type="button" className="lg-btn--ghost" onClick={() => onOpenMinutes(meetingId)}>Minutes and actions</button>
        </div>
      )}

      {declaring && (
        <DeclareInterestDrawer meetingId={meetingId} item={declaring} councillors={councillors}
          onClose={() => setDeclaring(null)}
          /* Same shape as the agenda add above: the declaration is written,
             so its confirmation must survive a reload that is not. */
          onDone={async () => { setDeclaring(null); try { await load(); } catch (e: any) { setErr(`The interest was declared, but this meeting could not be re-read, so what is shown is from before it. ${errText(e)}`); } flash('Interest declared. It is on the register, and that councillor is out of the count on this item.'); }} />
      )}
    </Drawer>
  );
}

/**
 * The item before the chamber, and the resolution being taken on it.
 *
 * The vote arithmetic is shown as it will be applied — present, less anybody a
 * declared interest has taken out — because that number is the difference
 * between a resolution and a nullity, and the governance officer has to be able
 * to see it without doing the subtraction in their head at 9pm.
 */
function CurrentItem({ item, meeting, councillors, present, declarations, access, busy, onStatus, onResolution, onDeclare, onError }: {
  item: any; meeting: any; councillors: any[]; present: any[]; declarations: any[]; access: GovAccess; busy: boolean;
  onStatus: (status: string) => void; onResolution: (dto: any) => Promise<any> | void; onDeclare: () => void; onError: (m: string) => void;
}) {
  const [body, setBody] = useState('');
  const [movedBy, setMovedBy] = useState('');
  const [seconded, setSeconded] = useState('');
  const [division, setDivision] = useState(false);
  const [votes, setVotes] = useState<Record<string, string>>({});
  const [tallyFor, setTallyFor] = useState('');
  const [tallyAgainst, setTallyAgainst] = useState('');
  const [tallyAbstain, setTallyAbstain] = useState('');
  const [outcome, setOutcome] = useState('');
  const [offset, setOffset] = useState('');
  /* A resolution that the server refused used to leave no trace at all: the
     form simply stayed as it was, which looks identical to a slow save. */
  const [postErr, setPostErr] = useState<string | null>(null);
  /* The wording of the resolution is a required field and was expressed only by
     the Record button going dead — on the screen used live, in the chamber, with
     the chair leaning over the officer's shoulder. See the long note above
     require() in Dialog.tsx. */
  const form = useDialogForm();

  const excludedIds = new Set(declarations.filter((d) => d.actionTaken !== 'remained').map((d) => d.councillorId));
  const eligible = present.filter((p: any) => !excludedIds.has(p.councillorId));

  const submit = () => {
    const dto: any = {
      body: body.trim(),
      movedByCouncillorId: movedBy || undefined,
      secondedByCouncillorId: seconded || undefined,
      divisionCalled: division,
      outcome: outcome || undefined,
      quorumPresent: present.length,
    };
    if (division) {
      dto.votes = eligible.map((p: any) => ({ councillorId: p.councillorId, vote: votes[p.councillorId] || 'abstain' }));
    } else {
      if (tallyFor !== '') dto.votesFor = Number(tallyFor);
      if (tallyAgainst !== '') dto.votesAgainst = Number(tallyAgainst);
      if (tallyAbstain !== '') dto.votesAbstain = Number(tallyAbstain);
    }
    if (offset !== '') dto.recordingOffsetSeconds = Number(offset);
    /* Swallowed, a refused resolution left the typed motion sitting in the box
       looking un-submitted, with no way to tell that from a slow save. The form
       is only cleared when the resolution actually carried. */
    Promise.resolve(onResolution(dto))
      .then(() => { setBody(''); setVotes({}); setDivision(false); setOutcome(''); setPostErr(null); })
      .catch((e: any) => setPostErr(`That resolution was NOT recorded, so nothing has been minuted. Your wording is still below. ${errText(e)}`));
  };

  return (
    <section className="lg-p-4 lg-mb-4 lg-governance-meeting__section-bg-brand-wash-bordered">
      <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap lg-mb-2">
        <span className="lg-fs-sm lg-fw-800 lg-uppercase lg-text-brand lg-governance-meeting__text-tracked">Before the chamber</span>
        {item.isConfidential && <ConfidentialChip ground={item.closureGroundCode} />}
        {item.reachedAt && <span className="lg-fs-sm lg-text-muted">Reached {fmtTime(item.reachedAt)}</span>}
      </div>
      <h2 className="lg-fw-800 lg-governance-meeting__heading-lh1_2-fs24">{item.itemNo} — {item.title}</h2>
      {item.restricted
        ? <div className="lg-fs-md lg-governance-meeting__box-red-600-6">{item.restricted}</div>
        : item.summary ? <div className="lg-fs-base lg-text-ink lg-mb-2">{item.summary}</div> : null}

      {!!declarations.length && (
        <div className="lg-p-4 lg-mb-4 lg-governance-meeting__box-bg-orange-50-bordered">
          <strong className="lg-text-warning">Interests declared on this item</strong>
          {declarations.map((d) => (
            <div key={d.id} className="lg-fs-md lg-mt-1">
              {d.councillorName} — {String(d.interestKind).replace(/_/g, ' ')}: {d.nature}. {d.actionTaken === 'left_chamber' ? 'Left the chamber.' : d.actionTaken === 'did_not_vote' ? 'Took no part in the vote.' : 'Remained in the chamber.'}
              {d.actionTaken !== 'remained' && <strong> Out of the count.</strong>}
            </div>
          ))}
        </div>
      )}

      {postErr && <div className="lg-p-4 lg-mb-4 lg-governance-meeting__box-bg-danger-wash-bordered" role="alert">{postErr}</div>}

      {access.meeting && (
        <div className="lg-flex lg-gap-2 lg-wrap lg-governance-meeting__box-spaced">
          <button type="button" className="lg-governance-meeting__button-i13" disabled={busy} onClick={onDeclare}>Declare an interest</button>
          <button type="button" className="lg-governance-meeting__button-i13" disabled={busy} onClick={() => onStatus('noted')}>Note it (no resolution)</button>
          <button type="button" className="lg-governance-meeting__button-i13" disabled={busy} onClick={() => onStatus('deferred')}>Defer it</button>
          <button type="button" className="lg-governance-meeting__button-i23" disabled={busy} onClick={() => onStatus('withdrawn')}>Withdraw it</button>
        </div>
      )}

      {access.meeting && (
        <div className="lg-p-4 lg-governance-meeting__box-bg-white-bordered-4">
          <h3 className="lg-fs-lg lg-fw-800 lg-governance-meeting__heading-spaced">Record the resolution</h3>
          {form.banner}
          <label className="lg-label" htmlFor={form.id('body')}>The words of the resolution<RequiredMark /></label>
          <textarea {...form.require('body', 'The words of the resolution', body)} value={body} onChange={(e) => setBody(e.target.value)} rows={4}
            placeholder="That Council…" className="lg-input lg-fs-lg lg-governance-meeting__textarea-inherit-font" />
          <div className="lg-flex lg-gap-3 lg-wrap">
            <div className="lg-governance-meeting__div-i12">
              <label className="lg-label" htmlFor="res-moved">Moved by</label>
              {/* Only councillors who are in the chamber for THIS item. A
                  councillor who declared an interest and left cannot move the
                  motion, and offering them in the list is how a minute ends up
                  saying they did. */}
              <select id="res-moved" value={movedBy} onChange={(e) => setMovedBy(e.target.value)} className="lg-input">
                <option value="">Not set</option>
                {councillors.filter((c) => !excludedIds.has(c.id)).map((c) => <option key={c.id} value={c.id}>{c.fullName}</option>)}
              </select>
            </div>
            <div className="lg-governance-meeting__div-i12">
              <label className="lg-label" htmlFor="res-second">Seconded by</label>
              <select id="res-second" value={seconded} onChange={(e) => setSeconded(e.target.value)} className="lg-input">
                <option value="">Not set</option>
                {councillors.filter((c) => !excludedIds.has(c.id)).map((c) => <option key={c.id} value={c.id}>{c.fullName}</option>)}
              </select>
            </div>
          </div>

          <label className="lg-fs-base lg-flex lg-gap-2 lg-items-center lg-governance-meeting__box-spaced">
            <input type="checkbox" checked={division} onChange={(e) => setDivision(e.target.checked)} />
            A division was called — record every councillor’s vote
          </label>

          {division ? (
            <div>
              {eligible.map((p: any) => (
                <div key={p.councillorId} className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-governance-meeting__box-padded">
                  <span className="lg-fs-base lg-fw-600 lg-governance-meeting__span-i14">{p.name}</span>
                  {['for', 'against', 'abstain', 'absent'].map((v) => (
                    <button key={v} type="button" aria-pressed={votes[p.councillorId] === v}
                      aria-label={`${p.name} voted ${v}`}
                      className="lg-governance-meeting__button-i24" style={cssVars({ '--lg-governance-meeting-i24-background': cssPx(votes[p.councillorId] === v ? (v === 'for' ? OK_BG : v === 'against' ? DANGER_BG : NEUTRAL_BG) : 'var(--lg-white)'), '--lg-governance-meeting-i24-color': cssPx(votes[p.councillorId] === v ? (v === 'for' ? OK : v === 'against' ? DANGER : INK) : MUT), '--lg-governance-meeting-i24-border': cssPx(`1px solid ${(votes[p.councillorId] === v ? (v === 'for' ? OK_BG : v === 'against' ? DANGER_BG : NEUTRAL_BG) : 'var(--lg-white)') === 'var(--lg-white)' ? BD : (votes[p.councillorId] === v ? (v === 'for' ? OK_BG : v === 'against' ? DANGER_BG : NEUTRAL_BG) : 'var(--lg-white)')}`), '--lg-governance-meeting-i24-border-color': cssPx(votes[p.councillorId] === v ? (v === 'for' ? OK : v === 'against' ? DANGER : BD) : BD) })}
                      onClick={() => setVotes((s) => ({ ...s, [p.councillorId]: v }))}>{v}</button>
                  ))}
                </div>
              ))}
              {!!excludedIds.size && (
                <div className="lg-fs-md lg-text-muted lg-mt-2">
                  {[...excludedIds].length} councillor{excludedIds.size === 1 ? '' : 's'} who declared an interest {excludedIds.size === 1 ? 'is' : 'are'} not listed and will be recorded as excluded, so the record shows why they did not vote.
                </div>
              )}
            </div>
          ) : (
            <div className="lg-flex lg-gap-3 lg-wrap">
              <div className="lg-governance-meeting__div-i15">
                <label className="lg-label" htmlFor="v-for">For</label>
                <input id="v-for" type="number" min={0} value={tallyFor} onChange={(e) => setTallyFor(e.target.value)} className="lg-input" />
              </div>
              <div className="lg-governance-meeting__div-i15">
                <label className="lg-label" htmlFor="v-against">Against</label>
                <input id="v-against" type="number" min={0} value={tallyAgainst} onChange={(e) => setTallyAgainst(e.target.value)} className="lg-input" />
              </div>
              <div className="lg-governance-meeting__div-i15">
                <label className="lg-label" htmlFor="v-abstain">Abstained</label>
                <input id="v-abstain" type="number" min={0} value={tallyAbstain} onChange={(e) => setTallyAbstain(e.target.value)} className="lg-input" />
              </div>
              <div className="lg-fs-md lg-text-muted lg-pb-2 lg-governance-meeting__box-self-flex-end lg-governance-meeting__div-i18">
                Leave these blank for a show of hands carried unanimously — {eligible.length} councillor{eligible.length === 1 ? '' : 's'} in the chamber will be recorded in favour.
              </div>
            </div>
          )}

          <div className="lg-flex lg-gap-3 lg-wrap lg-mt-2">
            <div className="lg-governance-meeting__div-i19">
              <label className="lg-label" htmlFor="res-outcome">Outcome</label>
              <select id="res-outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)} className="lg-input">
                <option value="">Work it out from the vote</option>
                <option value="carried">Carried</option>
                <option value="carried_unanimously">Carried unanimously</option>
                <option value="lost">Lost</option>
                <option value="tied_chair_casting">Tied — carried on the chair’s casting vote</option>
                <option value="deferred">Deferred</option>
                <option value="withdrawn">Withdrawn</option>
              </select>
            </div>
            {meeting.recordingUrl && (
              <div className="lg-governance-meeting__div-i12">
                <label className="lg-label" htmlFor="res-offset">Livestream position (seconds)</label>
                <input id="res-offset" type="number" min={0} value={offset} onChange={(e) => setOffset(e.target.value)} className="lg-input" />
              </div>
            )}
          </div>

          <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mt-3">
            <button {...form.saveButton(submit, { busy })} className="lg-fs-lg lg-governance-meeting__button-i25">
              Record the resolution and mark the item resolved
            </button>
            {form.whyDisabled}
          </div>
          <div className="lg-hint lg-mt-2" >
            Every carried resolution raises an action against a real staff profile — by default the report's author — so a decision nobody is delivering cannot quietly happen.
          </div>
        </div>
      )}
    </section>
  );
}

function DeclareInterestDrawer({ meetingId, item, councillors, onClose, onDone }: {
  meetingId: string; item: any; councillors: any[]; onClose: () => void; onDone: () => void;
}) {
  /* TWO required fields expressed by one dead button — `!councillorId ||
     !nature.trim()` — in the chamber, at the moment a councillor is declaring an
     interest out loud. The officer is now told which of the two is missing and the
     cursor is put in it. */
  const form = useDialogForm();
  const [councillorId, setCouncillorId] = useState('');
  const [kind, setKind] = useState('pecuniary');
  const [nature, setNature] = useState('');
  const [action, setAction] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Drawer title={`Declare an interest — item ${item.itemNo}`} onClose={onClose} width={560}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(async () => {
          setBusy(true); setErr(null);
          try {
            await gov.declareInterest({ meetingId, agendaItemId: item.id, councillorId, interestKind: kind, nature: nature.trim(), actionTaken: action || undefined });
            onDone();
          } catch (e: any) { setErr(errText(e)); }
          finally { setBusy(false); }
        }, { busy })} className="lg-btn">Record the declaration</button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {form.banner}
      {form.requiredLegend}
      <div className="lg-field">
        <label className="lg-label" htmlFor={form.id('councillorId')}>Councillor<RequiredMark /></label>
        <select {...form.require('councillorId', 'Councillor', councillorId)} value={councillorId} onChange={(e) => setCouncillorId(e.target.value)} className="lg-input">
          <option value="">Choose…</option>
          {councillors.map((c) => <option key={c.id} value={c.id}>{c.fullName}</option>)}
        </select>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="di-k">Kind of interest</label>
        <select id="di-k" value={kind} onChange={(e) => setKind(e.target.value)} className="lg-input">
          <option value="pecuniary">Pecuniary</option>
          <option value="non_pecuniary_significant">Non-pecuniary — significant</option>
          <option value="non_pecuniary_less_significant">Non-pecuniary — less than significant</option>
        </select>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor={form.id('nature')}>The nature of the interest<RequiredMark /></label>
        <textarea {...form.require('nature', 'The nature of the interest', nature)} value={nature} onChange={(e) => setNature(e.target.value)} rows={3} className="lg-input lg-governance-meeting__textarea-inherit-font" />
        <div className="lg-hint">The register is worthless without this, and it is published.</div>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="di-a">What the councillor did</label>
        <select id="di-a" value={action} onChange={(e) => setAction(e.target.value)} className="lg-input">
          <option value="">Follow the Act (a pecuniary interest excludes)</option>
          <option value="left_chamber">Left the chamber</option>
          <option value="did_not_vote">Remained but took no part in the vote</option>
          <option value="remained">Remained and took part</option>
        </select>
        <div className="lg-hint">A councillor who leaves or does not vote comes out of the quorum and the count for this item, and the minute says so.</div>
      </div>
    </Drawer>
  );
}
