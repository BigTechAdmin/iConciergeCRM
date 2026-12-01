import { useEffect, useState } from 'react';
import { mkt45Api } from './api';
import { fmtDateTime, useFlash, StatusChip, type StatusTone, cssVars } from './ui';
import { DataGrid } from './DataGrid';
import { useConfirm } from './Dialog';
import { ScreenTabs } from './ScreenTabs';
import { KpiTiles } from './DashKit';
import './styles/screens/signing45.css';

/** A tile opens the part of the screen that breaks its number down. */
const goTo = (id: string) => () => { try { document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch { /* no document */ } };

/* =============================================================================
 * MAIL-OUTS: APPROVAL, NEWSLETTERS AND DELIVERABILITY (build 45: MKT-02,
 * MKT-04, MKT-05), under Community Engagement.
 *
 * CampaignWorkflow sits inside the mail-out drawer: who approves it, the
 * newsletter blocks, a preview, a test to the seed list, scheduling and, once
 * sent, the results with the click map. MailSettings is its own tab: the
 * approval rules, tracking and its notice, the seed list, the bounce mailbox
 * and provider webhooks, the domain check, the suppression list and engagement.
 * ===========================================================================*/

const STATUS: Record<string, { label: string; tone: StatusTone }> = {
  draft: { label: 'Draft', tone: 'neutral' }, submitted: { label: 'Waiting for approval', tone: 'waiting' }, returned: { label: 'Returned for changes', tone: 'warning' },
  approved: { label: 'Approved', tone: 'good' }, scheduled: { label: 'Scheduled', tone: 'progress' }, sent: { label: 'Sent', tone: 'good' },
};
const BLOCKS: Record<string, string> = { heading: 'Heading', text: 'Text', image: 'Picture', button: 'Button', event_list: 'Coming events', news_item: 'News item' };
const ACTION: Record<string, string> = { submitted: 'Submitted', approved: 'Approved', returned: 'Returned', scheduled: 'Scheduled', test_sent: 'Test sent', comment: 'Note' };

export function CampaignStatus({ status }: { status: string }) {
  return <StatusChip tone={STATUS[status]?.tone || 'neutral'} label={STATUS[status]?.label || status} />;
}

export function CampaignWorkflow({ campaign, can, onChanged }: { campaign: any; can: (p: string) => boolean; onChanged: () => void }) {
  const id = campaign.id as string;
  const sent = campaign.status === 'sent';
  const canEdit = can('community.edit'); const canSend = can('community.send'); const canApprove = can('community.approve');
  const [comments, setComments] = useState<any[]>([]);
  const [blocks, setBlocks] = useState<any[]>(campaign.blocks || []);
  const [pv, setPv] = useState<{ subject: string; html: string } | null>(null);
  const [stats, setStats] = useState<any>(null);
  const [when, setWhen] = useState('');
  const [extra, setExtra] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  const loadComments = () => mkt45Api.comments(id).then(setComments).catch(() => setComments([]));
  useEffect(() => { loadComments(); if (sent) mkt45Api.stats(id).then(setStats).catch((e) => setProblem(e.message)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id, campaign.status]);
  const run = async (fn: () => Promise<any>, done: string | ((r: any) => string)) => {
    try { const r = await fn(); setFlash(typeof done === 'string' ? done : done(r)); setProblem(null); loadComments(); onChanged(); } catch (e: any) { setProblem(e.message); }
  };
  const submit = () => confirm.ask({ title: 'Submit for approval?', consequence: 'An approver is told it is waiting. Changing it after this sends it back to draft.', confirmLabel: 'Submit', reason: { label: 'A note for the approver (optional)', required: false } })
    .then((note) => { if (note !== null) run(() => mkt45Api.submit(id, note || undefined), 'Submitted for approval.'); });
  const decide = (decision: 'approve' | 'return') => confirm.ask(decision === 'approve'
    ? { title: 'Approve this mail-out?', consequence: 'It can then be sent or scheduled.', confirmLabel: 'Approve', reason: { label: 'Comment (optional)', required: false } }
    : { title: 'Return it for changes?', consequence: 'It goes back to the writer with your comment.', confirmLabel: 'Return', reason: { label: 'What needs changing', required: true, requiredMessage: 'Say what needs changing.' } })
    .then((c) => { if (c !== null) run(() => mkt45Api.decide(id, decision, c || undefined), decision === 'approve' ? 'Approved.' : 'Returned to the writer.'); });
  const moveBlock = (i: number, d: number) => { const b = [...blocks]; const j = i + d; if (j < 0 || j >= b.length) return; [b[i], b[j]] = [b[j], b[i]]; setBlocks(b); };
  const setBlock = (i: number, patch: any) => setBlocks(blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const upload = (i: number, file: File | undefined) => {
    if (!file) return;
    const r = new FileReader();
    r.onload = () => mkt45Api.uploadImage(id, { contentType: file.type, dataBase64: String(r.result).split(',')[1] || '', alt: blocks[i].alt }).then((x) => setBlock(i, { imageId: x.id })).catch((e) => setProblem(e.message));
    r.readAsDataURL(file);
  };
  return (
    <div className="lg-mt-4">
      {flashRegion}{confirm.node}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <div className="lg-group-head">Approval</div>
      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-2">
        <CampaignStatus status={campaign.status} />
        {campaign.scheduledFor && campaign.status === 'scheduled' && <span className="lg-fs-md">to go {fmtDateTime(campaign.scheduledFor)}</span>}
        {canEdit && ['draft', 'returned'].includes(campaign.status) && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={submit}>Submit for approval</button>}
        {canApprove && campaign.status === 'submitted' && <><button type="button" className="lg-btn lg-btn--sm" onClick={() => decide('approve')}>Approve</button><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => decide('return')}>Return for changes</button></>}
      </div>
      {canSend && ['draft', 'approved'].includes(campaign.status) && <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-2">
        <label className="lg-label" htmlFor="mkt45-when">Send at</label>
        <input id="mkt45-when" type="datetime-local" className="lg-input lg-frm45__auto" value={when} onChange={(e) => setWhen(e.target.value)} />
        <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => { if (!when) { setProblem('Choose when it goes.'); return; } run(() => mkt45Api.schedule(id, new Date(when).toISOString()), 'Scheduled.'); }}>Schedule</button>
      </div>}
      {comments.length > 0 && <ul className="lg-sign45__parties">{comments.map((c, i) => <li key={i}>{fmtDateTime(c.at)} {ACTION[c.action] || c.action}{c.by ? ` by ${c.by}` : ''}{c.body ? `: ${c.body}` : ''}</li>)}</ul>}

      {campaign.kind === 'newsletter' && <>
        <div className="lg-group-head lg-mt-4">Newsletter blocks</div>
        <div className="lg-hint lg-mb-2">Build the newsletter from blocks. Saving the blocks replaces the body above with the designed version.</div>
        {blocks.map((b, i) => (
          <div key={i} className="lg-mkt45__block">
            <div className="lg-mkt45__block-head"><span>{BLOCKS[b.type]}</span>
              {!sent && <span className="lg-flex lg-gap-1"><button type="button" className="lg-btn--ghost lg-btn--sm" aria-label="Move up" onClick={() => moveBlock(i, -1)}>Up</button><button type="button" className="lg-btn--ghost lg-btn--sm" aria-label="Move down" onClick={() => moveBlock(i, 1)}>Down</button><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setBlocks(blocks.filter((_, j) => j !== i))}>Remove</button></span>}</div>
            {(b.type === 'heading' || b.type === 'text') && (b.type === 'heading' ? <input className="lg-input" aria-label="Heading" disabled={sent} value={b.text || ''} onChange={(e) => setBlock(i, { text: e.target.value })} /> : <textarea className="lg-input" aria-label="Text" rows={4} disabled={sent} value={b.text || ''} onChange={(e) => setBlock(i, { text: e.target.value })} />)}
            {b.type === 'image' && <div className="lg-mkt45__grid2"><div><input type="file" accept="image/png,image/jpeg" disabled={sent} aria-label="Picture" onChange={(e) => upload(i, e.target.files?.[0])} />{b.imageId && <div className="lg-hint">Picture uploaded.</div>}</div><input className="lg-input" aria-label="Description of the picture" placeholder="Describe the picture" disabled={sent} value={b.alt || ''} onChange={(e) => setBlock(i, { alt: e.target.value })} /></div>}
            {b.type === 'button' && <div className="lg-mkt45__grid2"><input className="lg-input" aria-label="Button words" disabled={sent} value={b.label || ''} onChange={(e) => setBlock(i, { label: e.target.value })} /><input className="lg-input" aria-label="Web address" placeholder="https://" disabled={sent} value={b.url || ''} onChange={(e) => setBlock(i, { url: e.target.value })} /></div>}
            {b.type === 'event_list' && <div className="lg-mkt45__grid2"><input className="lg-input" aria-label="Title" disabled={sent} value={b.title || ''} onChange={(e) => setBlock(i, { title: e.target.value })} /><input className="lg-input" type="number" min={1} max={10} aria-label="How many events" disabled={sent} value={b.count || 3} onChange={(e) => setBlock(i, { count: Number(e.target.value) })} /></div>}
            {b.type === 'news_item' && <><input className="lg-input lg-mb-2" aria-label="Title" disabled={sent} value={b.title || ''} onChange={(e) => setBlock(i, { title: e.target.value })} /><textarea className="lg-input lg-mb-2" aria-label="Story" rows={3} disabled={sent} value={b.text || ''} onChange={(e) => setBlock(i, { text: e.target.value })} /><input className="lg-input" aria-label="Read more address" placeholder="https://" disabled={sent} value={b.url || ''} onChange={(e) => setBlock(i, { url: e.target.value })} /></>}
          </div>
        ))}
        {!sent && canEdit && <div className="lg-flex lg-gap-2 lg-wrap">
          {Object.entries(BLOCKS).map(([k, l]) => <button key={k} type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setBlocks([...blocks, { type: k }])}>+ {l}</button>)}
          <button type="button" className="lg-btn lg-btn--sm" onClick={() => run(() => mkt45Api.saveBlocks(id, blocks), 'Newsletter saved.')}>Save the blocks</button>
        </div>}
      </>}

      <div className="lg-group-head lg-mt-4">Preview and test</div>
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
        <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => mkt45Api.preview(id).then(setPv).catch((e) => setProblem(e.message))}>Preview</button>
        {canSend && <><input className="lg-input lg-frm45__auto" aria-label="Also send the test to" placeholder="Also send the test to (optional)" value={extra} onChange={(e) => setExtra(e.target.value)} />
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => run(() => mkt45Api.test(id, extra.split(/[,;\s]+/).filter(Boolean)), (r: any) => (r.sent ? `Test sent to ${r.sent} address(es).` : `The test was not sent: ${r.reason || 'every address was withheld'}.`))}>Send a test to the seed list</button></>}
      </div>
      {pv && <><div className="lg-fs-md lg-mt-2"><b>Subject:</b> {pv.subject}</div><iframe title="Preview of the email" sandbox="" srcDoc={pv.html} className="lg-mkt45__preview lg-mt-2" /></>}

      {sent && stats && <>
        <div id="mkt45-seg" className="lg-group-head lg-mt-4">Results</div>
        {stats.trackingNote && <div className="lg-hint lg-mb-2">{stats.trackingNote}</div>}
        <KpiTiles items={[
          { label: 'Delivered', onClick: goTo('mkt45-seg'), value: stats.totals.delivered, context: `of ${stats.totals.recipients}` },
          { label: 'Opened', onClick: goTo('mkt45-seg'), value: stats.campaign.tracked ? stats.totals.opened : 'Not tracked' },
          { label: 'Clicked', onClick: goTo('mkt45-clicks'), value: stats.campaign.tracked ? stats.totals.clicked : 'Not tracked' },
          { label: 'Bounced', onClick: goTo('mkt45-seg'), value: stats.totals.bounced, severity: stats.totals.bounced ? 'warn' : undefined },
          { label: 'Unsubscribed', onClick: goTo('mkt45-seg'), value: stats.totals.unsubscribed },
        ]} />
        <DataGrid gridId="mkt45:by-segment" error={null} rows={stats.bySegment}
          columns={[{ key: 'segment', label: 'List' }, { key: 'recipients', label: 'Sent to', align: 'right' }, { key: 'delivered', label: 'Delivered', align: 'right' }, { key: 'opened', label: 'Opened', align: 'right' }, { key: 'clicked', label: 'Clicked', align: 'right' }, { key: 'bounced', label: 'Bounced', align: 'right' }, { key: 'unsubscribed', label: 'Unsubscribed', align: 'right' }]}
          actions={[{ label: 'Filler', hide: () => true, onClick: () => null }]}
          empty="Each list the mail-out went to has a row here, once it is sent." />
        <h4 id="mkt45-clicks" className="lg-fs-md lg-mt-3">Click map</h4>
        <DataGrid gridId="mkt45:clicks" error={null} rows={stats.clickMap}
          columns={[{ key: 'text', label: 'Link', render: (r: any) => r.text || r.url }, { key: 'url', label: 'Goes to' }, { key: 'people', label: 'People', align: 'right' }, { key: 'clicks', label: 'Clicks', align: 'right' },
            { key: 'share', label: 'Share', render: (r: any) => { const top = Math.max(1, ...stats.clickMap.map((x: any) => x.clicks)); return <div className="lg-frm45__barwrap"><div className="lg-frm45__bar" style={cssVars({ '--lg-bar-w': `${Math.round((r.clicks / top) * 100)}%` })} /></div>; } }]}
          actions={[{ label: 'Filler', hide: () => true, onClick: () => null }]}
          empty="No link in this mail-out. Each web address in it gets a row, counted while tracking is on." />
      </>}
    </div>
  );
}

/* ---- The Mail-out Settings tab -------------------------------------------- */
export function MailSettings({ can }: { can: (p: string) => boolean }) {
  return <ScreenTabs remember="mkt45" tabs={[
    { key: 'rules', label: 'Approval and Tracking', render: () => <Rules canSend={can('community.send')} /> },
    { key: 'domain', label: 'Domain Check', render: () => <DomainCheck canSend={can('community.send')} /> },
    { key: 'suppress', label: 'Suppression List', render: () => <Suppressions canSend={can('community.send')} /> },
    { key: 'engage', label: 'Engagement', render: () => <Engagement /> },
  ]} />;
}

function Rules({ canSend }: { canSend: boolean }) {
  const [s, setS] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  useEffect(() => { mkt45Api.settings().then(setS).catch((e) => setProblem(e.message)); }, []);
  if (!s) return problem ? <div className="lg-err" role="alert">{problem}</div> : <div className="lg-text-muted">Loading…</div>;
  const set = (k: string, v: any) => setS({ ...s, [k]: v });
  const save = async () => { try { setS(await mkt45Api.saveSettings({ ...s, seedList: String(s.seedListText ?? (s.seedList || []).join('\n')).split(/[\s,;]+/).filter(Boolean) })); setFlash('Mail-out settings saved.'); setProblem(null); } catch (e: any) { setProblem(e.message); } };
  return (
    <div>
      {flashRegion}{problem && <div className="lg-err" role="alert">{problem}</div>}
      <fieldset disabled={!canSend} className="lg-sign45__form">
        <label className="lg-field--wide lg-sig45__agree"><input type="checkbox" checked={!!s.approvalRequired} onChange={(e) => set('approvalRequired', e.target.checked)} /> A mail-out must be approved before it is sent or scheduled</label>
        <label className="lg-field--wide lg-sig45__agree"><input type="checkbox" checked={!!s.twoPersonRule} onChange={(e) => set('twoPersonRule', e.target.checked)} /> Two-person rule: whoever wrote or submitted a mail-out cannot approve it</label>
        <label className="lg-field--wide lg-sig45__agree"><input type="checkbox" checked={!!s.trackingEnabled} onChange={(e) => set('trackingEnabled', e.target.checked)} /> Record opens and clicks (off unless switched on)</label>
        <div className="lg-field lg-field--wide"><label className="lg-label" htmlFor="mk-tn">What the email says about tracking</label><textarea id="mk-tn" className="lg-input" rows={2} value={s.trackingNotice ?? ''} placeholder={s.trackingNoticeDefault} onChange={(e) => set('trackingNotice', e.target.value)} /><div className="lg-hint">Shown in the footer of every tracked email, beside the preferences and unsubscribe links. Check it against the council's privacy statement.</div></div>
        <div className="lg-field"><label className="lg-label" htmlFor="mk-seed">Seed list for tests</label><textarea id="mk-seed" className="lg-input" rows={3} value={s.seedListText ?? (s.seedList || []).join('\n')} onChange={(e) => set('seedListText', e.target.value)} /><div className="lg-hint">One address to a line, up to 20.</div></div>
        <div className="lg-field"><label className="lg-label" htmlFor="mk-soft">Soft bounces before an address is suppressed</label><input id="mk-soft" className="lg-input" type="number" min={1} max={10} value={s.softBounceLimit ?? 3} onChange={(e) => set('softBounceLimit', Number(e.target.value))} /></div>
        <div className="lg-field"><label className="lg-label" htmlFor="mk-mb">Bounce mailbox (Microsoft 365)</label><input id="mk-mb" className="lg-input" value={s.bounceMailbox || ''} placeholder="bounces@council.nsw.gov.au" onChange={(e) => set('bounceMailbox', e.target.value)} /><div className="lg-hint">Read through the council's Microsoft Graph connection for delivery failure reports.</div></div>
        <div className="lg-field"><label className="lg-label" htmlFor="mk-dom">Sending domain</label><input id="mk-dom" className="lg-input" value={s.sendingDomain || ''} placeholder="council.nsw.gov.au" onChange={(e) => set('sendingDomain', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-label" htmlFor="mk-sel">DKIM selectors to check</label><input id="mk-sel" className="lg-input" value={(s.dkimSelectorsText ?? (s.dkimSelectors || []).join(', '))} placeholder="selector1, selector2" onChange={(e) => setS({ ...s, dkimSelectorsText: e.target.value, dkimSelectors: e.target.value.split(/[\s,;]+/).filter(Boolean) })} /></div>
      </fieldset>
      <div className="lg-group-head lg-mt-4">Bounce and complaint notices from a sending service</div>
      <div className="lg-hint lg-mb-2">Give the service the address for it. Each address carries this council's private token; anyone holding it can report a bounce, so treat it like a password.</div>
      <dl className="lg-fs-md">{Object.entries(s.webhooks || {}).map(([k, v]) => <div key={k}><dt className="lg-fw-600">{k === 'ses' ? 'Amazon SES (through SNS)' : k === 'sendgrid' ? 'SendGrid' : 'Mailgun'}</dt><dd className="lg-mkt45__mono">{String(v)}</dd></div>)}</dl>
      {canSend ? <div className="lg-flex lg-gap-2 lg-mt-3"><button type="button" className="lg-btn" onClick={save}>Save mail-out settings</button>
        <button type="button" className="lg-btn--ghost" onClick={() => mkt45Api.readBounces().then((r) => setFlash(r.read != null ? `Read ${r.read} message(s); ${r.bounces || 0} bounce(s) recorded.` : (r.note || 'Done.'))).catch((e) => setProblem(e.message))}>Read the bounce mailbox now</button></div>
        : <div className="lg-hint lg-mt-3">Changing these needs community.send.</div>}
    </div>
  );
}

function DomainCheck({ canSend }: { canSend: boolean }) {
  const [r, setR] = useState<any>(null);
  const [domain, setDomain] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = async () => { setBusy(true); try { setR(await mkt45Api.checkDomain(domain || undefined)); setProblem(null); } catch (e: any) { setProblem(e.message); } finally { setBusy(false); } };
  const tone = (st: string): StatusTone => (st === 'pass' ? 'good' : st === 'warn' ? 'warning' : 'bad');
  return (
    <div>
      <p className="lg-fs-md">Checks the DNS records that tell receiving mail servers the council's mail is genuine: SPF, DKIM and DMARC. It reads public DNS only and changes nothing.</p>
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3">
        <input className="lg-input lg-frm45__auto" aria-label="Domain" placeholder="The sending domain in the settings" value={domain} onChange={(e) => setDomain(e.target.value)} />
        <button type="button" className="lg-btn" aria-busy={busy} onClick={check}>{busy ? 'Checking…' : 'Check the domain'}</button>
      </div>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {r && <>
        <div className={r.ok ? 'lg-banner' : 'lg-err'} role="status">{r.domain}: {r.ok ? 'SPF, DKIM and DMARC are all published.' : 'Something needs attention below.'} Checked {fmtDateTime(r.checkedAt)}.</div>
        {(['spf', 'dkim', 'dmarc'] as const).map((k) => (
          <div key={k} className="lg-mkt45__check"><b>{k.toUpperCase()}</b><StatusChip tone={tone(r[k].status)} label={r[k].status === 'pass' ? 'Good' : r[k].status === 'warn' ? 'Check' : 'Missing'} />
            <div>{r[k].says}{r[k].record && <div className="lg-mkt45__mono lg-mt-1">{r[k].record}</div>}{(r[k].selectors || []).map((x: any) => <div key={x.selector} className="lg-mkt45__mono lg-mt-1">{x.selector}: {x.record}</div>)}</div></div>
        ))}
      </>}
      {!canSend && <div className="lg-hint lg-mt-2">Anyone who can see Community Engagement can run the check.</div>}
    </div>
  );
}

function Suppressions({ canSend }: { canSend: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  const load = () => mkt45Api.suppressions().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(e.message));
  useEffect(() => { load(); }, []);
  const REASON: Record<string, string> = { hard_bounce: 'Hard bounce', soft_bounce: 'Soft bounces', complaint: 'Marked as spam', unsubscribe: 'Unsubscribed', manual: 'Released' };
  return (
    <div>
      {flashRegion}{confirm.node}
      <DataGrid gridId="mkt45:suppressions" error={problem} rows={rows}
        columns={[{ key: 'address', label: 'Address' }, { key: 'reason', label: 'Why', render: (r: any) => REASON[r.reason] || r.reason }, { key: 'softCount', label: 'Soft bounces', align: 'right' },
          { key: 'suppressed', label: 'Not mailed', render: (r: any) => (r.suppressed ? 'Yes' : 'No') }, { key: 'source', label: 'Reported by' }, { key: 'lastAt', label: 'Last', render: (r: any) => fmtDateTime(r.lastAt) }]}
        actions={[{ label: 'Release', hide: (r: any) => !canSend || !r.suppressed, onClick: (r: any) => confirm.ask({ title: `Release ${r.address}?`, consequence: 'The next mail-out will be sent to it again. Release an address only when you know the problem is fixed.', confirmLabel: 'Release' }).then((ok) => { if (ok !== null) mkt45Api.release(r.address).then(() => { setFlash('Released.'); load(); }).catch((e) => setProblem(e.message)); }) }]}
        empty="No address is suppressed. One is added when a mail-out bounces hard, bounces softly too often, is marked as spam or the person unsubscribes." />
    </div>
  );
}

function Engagement() {
  const [d, setD] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { mkt45Api.engagement().then(setD).catch((e) => setProblem(e.message)); }, []);
  if (!d) return problem ? <div className="lg-err" role="alert">{problem}</div> : <div className="lg-text-muted">Loading…</div>;
  return (
    <div>
      <h4 className="lg-fs-md">Best times to send</h4>
      {d.note ? <div className="lg-hint">{d.note}</div> : <ul className="lg-sign45__parties">{d.bestTimes.map((b: any, i: number) => <li key={i}>{b.label}: {b.opens} open(s)</li>)}</ul>}
      <h4 className="lg-fs-md lg-mt-3">List growth, last twelve months</h4>
      <DataGrid gridId="mkt45:growth" error={null} rows={d.growth}
        columns={[{ key: 'month', label: 'Month' }, { key: 'segment', label: 'List' }, { key: 'joined', label: 'Joined', align: 'right' }, { key: 'left', label: 'Left', align: 'right' }, { key: 'unsubscribed', label: 'Unsubscribed', align: 'right' }]}
        actions={[{ label: 'Filler', hide: () => true, onClick: () => null }]}
        empty="No change to any list yet. A row appears in the month someone joins a list, leaves it or unsubscribes." />
    </div>
  );
}
