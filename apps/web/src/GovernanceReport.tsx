import { useCallback, useEffect, useRef, useState } from 'react';
import { api, gov, AttachmentDisclosure, GovAccess, GovReportDiff } from './api';
import { BRAND_CHIP, BRAND_EDGE, INK, MUT, useFlash, cssVars, cssPx } from './ui';
import { Attachments } from './Attachments';
import { useDialogForm, RequiredMark } from './Dialog';
import { Drawer } from './Drawer';
import { ScreenTabs } from './ScreenTabs';
import {
  Chip, ConfidentialChip, CutoffStrip, DANGER, DANGER_BG, ErrorLine, Fact, OK, OK_BG,
  Panel, PublicationEffect, StatusChip, WaitingOn, WARN, WARN_BG, WorkflowRail, errCode, errText,
  fmtDate, fmtDateTime, fmtTime, money, NEUTRAL_BG,
} from './GovernanceChrome';
import './styles/screens/batch6.css';

/* ===========================================================================
 * REPORT AUTHORING — where a council officer actually spends the time.
 *
 * The incumbent this screen is measured against is Infocouncil, whose whole
 * proposition is that the author never leaves Word. Beating that is not a
 * matter of having the same fields in a browser; it is a matter of doing the
 * four things a routed Word document cannot do at all, and doing them where the
 * author is looking:
 *
 *   SECTION-LEVEL CONTRIBUTION AND LOCKING. A finance officer invited to
 *   "Financial Implications" sees that section and is told, plainly, that the
 *   rest of the report exists and is not theirs to read — REDACTED, not hidden,
 *   because a list with silent holes in it is how people conclude the system
 *   lost their work. Claiming a section is a visible act with a visible expiry,
 *   and a save carries the version the author was editing so two people cannot
 *   silently overwrite each other. When the server refuses with STALE_SECTION it
 *   hands back the current text, and this screen keeps BOTH — the author's words
 *   are never the thing that gets thrown away.
 *
 *   THE WORKFLOW STATE, VISIBLE (§3.4). The rail across the top, and under it
 *   one sentence naming the step, what it requires, and how long it has been
 *   sitting there. That sentence is the product claim.
 *
 *   THE DIFF (§6.2). Any two versions, section by section, rendered as a
 *   reviewer would want to read it rather than as a debug view.
 *
 *   THE CUT-OFF (§6.3), before the refusal rather than after it — with the
 *   late-item exception shown as the deliberate, signed, logged act it is.
 *
 * WHAT THIS SCREEN NEVER DOES. It never decides for itself what an officer may
 * read. `report.sections[].mayRead` / `.mayWrite` and `report.access` come from
 * the server, which applies the section rules and the confidentiality rules
 * together; the screen renders what it is given. A second copy of that logic
 * over here would be a copy that drifts, and the thing it would drift about is
 * whether a personnel matter is shown to somebody who may not see it.
 * ========================================================================= */

const DECISIONS = [
  { key: 'approve', label: 'Approve', tone: OK },
  { key: 'request_changes', label: 'Request changes', tone: DANGER },
  { key: 'escalate', label: 'Escalate', tone: WARN },
];

export function ReportEditor({ id, access, onClose, onChanged, onOpenMeeting }: {
  id: string;
  access: GovAccess;
  onClose: () => void;
  onChanged?: () => void;
  onOpenMeeting?: (meetingId: string) => void;
}) {
  const [report, setReport] = useState<any>(null);
  const [meeting, setMeeting] = useState<any>(null);
  const [comments, setComments] = useState<any[]>([]);
  const [grounds, setGrounds] = useState<any[]>([]);
  const [tab, setTab] = useState<'report' | 'workflow' | 'history'>('report');
  const [err, setErr] = useState<string | null>(null);
  /* Bumped by every `load()`, and the only thing the attachments panel re-asks
     the server on. Writing a section, marking the report confidential or taking
     it off an agenda all change whether its files are public, and none of them is
     visible as a prop on that panel — so it cannot be keyed on the thing that
     changed, only on the fact that the report was re-read. */
  const [stamp, setStamp] = useState(0);
  /* Failures of the two side-loads above, and of the closure grounds, kept
     apart from `err` so a refused action does not wipe them or vice versa. */
  const [sideErr, setSideErr] = useState<string | null>(null);
  const [groundsErr, setGroundsErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /* Was a private state on its own six-second setTimeout, drawn through a
     `<Banner>` that returned null until there was a message — so the region and
     its text arrived in one commit and a screen reader announced nothing. Same
     six seconds, from the kit, with a live region that is already there and a
     clear-on-unmount this did not have. */
  const { setFlash, flashRegion } = useFlash();
  const flash = (m: string) => setFlash(m);

  const load = useCallback(async () => {
    // WHO WROTE IT, AND AM I THEM. Both come off the detail response now: §5's
    // name, position title and business unit, and `access.isAuthor` — the flag
    // behind the rule that an author may never review or authorise their own
    // report. This screen used to make a second call for the name and a third
    // for the identity, which meant the header said "Loading…" after the report
    // had already rendered and the Approve button was offered to the author for
    // a moment before the answer arrived.
    const r = await gov.report(id);
    setReport(r);
    setStamp((s) => s + 1);
    /* Both of these were swallowed into a plausible answer. No comments reads
       as "nobody has commented" on a report people have commented on, and no
       meeting takes the business-paper cut-off strip off the screen, which is
       the very thing that tells an author the paper has closed. */
    gov.comments(id).then((c) => { setComments(c); setSideErr(null); }).catch((e: any) => { setComments([]); setSideErr(`The comments on this report could not be read, so none are shown. ${errText(e)}`); });
    if (r.meetingId) gov.meeting(r.meetingId).then((m) => { setMeeting(m); setSideErr(null); }).catch((e: any) => { setMeeting(null); setSideErr(`The meeting this report is for could not be read, so the business paper deadline is not shown. ${errText(e)}`); });
    else setMeeting(null);
    return r;
  }, [id]);

  useEffect(() => { load().catch((e) => setErr(errText(e))); }, [load]);
  /* The closure grounds feed the confidentiality panel, which SAVES a ground
     against the report. An empty list swallowed a failed read into "this
     council has no grounds", and a confidentiality change could then be saved
     with no ground under s10A at all. */
  useEffect(() => { gov.closureGrounds().then((g) => { setGrounds(g); setGroundsErr(null); }).catch((e: any) => setGroundsErr(`The s10A closure grounds could not be loaded, so none can be chosen and confidentiality must not be changed until they load. ${errText(e)}`)); }, []);

  const run = async (fn: () => Promise<any>, ok: string) => {
    // The success banner from the LAST act is cleared before this one runs.
    // Leaving it up under a refusal reads as "approved, and also refused".
    setBusy(true); setErr(null); setFlash(null);
    try { await fn(); await load(); onChanged?.(); flash(ok); }
    catch (e: any) { setErr(errText(e)); throw e; }
    finally { setBusy(false); }
  };

  if (!report) {
    return (
      <Drawer page title="Report" onClose={onClose} onBack={onClose}>
        {err ? <ErrorLine error={err} /> : <div className="lg-text-muted">Loading…</div>}
      </Drawer>
    );
  }

  const isAuthor = !!report.access?.isAuthor;
  const mayAuthor = isAuthor || report.access?.role === 'author' || report.access?.role === 'governance';
  const pending = (report.approvals || []).filter((a: any) => a.status === 'pending')
    .sort((a: any, b: any) => (b.round - a.round) || (a.stepNo - b.stepNo));
  const nextStep = pending.length ? pending[pending.length - 1] : null;
  const missingMandatory = report.sections.filter((s: any) => s.isMandatory && s.mayRead && !String(s.body || '').trim());

  /* ---- The three views of one report -------------------------------
     Renderers rather than three inline blocks guarded by `tab === …`, so
     the shared strip can put each inside a real tabpanel. */
  const panel = (key: string) => {
    if (key === 'report') return (
        <div className="lg-flex lg-gap-4 lg-wrap lg-items-start">
          <div className="lg-governance-report__div-i1">
            {report.sections.map((s: any) => (
              <SectionCard key={s.id} section={s} reportId={id} comments={comments.filter((c: any) => c.sectionId === s.id)}
                canComment={report.access?.role !== 'none'} editable={!!report.access?.editable}
                onReload={async () => { await load(); gov.comments(id).then(setComments).catch((e: any) => setSideErr(`The comments could not be re-read, so what is shown is from before the change. ${errText(e)}`)); }}
                onError={setErr} onFlash={flash} />
            ))}
            {/* The documents the report is ABOUT, under the words that are about
                them — where an Attachments block sits in the printed paper. */}
            <ReportAttachments reportId={id} stamp={stamp} canEdit={!!access.edit} />
          </div>
          <div className="lg-governance-report__div-i2">
            <ConfidentialityPanel report={report} grounds={grounds} canEdit={mayAuthor && report.access?.editable}
              onSave={(dto) => run(() => gov.updateReport(id, dto), 'Confidentiality updated.')} busy={busy} />
            <ContributorPanel report={report} canEdit={mayAuthor && report.access?.editable}
              onAdd={(dto) => run(() => gov.addContributor(id, dto), 'Contributor invited.')}
              onRemove={(cid) => run(() => gov.removeContributor(id, cid), 'Contributor removed.')} busy={busy} />
          </div>
        </div>
    );
    if (key === 'workflow') return (
        <div className="lg-flex lg-gap-4 lg-wrap lg-items-start">
          <div className="lg-governance-report__div-i1">
            <WaitingOn report={report} />
            <CutoffStrip cutoffAt={meeting?.businessPaperCutoffAt} meetingTitle={meeting?.title} hasException={!!report.lateException} />
            <ApprovalChain report={report} access={access} busy={busy} isAuthor={isAuthor}
              onDecide={(approvalId, decision, note) => run(() => gov.decide(approvalId, { decision, note }), `Recorded: ${decision.replace(/_/g, ' ')}.`)} />
          </div>
          <div className="lg-governance-report__div-i4">
            <WorkflowActions report={report} meeting={meeting} access={access} busy={busy} isAuthor={isAuthor}
              missingMandatory={missingMandatory} nextStep={nextStep}
              onSubmit={() => run(() => gov.submit(id), 'Submitted for review.')}
              onWithdraw={(reason) => run(() => gov.withdraw(id, reason), 'Withdrawn, with your reason on the record.')}
              onReady={() => run(() => gov.ready(id), 'Ready for the agenda.')}
              // SIGNING AND PLACING ARE TWO ACTS, and this is not a nicety: the
              // signature belongs to the General Manager or their delegate, and
              // placing a report on an agenda is the author's or the governance
              // team's job — the GM's own role does not carry governance.edit.
              // Chaining them into one button would work only for the rare
              // officer who holds both, and would 403 for the person the
              // exception exists for.
              onLateException={(reason) => run(() => gov.signLateException({ reportId: id, reason }),
                'Late-item exception signed and on the record. The report can now be placed on the agenda.')}
              onError={setErr} />
          </div>
        </div>
    );
    return <VersionHistory reportId={id} report={report} canDiff={!!report.access?.readAll} onError={setErr} />;
  };

  return (
    <Drawer page onClose={onClose} onBack={onClose}
      title={<span className="lg-flex lg-items-center lg-gap-3 lg-wrap">
        {report.reference} — {report.title}
      </span>}>
      {flashRegion}
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      <ErrorLine error={sideErr} onDismiss={() => setSideErr(null)} />
      <ErrorLine error={groundsErr} onDismiss={() => setGroundsErr(null)} />

      {/* ---- The header: what this report is, and where it is --------------- */}
      <div className="lg-mb-4 lg-p-4 lg-governance-report__report-editor-card">
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-center lg-mb-3">
          <StatusChip status={report.status} />
          {report.isConfidential && <ConfidentialChip ground={groundName(grounds, report.closureGroundId)} />}
          {report.lateException && <Chip text="Late-item exception signed" fg={WARN} bg={WARN_BG} />}
          <span className="lg-flex-1" />
          <span className="lg-fs-sm lg-text-muted">Version {report.currentVersion}</span>
        </div>
        <WorkflowRail status={report.status} hasContributors={(report.contributors || []).length > 0} />
        <div className="lg-flex lg-gap-6 lg-wrap lg-mt-4">
          <Fact label="Author">{report.authorName || <span className="lg-text-muted">Unattributed</span>}{report.authorPosition ? <div className="lg-fs-sm lg-text-muted">{report.authorPosition}{report.authorBusinessUnit ? ` · ${report.authorBusinessUnit}` : report.directorate ? ` · ${report.directorate}` : ''}</div> : null}</Fact>
          <Fact label="Meeting">{meeting ? (
            <button type="button" className="lg-p-0 lg-text-brand lg-pointer lg-text-left lg-governance-report__report-editor-btn" onClick={() => onOpenMeeting?.(report.meetingId)}>{meeting.title}</button>
          ) : <span className="lg-text-muted">Not tagged for a meeting</span>}</Fact>
          <Fact label="Financial impact">{report.financialImpact != null ? money(report.financialImpact) : <span className="lg-text-muted">None stated</span>}</Fact>
          <Fact label="Submitted">{report.submittedAt ? fmtDate(report.submittedAt) : <span className="lg-text-muted">Not yet</span>}</Fact>
          <Fact label="Authorised">{report.authorisedAt ? fmtDate(report.authorisedAt) : <span className="lg-text-muted">Not yet</span>}{report.authorisedByName ? <div className="lg-fs-sm lg-text-muted">{report.authorisedByName}{report.authorisedByPosition ? ` · ${report.authorisedByPosition}` : ''}</div> : null}</Fact>
        </div>
      </div>

      {report.status === 'withdrawn' && (
        <div className="lg-p-4 lg-mb-4 lg-governance-report__report-editor-card-2">
          <strong className="lg-governance-report__report-editor-strong">Withdrawn {fmtDateTime(report.withdrawnAt)}.</strong>{' '}
          {report.withdrawalReason} — the report is editable again and has to be submitted afresh. The withdrawal is on the record.
        </div>
      )}
      {report.access?.role === 'contributor' && (
        <div className="lg-p-4 lg-mb-4 lg-governance-report__report-editor-card-3">
          You have been invited to contribute to this report. You can read and write the sections you were given; the rest are listed so you can see the report is whole, and are not yours to read.
        </div>
      )}

      {/* The shared tab strip. Three buttons wearing role="tab" with no tablist
          a screen reader treats as a set and no tabpanel on any of the three
          views, each its own stop in the keyboard tab order, and nothing
          remembered — so a report officer who checked the history and came back
          was put on The report again. See the header of ScreenTabs.tsx. */}
      <ScreenTabs remember="gov.report" value={tab} onChange={(k) => setTab(k as typeof tab)} tabs={[
        { key: 'report', label: 'The report', render: () => panel('report') },
        { key: 'workflow', label: 'Workflow & approvals', render: () => panel('workflow') },
        { key: 'history', label: `History (${report.currentVersion})`, render: () => panel('history') },
      ]} />
    </Drawer>
  );
}

const groundName = (grounds: any[], id?: string | null) => grounds.find((g) => g.id === id)?.code || null;

// ===========================================================================
//  A section: the lock, the save, and the thread against it
// ===========================================================================
function SectionCard({ section, reportId, comments, canComment, editable, onReload, onError, onFlash }: {
  section: any; reportId: string; comments: any[]; canComment: boolean; editable: boolean;
  onReload: () => Promise<void>; onError: (m: string) => void; onFlash: (m: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState<string>(section.body || '');
  const [version, setVersion] = useState<number>(section.rowVersion);
  const [conflict, setConflict] = useState<{ theirs: string; version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [showComments, setShowComments] = useState(comments.some((c) => c.status === 'open'));
  const areaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { if (!editing) { setBody(section.body || ''); setVersion(section.rowVersion); } }, [section.body, section.rowVersion, editing]);

  const lockedByOther = section.lockedByEmployeeId && section.lockExpiresAt && new Date(section.lockExpiresAt).getTime() > Date.now() && !editing;

  const claim = async () => {
    setBusy(true);
    try {
      const r = await gov.lockSection(section.id);
      setVersion(Number(r.rowVersion ?? section.rowVersion));
      setEditing(true);
      setTimeout(() => areaRef.current?.focus(), 30);
    } catch (e: any) { onError(errText(e)); }
    finally { setBusy(false); }
  };
  const release = async () => {
    setBusy(true);
    try { await gov.unlockSection(section.id); setEditing(false); setConflict(null); await onReload(); }
    catch (e: any) { onError(errText(e)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await gov.saveSection(section.id, { body, expectedVersion: version });
      setVersion(Number(r.rowVersion ?? version));
      setConflict(null);
      // Saving ENDS the edit and gives the claim back. Leaving the box open
      // would leave the section held — the next person to want it waits for a
      // fifteen-minute lock to lapse because somebody finished writing and went
      // to a meeting — and it would leave the screen showing a text box where
      // the written section should be, which is the state this screen is meant
      // to make unambiguous.
      await gov.unlockSection(section.id).catch(() => { /* the save is what mattered */ });
      setEditing(false);
      onFlash(`“${section.heading}” saved.`);
      await onReload();
    } catch (e: any) {
      // STALE_SECTION: somebody else saved while this author was typing. The
      // server hands back THEIR text; this screen keeps the author's as well and
      // shows both, because the one thing that must not happen here is that the
      // words somebody just wrote disappear.
      if (errCode(e) === 'STALE_SECTION') {
        setConflict({ theirs: String(e?.body?.currentBody ?? ''), version: Number(e?.body?.currentVersion) });
      }
      onError(errText(e));
    } finally { setBusy(false); }
  };

  const roots = comments.filter((c) => !c.parentId);
  const openCount = comments.filter((c) => c.status === 'open').length;

  return (
    <section className={`lg-p-4 lg-mb-4 lg-governance-report__section-card-section lg-governance-report__section-i5 ${(section.isRecommendation) ? 'lg-governance-report__section-i5--v1a' : 'lg-governance-report__section-i5--v1b'}`}>
      <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap lg-mb-2">
        <h3 className="lg-m-0 lg-fs-lg lg-fw-800">{section.heading}</h3>
        {section.isMandatory && <Chip text="Mandatory" fg={MUT} bg={NEUTRAL_BG} title="Your council marks this section mandatory; a report cannot be submitted with it empty." />}
        {section.isRecommendation && <Chip text="The recommendation" fg={INK} bg={BRAND_CHIP} />}
        {section.isConfidentialOnly && <Chip text="Confidential paper only" fg={DANGER} bg={DANGER_BG} title="This section is printed only in the confidential business paper." />}
        <span className="lg-flex-1" />
        {/* Always offered, including on a section nobody has commented on yet —
            the first comment is the one that matters most, and hiding the
            composer until a comment exists means a reviewer's only way to ask a
            question about a section is an email, which is the thing §6.2 is
            trying to end. */}
        {canComment && (
          <button type="button" className="lg-btn--sm" aria-expanded={showComments}
            aria-label={comments.length ? `Show the ${comments.length} comments on ${section.heading}` : `Comment on ${section.heading}`}
            onClick={() => setShowComments((v) => !v)}>
            {comments.length
              ? `${comments.length} comment${comments.length === 1 ? '' : 's'}${openCount ? ` · ${openCount} open` : ''}`
              : 'Comment on this section'}
          </button>
        )}
      </div>

      {!section.mayRead ? (
        <div className="lg-mb-0 lg-text-muted lg-p-4 lg-governance-report__section-card-card">
          {section.restricted || 'You have not been given access to this section.'}
          {section.updatedByName ? ` Last edited by ${section.updatedByName}${section.updatedAt ? ` on ${fmtDate(section.updatedAt)}` : ''}.` : ''}
        </div>
      ) : (
        <>
          {section.guidance && <div className="lg-fs-md lg-text-muted lg-mb-2">{section.guidance}</div>}

          {lockedByOther && (
            <div className="lg-mb-3 lg-p-4 lg-text-warning lg-governance-report__section-card-card-2">
              {section.lockedByName || 'Another officer'} is editing this section. Their claim lapses at {fmtTime(section.lockExpiresAt)}.
            </div>
          )}

          {editing ? (
            <>
              <label className="lg-label" htmlFor={`sec-${section.id}`}>{section.heading}</label>
              <textarea id={`sec-${section.id}`} ref={areaRef} value={body} onChange={(e) => setBody(e.target.value)}
                rows={Math.max(6, Math.min(24, String(body).split('\n').length + 3))}
                className="lg-input lg-governance-report__section-card-textarea" />
              <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap lg-items-center">
                <button type="button" className="lg-btn" disabled={busy} aria-label={`Save ${section.heading}`} onClick={save}>Save this section</button>
                <button type="button" className="lg-btn--ghost" disabled={busy} aria-label={`Discard your changes to ${section.heading} and release the claim`} onClick={release}>Discard and release the claim</button>
                <span className="lg-fs-sm lg-text-muted">Saving writes version {version + 1} of this section, snapshots the whole report, and hands the claim back.</span>
              </div>
              {conflict && (
                <div className="lg-mt-3 lg-p-4 lg-mb-4 lg-governance-report__section-card-card-3">
                  <strong className="lg-governance-report__report-editor-strong">Somebody else saved this section while you were writing.</strong>
                  <p className="lg-fs-md lg-text-ink">Your words are still in the box above and have not been sent anywhere. Here is what is now saved — copy across what you need, then save again.</p>
                  <div className="lg-pre-wrap lg-fs-md lg-p-3 lg-governance-report__section-card-panel">{conflict.theirs || '(the section is now empty)'}</div>
                  <button type="button" className="lg-btn--sm lg-mt-2" onClick={() => { setVersion(conflict.version); setConflict(null); }}>
                    I have merged it — save over version {conflict.version}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className={`lg-pre-wrap lg-fs-base lg-governance-report__section-card-text ${(section.body) ? 'lg-governance-report__div-i6--v1a' : 'lg-governance-report__div-i6--v1b'}`}>
              {section.body || 'Nothing has been written here yet.'}
            </div>
          )}

          <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mt-3 lg-fs-sm lg-text-muted">
            {/* Left disabled deliberately, and it is not a required-field gap:
                there is nothing for this officer to fill in. Somebody else holds
                the claim on this section, and the button's own words and its
                aria-label both say so, so the reason is in the one place a
                reader is already looking. */}
            {!editing && section.mayWrite && editable && (
              <button type="button" className="lg-btn--sm" title="Another officer holds the claim on this section." disabled={busy || !!lockedByOther}
                aria-label={lockedByOther ? `“${section.heading}” is claimed by somebody else` : `Claim and edit ${section.heading}`}
                onClick={claim}>
                {lockedByOther ? 'Claimed by somebody else' : 'Claim and edit'}
              </button>
            )}
            {!section.mayWrite && editable && <span>Read-only for you — you were invited to read this section, not to write it.</span>}
            {section.updatedByName && <span>Last edited by {section.updatedByName} {section.updatedAt ? `· ${fmtDateTime(section.updatedAt)}` : ''}</span>}
          </div>

          {showComments && (
            <CommentThread reportId={reportId} sectionId={section.id} roots={roots} all={comments} canComment={canComment}
              onReload={onReload} onError={onError} />
          )}
        </>
      )}
    </section>
  );
}

// ===========================================================================
//  THE DOCUMENTS THE REPORT IS ABOUT (migration 0274)
//
//  ---- WHY THIS PANEL EXISTS ----------------------------------------------
//  A councillor could already open a report's concept plan from their pack on
//  their phone, through GET /api/portal/councillor/attachments/:id, and the
//  officer whose report it was could not put one there: the entity map in
//  attachments.controller.ts had no gov_report entry, so /api/attachments failed
//  closed with 403 for both the upload and the download, and the only gov_report
//  attachments in existence were db/seed/0123's demonstration rows. Built and
//  unreachable, which this product has a document about.
//
//  ---- WHY IT MOUNTS THE SHARED UPLOADER RATHER THAN HAVING ITS OWN --------
//  Attachments.tsx is the product's one attachment control: one base64 POST, one
//  15 MB limit, one `accept` list, one refusal of anything a browser would
//  execute, one records description on the way in, one remove. A second uploader
//  here would be a second chance to get one of those wrong, and this codebase has
//  gate assertions elsewhere asserting exactly that about the classification
//  picker. So this panel contributes the one thing the shared control cannot know
//  and must not guess: WHICH PAPER these files are printed in.
//
//  ---- WHO DECIDES THAT, AND WHY IT IS NOT DECIDED HERE --------------------
//  property.gov_report_attachments_are_public (migration 0274). An attachment is
//  keyed (entity_code='gov_report', record_id) and has NO section on the row, so
//  nothing in the data says which file a Confidential Annexure is talking about —
//  which is why the answer is per REPORT and why a report carrying a non-empty
//  confidential-only section has attachments nobody can classify and they are all
//  treated as closed session. That is three conditions and an emptiness test, and
//  this screen re-states none of them: it asks the server
//  (api.attachmentDisclosure) and renders the server's own sentences. A copy of
//  that rule over here is a screen that can promise an officer their tender
//  schedule is confidential while the public business paper prints its name.
//
//  ---- THE COUNCILLOR'S END OF IT -----------------------------------------
//  The pack screen holds nothing on the device, deliberately, and every link it
//  draws is under /api so the service worker's blanket refusal to cache /api
//  applies. So nothing here stages a file client-side or hands out a URL the
//  councillor's app is expected to keep: `recordId` is always set on a saved
//  report, which puts the shared control in its upload-immediately mode, and a
//  file removed here is gone from the councillor's pack on their next read.
// ===========================================================================
function ReportAttachments({ reportId, stamp, canEdit }: {
  reportId: string; stamp: number; canEdit: boolean;
}) {
  const [disclosure, setDisclosure] = useState<AttachmentDisclosure | null>(null);
  /* NOT swallowed into "these are public". An empty answer here is a claim about
     where a file will be printed, and the whole point of the panel is that the
     officer is told which paper they are adding to before they add to it. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setErr(null);
    api.attachmentDisclosure('gov_report', reportId)
      .then((d) => { setDisclosure(d); setErr(null); })
      .catch((e: any) => {
        setDisclosure(null);
        setErr('Whether the documents on this report go in the public business paper or the confidential one could not be '
          + `read, so nothing below says which. ${errText(e)} Do not add a document that is not already public until it does.`);
      });
  }, [reportId, stamp]);

  const known = disclosure?.known === true;
  const isPublic = known && disclosure?.isPublic === true;

  return (
    <Panel title="Attachments">
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {!disclosure && !err && <div className="lg-fs-md lg-text-muted">Reading which paper these documents go in…</div>}
      {known && (
        <div className={`lg-fs-md lg-mb-3 lg-governance-report__report-attachments-text lg-governance-report__div-i7 ${(isPublic) ? 'lg-governance-report__div-i7--v1a' : 'lg-governance-report__div-i7--v1b'}`} style={cssVars({ '--lg-governance-report-i7-border': cssPx(`1px solid ${isPublic ? BRAND_EDGE : 'var(--lg-red-150)'}`) })}>
          <strong className={`lg-block lg-mb-1 ${(isPublic) ? 'lg-governance-report__strong-i8--v1a' : 'lg-governance-report__strong-i8--v1b'}`}>{disclosure!.headline}</strong>
          {disclosure!.note}
          {disclosure!.spread ? <div className="lg-mt-2 lg-text-muted">{disclosure!.spread}</div> : null}
        </div>
      )}
      <Attachments entityCode="gov_report" recordId={reportId} canEdit={canEdit} />
      {canEdit && (
        <div className="lg-hint lg-mt-2" >
          Up to 15 MB a file. Anything a browser would run if it were ever opened rather than downloaded — a web page, an
          SVG, a script — is refused at the door, whatever it is called, and every file this product serves back is
          forced to download rather than render.
        </div>
      )}
      {!canEdit && (
        <div className="lg-fs-md lg-text-muted lg-mt-2 lg-governance-report__report-attachments-text-2">
          You can read these and cannot add or remove one. Attaching a document to a report needs the
          <b> governance.edit</b> permission, the same one that writes the report itself.
        </div>
      )}
    </Panel>
  );
}

// ===========================================================================
//  Threaded comments — against a section, never against the report (§6.2)
// ===========================================================================
function CommentThread({ reportId, sectionId, roots, all, canComment, onReload, onError }: {
  reportId: string; sectionId: string; roots: any[]; all: any[]; canComment: boolean;
  onReload: () => Promise<void>; onError: (m: string) => void;
}) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState('comment');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useDialogForm();

  const post = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await gov.addComment(reportId, { sectionId, body: text.trim(), kind, parentId: replyTo || undefined });
      setText(''); setReplyTo(null); setKind('comment');
      await onReload();
    } catch (e: any) { onError(errText(e)); }
    finally { setBusy(false); }
  };

  const render = (c: any, depth: number) => (
    <div key={c.id} className={`lg-mt-2 lg-governance-report__div-i9 ${(depth) ? 'lg-governance-report__div-i9--v1a' : 'lg-governance-report__div-i9--v1b'}`} style={cssVars({ '--lg-governance-report-i9-margin-left': cssPx(depth * 18) })}>
      <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
        <strong className="lg-fs-md">{c.authorName || 'An officer'}</strong>
        {c.kind === 'change_request' && <Chip text="Change requested" fg={DANGER} bg={DANGER_BG} />}
        {c.status === 'resolved' && <Chip text="Resolved" fg={OK} bg={OK_BG} />}
        <span className="lg-fs-sm lg-text-muted">{fmtDateTime(c.createdAt)}</span>
      </div>
      <div className="lg-fs-base lg-pre-wrap lg-governance-report__comment-thread-block">{c.body}</div>
      {canComment && (
        <div className="lg-flex lg-gap-3">
          <button type="button" className="lg-p-0 lg-text-brand lg-pointer lg-governance-report__comment-thread-btn" onClick={() => setReplyTo(c.id)}>Reply</button>
          {c.status === 'open' && <button type="button" className="lg-p-0 lg-text-brand lg-pointer lg-governance-report__comment-thread-btn" onClick={async () => { try { await gov.resolveComment(c.id); await onReload(); } catch (e: any) { onError(errText(e)); } }}>Mark resolved</button>}
        </div>
      )}
      {all.filter((x) => x.parentId === c.id).map((x) => render(x, depth + 1))}
    </div>
  );

  return (
    <div className="lg-mt-3 lg-pt-3 lg-governance-report__comment-thread-box">
      {roots.map((c) => render(c, 0))}
      {canComment && (
        <div className="lg-mt-3">
          {replyTo && <div className="lg-fs-sm lg-text-muted lg-mb-1">Replying in this thread. <button type="button" className="lg-p-0 lg-text-brand lg-pointer lg-governance-report__comment-thread-btn" onClick={() => setReplyTo(null)}>Cancel the reply</button></div>}
          {form.banner}
          <label className="lg-label" htmlFor={form.id('body')}>Comment on “{roots[0]?.sectionHeading || 'this section'}”<RequiredMark /></label>
          <textarea {...form.require('body', 'Comment', text)} value={text} onChange={(e) => setText(e.target.value)} rows={2}
            placeholder="A question, or a change you want made — it stays against this section." className="lg-input lg-governance-report__comment-thread-textarea" />
          <div className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-wrap">
            <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
              <input type="checkbox" checked={kind === 'change_request'} onChange={(e) => setKind(e.target.checked ? 'change_request' : 'comment')} />
              This is a change I want made
            </label>
            <button {...form.saveButton(post, { busy })} className="lg-btn--sm">Post</button>
            {form.whyDisabled}
          </div>
        </div>
      )}
    </div>
  );
}


// ===========================================================================
//  Confidentiality (§6.4)
// ===========================================================================
function ConfidentialityPanel({ report, grounds, canEdit, onSave, busy }: {
  report: any; grounds: any[]; canEdit: boolean; onSave: (dto: any) => Promise<any>; busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [isConf, setIsConf] = useState(!!report.isConfidential);
  const [ground, setGround] = useState<string>(report.closureGroundId || '');
  const [reason, setReason] = useState<string>(report.confidentialReason || '');
  useEffect(() => { setIsConf(!!report.isConfidential); setGround(report.closureGroundId || ''); setReason(report.confidentialReason || ''); }, [report.isConfidential, report.closureGroundId, report.confidentialReason]);
  const g = grounds.find((x) => x.id === report.closureGroundId);

  return (
    <Panel title="Confidentiality" right={canEdit ? <button type="button" className="lg-btn--sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? 'Close' : 'Change'}</button> : undefined}>
      <PublicationEffect isConfidential={!!report.isConfidential} ground={g ? `${g.code} — ${g.shortName}` : null} reason={report.confidentialReason} />
      {open && canEdit && (
        <div className="lg-mt-3">
          <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mb-2">
            <input type="checkbox" checked={isConf} onChange={(e) => setIsConf(e.target.checked)} />
            This report is confidential
          </label>
          {isConf && (
            <>
              <label className="lg-label" htmlFor="conf-ground">Ground for closing the meeting</label>
              <select id="conf-ground" value={ground} onChange={(e) => setGround(e.target.value)} className="lg-input">
                <option value="">Choose a ground…</option>
                {grounds.map((x) => <option key={x.id} value={x.id}>{x.code} — {x.shortName}</option>)}
              </select>
              <label className="lg-label" htmlFor="conf-reason">Why it is in the public interest to close</label>
              <textarea id="conf-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="lg-input lg-governance-report__comment-thread-textarea" />
            </>
          )}
          <button type="button" className="lg-btn" disabled={busy}
            onClick={() => onSave({ isConfidential: isConf, closureGroundId: isConf ? ground : null, confidentialReason: isConf ? reason : null }).then(() => setOpen(false))}>
            Save
          </button>
        </div>
      )}
    </Panel>
  );
}

// ===========================================================================
//  Contributors (§6.2)
// ===========================================================================
function ContributorPanel({ report, canEdit, onAdd, onRemove, busy }: {
  report: any; canEdit: boolean; onAdd: (dto: any) => Promise<any>; onRemove: (id: string) => Promise<any>; busy: boolean;
}) {
  const [q, setQ] = useState('');
  const [people, setPeople] = useState<any[]>([]);
  const [picked, setPicked] = useState<any | null>(null);
  const [sectionId, setSectionId] = useState('');
  const [level, setLevel] = useState('write');
  useEffect(() => {
    if (q.trim().length < 2) { setPeople([]); return; }
    const h = setTimeout(() => { api.orgPeople(q.trim()).then(setPeople).catch(() => setPeople([])); }, 300);
    return () => clearTimeout(h);
  }, [q]);

  return (
    <Panel title="Contributors">
      {!report.contributors?.length && <div className="lg-fs-md lg-text-muted">Nobody else has been invited into this report.</div>}
      {report.contributors?.map((c: any) => (
        <div key={c.id} className="lg-flex lg-gap-2 lg-items-baseline lg-governance-report__contributor-panel-box">
          <div className="lg-flex-1">
            <div className="lg-fs-base lg-fw-600">{c.name}</div>
            <div className="lg-fs-sm lg-text-muted">
              {c.positionTitle || 'Staff'} · {c.sectionHeading ? `${c.sectionHeading} only` : 'the whole report'} · {c.access === 'read' ? 'read' : 'read and write'}
            </div>
          </div>
          {canEdit && <button type="button" className="lg-btn--sm" disabled={busy} onClick={() => onRemove(c.id)} aria-label={`Remove ${c.name} as a contributor`}>Remove</button>}
        </div>
      ))}
      {canEdit && (
        <div className="lg-mt-3">
          <label className="lg-label" htmlFor="contrib-q">Invite a contributor</label>
          {/* search-ok: this names a staff profile for the invitation; it is not
              a search over a list on this screen. */}
          <input id="contrib-q" value={q} onChange={(e) => { setQ(e.target.value); setPicked(null); }} placeholder="Search staff by name…" className="lg-input" />
          {!picked && people.slice(0, 6).map((p) => (
            <button key={p.id} type="button" className="lg-btn--sm lg-block lg-w-full lg-text-left lg-mt-1" onClick={() => { setPicked(p); setQ(p.name); }}>{p.name} — {p.positionTitle || 'staff'}</button>
          ))}
          {picked && (
            <>
              <label className="lg-label" htmlFor="contrib-section">Which section</label>
              <select id="contrib-section" value={sectionId} onChange={(e) => setSectionId(e.target.value)} className="lg-input">
                <option value="">The whole report</option>
                {report.sections.filter((s: any) => s.mayRead).map((s: any) => <option key={s.id} value={s.id}>{s.heading}</option>)}
              </select>
              <label className="lg-label" htmlFor="contrib-access">What they may do</label>
              <select id="contrib-access" value={level} onChange={(e) => setLevel(e.target.value)} className="lg-input">
                <option value="write">Read and write it</option>
                <option value="read">Read it only</option>
              </select>
              <div className="lg-hint lg-mb-2" >
                Invited to one section, {picked.name} sees that section and is told the rest of the report exists — they cannot read it.
              </div>
              <button type="button" className="lg-btn" disabled={busy}
                onClick={() => onAdd({ employeeId: picked.id, sectionId: sectionId || undefined, access: level }).then(() => { setPicked(null); setQ(''); setSectionId(''); })}>
                Invite {picked.name}
              </button>
            </>
          )}
        </div>
      )}
    </Panel>
  );
}

// ===========================================================================
//  The approval chain, and what each step actually requires
// ===========================================================================
function ApprovalChain({ report, access, onDecide, busy, isAuthor }: {
  report: any; access: GovAccess; busy: boolean; isAuthor: boolean;
  onDecide: (approvalId: string, decision: string, note: string) => Promise<any>;
}) {
  const [note, setNote] = useState('');
  const approvals: any[] = report.approvals || [];
  if (!approvals.length) {
    return <Panel title="Approvals">This report has not been submitted, so there is nobody it is waiting on. Submitting it creates the steps from your council's approval chain.</Panel>;
  }
  const round = Math.max(...approvals.map((a) => Number(a.round) || 1));
  const rounds = [...new Set(approvals.map((a) => Number(a.round) || 1))].sort((a, b) => b - a);
  // Only the step whose TURN it is can be decided. The chain runs in order and
  // the server refuses an out-of-order decision ("an earlier step has not been
  // decided yet"), so offering the buttons on every pending step is offering a
  // refusal — and on a two-step chain it is offering the authoriser their own
  // step before the reviewer has read the report.
  const nextId = approvals
    .filter((a) => Number(a.round) === round && a.status === 'pending')
    .sort((a, b) => a.stepNo - b.stepNo)[0]?.id;
  return (
    <>
      {rounds.map((r) => (
        <Panel key={r} title={rounds.length > 1 ? `Approvals — round ${r}${r === round ? ' (current)' : ''}` : 'Approvals'}>
          {approvals.filter((a) => Number(a.round) === r).sort((a, b) => a.stepNo - b.stepNo).map((a) => {
            const mine = a.id === nextId && !isAuthor && (a.stage === 'authorise' ? access.authorise : access.review);
            const isAuthorsOwn = isAuthor;
            return (
              <div key={a.id} className="lg-governance-report__approval-chain-box">
                <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap">
                  <strong className="lg-fs-base">{a.stepNo}. {a.name}</strong>
                  <Chip text={a.stage === 'authorise' ? 'Authorisation' : 'Review'} fg={INK} bg={BRAND_CHIP} />
                  <Chip text={String(a.status).replace(/_/g, ' ')}
                    fg={a.status === 'approved' ? OK : a.status === 'pending' ? WARN : a.status === 'changes_requested' ? DANGER : MUT}
                    bg={a.status === 'approved' ? OK_BG : a.status === 'pending' ? WARN_BG : a.status === 'changes_requested' ? DANGER_BG : NEUTRAL_BG} />
                </div>
                <div className="lg-fs-md lg-text-muted lg-mt-1">
                  {a.positionTitle ? `Reserved to ${a.positionTitle}. ` : ''}
                  {a.requiresManager ? 'Needs a manager on the organisation chart. ' : ''}
                  {a.requiresReportAuthoriser ? 'Needs a position the council has authorised to sign reports. ' : ''}
                  {a.minPurchaseLimit ? `Needs a delegation of at least ${money(a.minPurchaseLimit)} — this report's own financial impact. ` : ''}
                  {a.decidedAt ? `Decided by ${a.decidedByName || 'an officer'}${a.decidedPositionTitle ? `, ${a.decidedPositionTitle}` : ''} on ${fmtDateTime(a.decidedAt)}${a.decidedVia && a.decidedVia !== 'self' ? ` (as ${a.decidedVia.replace(/_/g, ' ')})` : ''}.` : ''}
                </div>
                {a.note && <div className="lg-fs-md lg-mt-1 lg-p-2 lg-pre-wrap lg-governance-report__section-card-panel">{a.note}</div>}
                {a.status === 'pending' && (
                  isAuthorsOwn ? (
                    <div className="lg-fs-md lg-text-muted lg-mt-2">You wrote this report, so you cannot also review or authorise it. Somebody else has to.</div>
                  ) : mine ? (
                    <div className="lg-mt-2">
                      <label className="lg-label" htmlFor={`note-${a.id}`}>Your note (kept with the decision)</label>
                      <textarea id={`note-${a.id}`} value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="lg-input lg-governance-report__comment-thread-textarea" />
                      <div className="lg-flex lg-gap-2 lg-wrap">
                        {DECISIONS.map((d) => (
                          <button key={d.key} type="button" disabled={busy} className="lg-btn--ghost lg-governance-report__button-i10" style={cssVars({ '--lg-governance-report-i10-border-color': cssPx(d.tone), '--lg-governance-report-i10-color': cssPx(d.tone) })}
                            onClick={() => onDecide(a.id, d.key, note).then(() => setNote(''))}>{d.label}</button>
                        ))}
                      </div>
                    </div>
                  ) : a.id !== nextId ? (
                    <div className="lg-fs-md lg-text-muted lg-mt-2">
                      Not yet. An earlier step in the chain has still to be decided.
                    </div>
                  ) : (
                    <div className="lg-fs-md lg-text-muted lg-mt-2">
                      Waiting for {a.stage === 'authorise' ? 'an authoriser' : 'a reviewer'}. You do not hold the {a.stage === 'authorise' ? 'governance.authorise' : 'governance.review'} permission, so this step is not yours to decide.
                    </div>
                  )
                )}
              </div>
            );
          })}
        </Panel>
      ))}
    </>
  );
}

// ===========================================================================
//  Submit / withdraw / ready for agenda / the late-item exception
// ===========================================================================
function WorkflowActions({ report, meeting, access, busy, isAuthor, missingMandatory, nextStep, onSubmit, onWithdraw, onReady, onLateException, onError }: {
  report: any; meeting: any; access: GovAccess; busy: boolean; isAuthor: boolean; missingMandatory: any[]; nextStep: any;
  onSubmit: () => Promise<any>; onWithdraw: (reason: string) => Promise<any>; onReady: () => Promise<any>;
  onLateException: (reason: string) => Promise<any>; onError: (m: string) => void;
}) {
  const [withdrawing, setWithdrawing] = useState(false);
  const [reason, setReason] = useState('');
  const [lateNeeded, setLateNeeded] = useState<string | null>(null);
  const [lateReason, setLateReason] = useState('');
  const mayAct = (isAuthor || report.access?.role === 'governance') && access.edit;
  const cutoffPassed = meeting?.businessPaperCutoffAt ? Date.now() > new Date(meeting.businessPaperCutoffAt).getTime() : false;
  // THE EXCEPTION IS OFFERED BEFORE ANYBODY IS REFUSED. It used to appear only
  // after "Place on the agenda" came back with LATE_ITEM_EXCEPTION_REQUIRED —
  // which meant the one person who can sign it could never see it, because the
  // General Manager's role does not carry governance.edit and their attempt was
  // refused for a different reason first. A late item is a deliberate act by a
  // delegate; the screen says so as soon as the report is authorised and the
  // paper has closed, to whoever is looking.
  const needsException = !!report.meetingId && cutoffPassed && !report.lateException
    && (report.status === 'authorised' || report.status === 'ready_for_agenda');

  const tryReady = async () => {
    try { await onReady(); setLateNeeded(null); }
    catch (e: any) {
      if (errCode(e) === 'LATE_ITEM_EXCEPTION_REQUIRED') setLateNeeded(errText(e));
    }
  };

  return (
    <Panel title="What happens next">
      {report.status === 'draft' || report.status === 'changes_requested' || report.status === 'withdrawn' ? (
        <>
          <p className="lg-fs-md lg-mt-0">
            {missingMandatory.length
              ? `${missingMandatory.length} section${missingMandatory.length === 1 ? '' : 's'} your council marks mandatory ${missingMandatory.length === 1 ? 'is' : 'are'} still empty: ${missingMandatory.map((s: any) => s.heading).join(', ')}. The server will refuse the submission until they are filled in.`
              : 'Submitting sends this report to your council’s approval chain — a manager review, then authorisation by a position with the delegation this report needs.'}
          </p>
          {mayAct && <button type="button" className="lg-btn" disabled={busy} onClick={onSubmit}>Submit for review</button>}
        </>
      ) : null}

      {(report.status === 'in_review' || report.status === 'awaiting_authorisation') && (
        <p className="lg-fs-md lg-mt-0">
          This report is with {nextStep ? nextStep.name.toLowerCase() : 'its approver'}. Content editing is still open until it is authorised — after that it is locked.
        </p>
      )}

      {report.status === 'authorised' && (
        <>
          <p className="lg-fs-md lg-mt-0">
            Authorised and locked. It can go on the agenda for {meeting?.title || 'its meeting'}{cutoffPassed ? ', but the business paper has already closed' : ''}.
          </p>
          {/* Also left disabled deliberately: the sentence immediately above it
              says why, the meeting is not a field on this screen (it is set on
              the report's own details), and there is nowhere to move the cursor
              to. */}
          {!report.meetingId && <div className="lg-hint lg-mb-2" >This report is not tagged for a meeting yet, so there is no agenda to place it on.</div>}
          {mayAct && <button type="button" className="lg-btn" title="Tag this report for a meeting first." disabled={busy || !report.meetingId} onClick={tryReady}>Place on the agenda</button>}
        </>
      )}

      {(report.status === 'ready_for_agenda' || report.status === 'on_agenda') && (
        <p className="lg-fs-md lg-mt-0">
          {report.status === 'on_agenda' ? 'This report is on the compiled agenda.' : 'Ready for the agenda — it will be pulled in the next time the agenda is compiled.'}
        </p>
      )}

      {/* ---- THE LATE-ITEM EXCEPTION -------------------------------------
          Shown only after the server has refused, and shown as what it is: a
          signature that sets the council's own deadline aside, with a reason
          that is read at audit. It is deliberately not a checkbox on the
          "Place on the agenda" button. */}
      {(lateNeeded || needsException) && (
        <div className="lg-mt-3 lg-p-4 lg-mb-4 lg-governance-report__workflow-actions-card">
          <strong className="lg-text-warning">The business paper has closed</strong>
          <p className="lg-fs-md lg-pre-wrap">
            {lateNeeded || `The business paper for ${meeting?.title || 'this meeting'} closed at ${fmtDateTime(meeting?.businessPaperCutoffAt)}. This report can only go on the agenda with a late-item exception signed by the General Manager or their delegate — which is a logged act, with a reason that is read at audit, not an override.`}
          </p>
          {access.lateItem ? (
            <>
              <label className="lg-label" htmlFor="late-reason">Why the deadline is being set aside</label>
              <textarea id="late-reason" value={lateReason} onChange={(e) => setLateReason(e.target.value)} rows={3} className="lg-input lg-governance-report__comment-thread-textarea"
                placeholder="This goes on the record with your name and your position, and it is read at audit." />
              <div className="lg-hint lg-mb-2" >
                Holding the permission is not enough on its own — your POSITION on the organisation chart also has to carry the late-item delegation, and the server checks that.
              </div>
              <button type="button" className="lg-btn" disabled={busy || lateReason.trim().length < 10}
                /* DELIBERATE swallow: `run` in the parent has already put the
                   server's refusal on the panel and rethrown so this handler
                   does not clear the reason box. There is nothing left to say
                   here, only a rejection to stop. */
                onClick={() => onLateException(lateReason.trim()).then(() => { setLateNeeded(null); setLateReason(''); }).catch(() => {})}>
                Sign the late-item exception
              </button>
              <div className="lg-hint lg-mt-2" >
                Signing does not place the report on the agenda. The author or the governance team does that afterwards, and both acts stay on the record separately.
              </div>
            </>
          ) : (
            <p className="lg-fs-md lg-text-muted">
              You cannot sign a late-item exception. Ask the General Manager or their delegate — the signature is theirs, and it is recorded against their position.
            </p>
          )}
        </div>
      )}

      {report.lateException && (
        <div className="lg-mt-3 lg-p-4 lg-mb-4 lg-governance-report__report-editor-card-3">
          <strong>Late-item exception</strong>
          <div className="lg-fs-md lg-mt-1">
            Signed by {report.lateException.approvedByName} ({report.lateException.approverTitle}) on {fmtDateTime(report.lateException.approvedAt)}.
          </div>
          <div className="lg-fs-md lg-mt-2 lg-pre-wrap">{report.lateException.reason}</div>
        </div>
      )}

      {/* ---- Withdrawal: the only door out of the lock, and a loud one ---- */}
      {mayAct && report.status !== 'draft' && report.status !== 'withdrawn' && report.status !== 'resolved' && (
        <div className="lg-mt-4 lg-pt-3 lg-governance-report__comment-thread-box">
          {!withdrawing ? (
            <button type="button" className="lg-btn--ghost lg-governance-report__workflow-actions-btn" onClick={() => setWithdrawing(true)}>Withdraw this report</button>
          ) : (
            <>
              <label className="lg-label" htmlFor="wd-reason">Why it is being withdrawn</label>
              <textarea id="wd-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="lg-input lg-governance-report__comment-thread-textarea" />
              <div className="lg-hint lg-mb-2" >
                Withdrawing unlocks the report for editing, takes it off any agenda it is on, supersedes its pending approvals and is written into the audit trail with your reason. It has to be submitted again afterwards.
              </div>
              <div className="lg-flex lg-gap-2">
                <button type="button" className="lg-btn lg-governance-report__workflow-actions-btn-2" disabled={busy || reason.trim().length < 5}
                  /* DELIBERATE swallow, as above: the refusal is already shown
                     by `run`, and the reason typed here is kept. */
                  onClick={() => onWithdraw(reason.trim()).then(() => { setWithdrawing(false); setReason(''); }).catch(() => {})}>Withdraw</button>
                <button type="button" className="lg-btn--ghost" onClick={() => setWithdrawing(false)}>Cancel</button>
              </div>
            </>
          )}
        </div>
      )}
    </Panel>
  );
}

// ===========================================================================
//  Version history and the diff (§6.2)
// ===========================================================================
export function VersionHistory({ reportId, report, canDiff, onError }: {
  reportId: string; report: any; canDiff: boolean; onError: (m: string) => void;
}) {
  const [versions, setVersions] = useState<any[]>([]);
  const [from, setFrom] = useState<number | ''>('');
  const [to, setTo] = useState<number | ''>('');
  const [diff, setDiff] = useState<GovReportDiff | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    gov.versions(reportId).then((v) => {
      setVersions(v);
      if (v.length >= 2) { setFrom(v[v.length - 2].versionNo); setTo(v[v.length - 1].versionNo); }
    }).catch((e) => onError(errText(e)));
  }, [reportId, onError]);

  const compare = useCallback(async (a: number, b: number) => {
    setBusy(true);
    try { setDiff(await gov.diff(reportId, a, b)); }
    catch (e: any) { onError(errText(e)); setDiff(null); }
    finally { setBusy(false); }
  }, [reportId, onError]);

  useEffect(() => { if (canDiff && from !== '' && to !== '' && from !== to) compare(Number(from), Number(to)); }, [from, to, canDiff, compare]);

  return (
    <div className="lg-flex lg-gap-4 lg-wrap lg-items-start">
      <div className="lg-governance-report__div-i2">
        <Panel title={`Versions (${versions.length})`}>
          <ol className="lg-m-0 lg-p-0 lg-governance-report__version-history-list">
            {[...versions].reverse().map((v) => (
              <li key={v.versionNo} className="lg-governance-report__contributor-panel-box">
                <div className="lg-flex lg-gap-2 lg-items-baseline">
                  <Chip text={`v${v.versionNo}`} fg={INK} bg={BRAND_CHIP} />
                  <span className="lg-fs-md">{v.reason}</span>
                </div>
                <div className="lg-fs-sm lg-text-muted lg-mt-1">{v.byName || 'the system'} · {fmtDateTime(v.createdAt)}</div>
              </li>
            ))}
          </ol>
        </Panel>
      </div>
      <div className="lg-governance-report__div-i1">
        {!canDiff ? (
          <Panel title="Compare two versions">
            A diff shows the whole report, so it needs access to the whole report. You have been given particular sections.
          </Panel>
        ) : (
          <Panel title="Compare two versions" right={busy ? <span className="lg-fs-sm lg-text-muted">Comparing…</span> : undefined}>
            <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-3">
              <div>
                <label className="lg-label" htmlFor="diff-from">From version</label>
                <select id="diff-from" value={from} onChange={(e) => setFrom(Number(e.target.value))} className="lg-input lg-governance-report__version-history-select">
                  {versions.map((v) => <option key={v.versionNo} value={v.versionNo}>v{v.versionNo} — {v.reason}</option>)}
                </select>
              </div>
              <div>
                <label className="lg-label" htmlFor="diff-to">To version</label>
                <select id="diff-to" value={to} onChange={(e) => setTo(Number(e.target.value))} className="lg-input lg-governance-report__version-history-select">
                  {versions.map((v) => <option key={v.versionNo} value={v.versionNo}>v{v.versionNo} — {v.reason}</option>)}
                </select>
              </div>
            </div>
            {diff ? <DiffView diff={diff} /> : <div className="lg-text-muted lg-fs-md">Choose two versions to compare. Any two — they do not have to be consecutive.</div>}
          </Panel>
        )}
      </div>
    </div>
  );
}

/**
 * The diff, made to be READ.
 *
 * A reviewer's question is "what changed, and does it change my mind?", so:
 * sections that did not change collapse to one line rather than filling the
 * screen; a changed section shows its lines in order with the removed ones
 * struck through above the added ones; and the two counts sit in the section's
 * own heading so a long report can be skimmed for where the work happened.
 * Colour is never the only signal — every line carries + / − / a space, so this
 * reads correctly in monochrome and to a screen reader.
 */
export function DiffView({ diff }: { diff: GovReportDiff }) {
  const changed = diff.sections.filter((s) => s.status !== 'unchanged');
  const unchanged = diff.sections.filter((s) => s.status === 'unchanged');
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-center lg-mb-3">
        <Chip text={`v${diff.from} → v${diff.to}`} fg={INK} bg={BRAND_CHIP} />
        <Chip text={`${diff.totals.sectionsChanged} section${diff.totals.sectionsChanged === 1 ? '' : 's'} changed`} fg={MUT} bg={NEUTRAL_BG} />
        <Chip text={`+${diff.totals.added} lines`} fg={OK} bg={OK_BG} />
        <Chip text={`−${diff.totals.removed} lines`} fg={DANGER} bg={DANGER_BG} />
      </div>
      {diff.titleChanged && (
        <div className="lg-p-4 lg-mb-4 lg-governance-report__report-editor-card-3">
          <strong>The title changed.</strong>
          <div className="lg-fs-md lg-mt-1"><span aria-hidden="true">− </span><s>{diff.fromTitle}</s></div>
          <div className="lg-fs-md"><span aria-hidden="true">+ </span>{diff.toTitle}</div>
        </div>
      )}
      {diff.confidentialityChanged && (
        <div className="lg-p-4 lg-mb-4 lg-governance-report__report-editor-card-2">
          <strong className="lg-governance-report__report-editor-strong">The confidentiality of this report changed between these two versions.</strong>{' '}
          That changes what is published — check the public and confidential business papers before this goes out.
        </div>
      )}
      {!changed.length && <div className="lg-text-muted lg-fs-md">Nothing changed between these two versions.</div>}
      {changed.map((s) => (
        <section key={s.code} className="lg-p-4 lg-mb-4 lg-governance-report__diff-view-section">
          <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap lg-mb-2">
            <h3 className="lg-m-0 lg-fs-base lg-fw-800">{s.heading}</h3>
            <Chip text={s.status} fg={s.status === 'added' ? OK : s.status === 'removed' ? DANGER : MUT} bg={s.status === 'added' ? OK_BG : s.status === 'removed' ? DANGER_BG : NEUTRAL_BG} />
            {!!s.addedLines && <Chip text={`+${s.addedLines}`} fg={OK} bg={OK_BG} />}
            {!!s.removedLines && <Chip text={`−${s.removedLines}`} fg={DANGER} bg={DANGER_BG} />}
          </div>
          {s.note && <div className="lg-fs-md lg-text-muted">{s.note}</div>}
          {s.lines && (
            <div className="lg-fs-base lg-governance-report__section-card-text">
              {s.lines.map((l, i) => (
                <div key={i} className={`lg-flex lg-gap-2 lg-governance-report__diff-view-block lg-governance-report__div-i13 ${(l.op === 'removed') ? 'lg-governance-report__div-i13--v1a' : 'lg-governance-report__div-i13--v1b'}`} style={cssVars({ '--lg-governance-report-i13-background': cssPx(l.op === 'added' ? OK_BG : l.op === 'removed' ? DANGER_BG : 'transparent'), '--lg-governance-report-i13-color': cssPx(l.op === 'added' ? OK : l.op === 'removed' ? DANGER : INK) })}>
                  <span aria-hidden="true" className="lg-shrink-0 lg-fw-700 lg-governance-report__diff-view-text">{l.op === 'added' ? '+' : l.op === 'removed' ? '−' : ''}</span>
                  <span className="lg-pre-wrap">
                    <span className="lg-sr-only lg-governance-report__diff-view-text-2">{l.op === 'added' ? 'Added: ' : l.op === 'removed' ? 'Removed: ' : ''}</span>{l.text}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      ))}
      {!!unchanged.length && (
        <div className="lg-fs-md lg-text-muted lg-mt-2">
          Unchanged: {unchanged.map((s) => s.heading).join(', ')}.
        </div>
      )}
    </div>
  );
}


// ===========================================================================
//  Creating a report
// ===========================================================================
export function NewReportDrawer({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [meetingId, setMeetingId] = useState('');
  const [financial, setFinancial] = useState('');
  const [isConf, setIsConf] = useState(false);
  const [ground, setGround] = useState('');
  const [reason, setReason] = useState('');
  const [templates, setTemplates] = useState<any[]>([]);
  const [meetings, setMeetings] = useState<any[]>([]);
  const [grounds, setGrounds] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleForm = useDialogForm();

  useEffect(() => {
    /* All three swallowed on the form that CREATES a report. No templates
       leaves the report built from nothing, no meetings means it is written for
       no meeting, and no s10A grounds means a report marked confidential with
       no ground under the Act. */
    gov.templates().then((t) => { setTemplates(t); setTemplateId(t.find((x: any) => x.isDefault)?.id || t[0]?.id || ''); }).catch((e) => setErr(`The report templates could not be loaded, so none can be chosen. ${errText(e)}`));
    gov.meetings().then((m) => setMeetings(m.filter((x: any) => !x.minutesPublishedAt))).catch((e) => setErr(`The meetings could not be loaded, so this report cannot be written for one. ${errText(e)}`));
    gov.closureGrounds().then(setGrounds).catch((e) => setErr(`The s10A closure grounds could not be loaded, so none can be chosen. ${errText(e)}`));
  }, []);

  const create = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await gov.createReport({
        title: title.trim(), templateId: templateId || undefined, meetingId: meetingId || undefined,
        financialImpact: financial === '' ? undefined : Number(financial),
        isConfidential: isConf, closureGroundId: isConf ? ground : undefined, confidentialReason: isConf ? reason : undefined,
      });
      onCreated(r.id);
    } catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  };

  const chosen = meetings.find((m) => m.id === meetingId);
  return (
    <Drawer title="New report to council" onClose={onClose} width={620}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {titleForm.whyDisabled}
        <button {...titleForm.saveButton(create, { busy })} className="lg-btn">Create the report</button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {titleForm.banner}
      <div className="lg-field">
        <label className="lg-label" htmlFor={titleForm.id('title')}>Report title<RequiredMark /></label>
        <input {...titleForm.require('title', 'Report title', title)} value={title} onChange={(e) => setTitle(e.target.value)} className="lg-input" />
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="nr-template">Template</label>
        <select id="nr-template" value={templateId} onChange={(e) => setTemplateId(e.target.value)} className="lg-input">
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <div className="lg-hint">The template's sections are copied into this report, so editing the template next year cannot rewrite a report that has already been authorised.</div>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="nr-meeting">Meeting</label>
        <select id="nr-meeting" value={meetingId} onChange={(e) => setMeetingId(e.target.value)} className="lg-input">
          <option value="">Not tagged for a meeting yet</option>
          {meetings.map((m) => <option key={m.id} value={m.id}>{m.title} — {fmtDate(m.meetingDate)}</option>)}
        </select>
        {chosen?.businessPaperCutoffAt && (
          <div className="lg-hint">The business paper for that meeting closes {fmtDateTime(chosen.businessPaperCutoffAt)}.</div>
        )}
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="nr-fin">Financial impact (optional)</label>
        <input id="nr-fin" type="number" value={financial} onChange={(e) => setFinancial(e.target.value)} className="lg-input" />
        <div className="lg-hint">A report carrying a number needs a signature whose delegation on the organisation chart actually covers it.</div>
      </div>
      <div className="lg-field">
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
          <input type="checkbox" checked={isConf} onChange={(e) => setIsConf(e.target.checked)} />
          This report is confidential
        </label>
      </div>
      {isConf && (
        <>
          <div className="lg-field">
            <label className="lg-label" htmlFor="nr-ground">Ground for closing the meeting</label>
            <select id="nr-ground" value={ground} onChange={(e) => setGround(e.target.value)} className="lg-input">
              <option value="">Choose a ground…</option>
              {grounds.map((g) => <option key={g.id} value={g.id}>{g.code} — {g.shortName}</option>)}
            </select>
          </div>
          <div className="lg-field">
            <label className="lg-label" htmlFor="nr-reason">Why closing is in the public interest</label>
            <textarea id="nr-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="lg-input lg-governance-report__comment-thread-textarea" />
          </div>
          <PublicationEffect isConfidential ground={grounds.find((g) => g.id === ground) ? `${grounds.find((g) => g.id === ground).code} — ${grounds.find((g) => g.id === ground).shortName}` : null} reason={reason} />
        </>
      )}
    </Drawer>
  );
}
