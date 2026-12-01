import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm } from './Dialog';
import { fmtDateTime, useFlash, StatusChip } from './ui';
import { PasswordInput } from './PasswordInput';
import './styles/screens/sr-workflow.css';

/* =============================================================================
 * BUILD 33, CRM COMPLIANCE PACK: WHAT AN OFFICER DOES ON ONE REQUEST
 *
 *   RelatedPanel          10 linked requests and 11 parent and children
 *   AutoMessagesControl   14 stop automated customer messages, with a reason
 *   BreachReasonFields    15 the breach reason, asked for when finalising
 *   BreachPanel           15 the breach reason on the Service Level tab
 *   MentionBox            13 @mentions in an internal note
 *   SocialConversation    16 the social media conversation, and the reply
 *   SocialChannelsAdmin   16 the channels, and every message they carried
 *   BreachReasonsAdmin    15 the council's list and whether a reason is needed
 * ===========================================================================*/
const err = (e: any) => String(e?.message || e);

// ---- 10 and 11 ---------------------------------------------------------------------
export function RelatedPanel({ id, canEdit, onChanged, onOpen }: { id: string; canEdit: boolean; onChanged: (m: string) => void; onOpen?: (id: string) => void }) {
  const [links, setLinks] = useState<any[] | null>(null);
  const [fam, setFam] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [childOpen, setChildOpen] = useState(false);
  const [removing, setRemoving] = useState<{ kind: 'link' | 'child'; id: string; label: string } | null>(null);
  const load = () => {
    api.srLinks(id).then((l) => { setProblem(null); setLinks(l); }).catch((e) => setProblem(err(e)));
    api.srFamily(id).then(setFam).catch((e) => setProblem(err(e)));
  };
  useEffect(load, [id]);
  const done = (m: string) => { setLinkOpen(false); setChildOpen(false); setRemoving(null); load(); onChanged(m); };
  const open = (rid: string, label: string) => (onOpen
    ? <button type="button" className="lg-srwf__link" onClick={() => onOpen(rid)}>{label}</button>
    : <span>{label}</span>);
  return (
    <div>
      {problem && <div className="lg-err lg-mb-2" role="alert">{problem}</div>}
      <section className="lg-srwf__card" aria-labelledby="sr-links-h">
        <div className="lg-flex lg-justify-between lg-items-center">
          <h3 id="sr-links-h" className="lg-srwf__h">Linked requests</h3>
          {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setLinkOpen(true)}>Link a related request</button>}
        </div>
        {links === null ? <div className="lg-text-muted">Loading…</div> : links.length === 0 ? <div className="lg-fs-md lg-text-muted">No requests are linked to this one.</div> : (
          <ul className="lg-srrel__list">{links.map((l) => (
            <li key={l.id} className="lg-srrel__row">
              <span className="lg-srrel__rel">{l.label}</span>
              {open(l.otherId, l.otherReference)}
              <span className="lg-fs-md lg-text-muted">{l.otherType}{l.otherLocation ? `, ${l.otherLocation}` : ''}</span>
              <StatusChip label={l.otherStatus || 'Unknown'} color={l.otherFinal ? 'var(--lg-success)' : 'var(--lg-info)'} />
              {l.note && <span className="lg-fs-sm lg-text-muted" title={l.note}>{l.note}</span>}
              {canEdit && <button type="button" className="lg-btn--ghost lg-btn--sm lg-ml-auto" onClick={() => setRemoving({ kind: 'link', id: l.id, label: l.otherReference })}>Remove</button>}
            </li>))}</ul>)}
      </section>
      <section className="lg-srwf__card lg-mt-3" aria-labelledby="sr-family-h">
        <div className="lg-flex lg-justify-between lg-items-center">
          <h3 id="sr-family-h" className="lg-srwf__h">Parent and child requests</h3>
          {canEdit && !fam?.parent && <button type="button" className="lg-btn--ghost" onClick={() => setChildOpen(true)}>Add child requests</button>}
        </div>
        {fam?.parent && <div className="lg-fs-md">This request is a child of {open(fam.parent.id, fam.parent.reference)} ({fam.parent.type}, {fam.parent.status}). Finalising that request can finalise this one too.</div>}
        {fam && !fam.parent && fam.children.length === 0 && <div className="lg-fs-md lg-text-muted">This request has no child requests. Add the reports of the same problem as children, so they can be closed together.</div>}
        {fam?.children?.length > 0 && <>
          <div className="lg-fs-md lg-mb-1">{fam.children.length} child request{fam.children.length === 1 ? '' : 's'}, {fam.openChildren} still open.</div>
          <ul className="lg-srrel__list">{fam.children.map((ch: any) => (
            <li key={ch.id} className="lg-srrel__row">
              {open(ch.id, ch.reference)}
              <span className="lg-fs-md lg-text-muted">{ch.type}{ch.location ? `, ${ch.location}` : ''}</span>
              <StatusChip label={ch.status || 'Unknown'} color={ch.final ? 'var(--lg-success)' : 'var(--lg-info)'} />
              {canEdit && <button type="button" className="lg-btn--ghost lg-btn--sm lg-ml-auto" onClick={() => setRemoving({ kind: 'child', id: ch.id, label: ch.reference })}>Take out</button>}
            </li>))}</ul></>}
      </section>
      {linkOpen && <FindRequestDrawer id={id} mode="link" onClose={() => setLinkOpen(false)} onDone={done} />}
      {childOpen && <FindRequestDrawer id={id} mode="children" onClose={() => setChildOpen(false)} onDone={done} />}
      {removing && <ReasonDrawer title={removing.kind === 'link' ? `Remove the link to ${removing.label}` : `Take ${removing.label} out of this group`}
        hint="The reason is recorded in the history of both requests." onClose={() => setRemoving(null)}
        onSave={async (reason) => {
          if (removing.kind === 'link') await api.srRemoveLink(id, removing.id, reason); else await api.srRemoveChild(id, removing.id, reason);
          done(removing.kind === 'link' ? 'Link removed.' : 'Request taken out of the group.');
        }} />}
    </div>
  );
}

function FindRequestDrawer({ id, mode, onClose, onDone }: { id: string; mode: 'link' | 'children'; onClose: () => void; onDone: (m: string) => void }) {
  const form = useDialogForm();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<any[]>([]);
  const [picked, setPicked] = useState<any[]>([]);
  const [rel, setRel] = useState('related');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => { if (q.trim().length >= 2) api.srLinkSearch(id, q).then(setFound).catch(() => setFound([])); else setFound([]); }, 250);
    return () => clearTimeout(t);
  }, [q, id]);
  const toggle = (r: any) => setPicked((p) => (mode === 'link' ? [r] : p.some((x) => x.id === r.id) ? p.filter((x) => x.id !== r.id) : [...p, r]));
  async function save() {
    if (!picked.length) { form.fail(mode === 'link' ? 'Choose the request to link.' : 'Choose at least one request.'); return; }
    setBusy(true);
    try {
      if (mode === 'link') await api.srAddLink(id, { otherRequestId: picked[0].id, relationship: rel, note });
      else await api.srAddChildren(id, picked.map((p) => p.id));
      onDone(mode === 'link' ? `Linked to ${picked[0].reference}.` : `${picked.length} request${picked.length === 1 ? '' : 's'} added as children.`);
    } catch (e: any) { form.fail(err(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title={mode === 'link' ? 'Link a related request' : 'Add child requests'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : mode === 'link' ? 'Link' : 'Add as children'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('q')}>Find the request by reference, address or customer</label>
      <input id={form.id('q')} className="lg-input lg-mb-2" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. 1041, Poplar Avenue or a customer's name" autoFocus />
      <div role="listbox" aria-label="Matching requests" aria-multiselectable={mode === 'children'} className="lg-srrel__found">
        {q.trim().length >= 2 && found.length === 0 && <div className="lg-fs-md lg-text-muted">No requests match.</div>}
        {found.map((r) => { const on = picked.some((x) => x.id === r.id); return (
          <button type="button" role="option" aria-selected={on} key={r.id} className={`lg-srrel__pick${on ? ' lg-srrel__pick--on' : ''}`} onClick={() => toggle(r)}>
            <b>{r.reference}</b> {r.type}, {r.status}<span className="lg-fs-sm lg-text-muted">{[r.location, r.customer].filter(Boolean).join(', ')}</span>
          </button>); })}
      </div>
      {mode === 'link' && <>
        <label className="lg-label lg-mt-3" htmlFor={form.id('rel')}>This request is</label>
        <select id={form.id('rel')} className="lg-input lg-mb-2" value={rel} onChange={(e) => setRel(e.target.value)}>
          <option value="related">Related to the other request</option><option value="duplicate_of">A duplicate of the other request</option><option value="caused_by">Caused by the other request</option>
        </select>
        <label className="lg-label" htmlFor={form.id('note')}>Note (optional)</label>
        <input id={form.id('note')} className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} />
      </>}
      {mode === 'children' && picked.length > 0 && <div className="lg-fs-md lg-mt-2">Chosen: {picked.map((p) => p.reference).join(', ')}</div>}
    </Drawer>
  );
}

function ReasonDrawer({ title, hint, onClose, onSave, label = 'Reason' }: { title: string; hint: string; onClose: () => void; onSave: (reason: string) => Promise<void>; label?: string }) {
  const form = useDialogForm();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { await onSave(reason.trim()); } catch (e: any) { form.fail(err(e)); } finally { setBusy(false); } }
  return (
    <Drawer title={title} onClose={onClose} footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      <p className="lg-fs-md lg-mt-0">{hint}</p>
      <label className="lg-label" htmlFor={form.id('reason')}>{label}<RequiredMark /></label>
      <textarea {...form.require('reason', 'A reason', reason)} className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
    </Drawer>
  );
}

// ---- 14 ----------------------------------------------------------------------------
export function AutoMessagesControl({ id, canEdit, onChanged }: { id: string; canEdit: boolean; onChanged: (m: string) => void }) {
  const [s, setS] = useState<any>(null);
  const [open, setOpen] = useState(false);
  const load = () => api.srAutoMessages(id).then(setS).catch(() => setS(null));
  useEffect(() => { load(); }, [id]);
  if (!s) return null;
  return (
    <>
      {s.off && <div className="lg-banner lg-srrel__off lg-mb-3" role="status">
        <b>Automated customer messages are off for this request.</b> The customer is not sent the acknowledgement, status changes, closure or survey. Messages you write and share still go.
        <span className="lg-fs-sm lg-text-muted"> Turned off by {s.by || 'someone'} on {fmtDateTime(s.at)}: {s.reason}</span>
        {canEdit && <button type="button" className="lg-btn--ghost lg-btn--sm lg-ml-2" onClick={() => setOpen(true)}>Turn back on</button>}
      </div>}
      {!s.off && canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setOpen(true)}>Stop automated messages…</button>}
      {open && <ReasonDrawer title={s.off ? 'Turn automated messages back on' : 'Stop automated messages for this request'}
        hint={s.off ? 'The customer will again be told automatically when the request moves on.' : 'The customer will not be sent automatic messages about this request (the acknowledgement, status changes, information requests, closure and the survey). Messages an officer writes and shares still go. The switch and your reason are recorded in the history.'}
        onClose={() => setOpen(false)}
        onSave={async (reason) => { await api.srSetAutoMessages(id, { off: !s.off, reason }); setOpen(false); load(); onChanged(s.off ? 'Automated messages are on again.' : 'Automated messages are off for this request.'); }} />}
    </>
  );
}

// ---- 15 ----------------------------------------------------------------------------
export type BreachValue = { code: string; text: string; needed: boolean; breached: boolean };
/** Asked when a request that missed its service level is finalised. */
export function BreachReasonFields({ id, value, onChange }: { id: string; value: BreachValue; onChange: (v: BreachValue) => void }) {
  const [state, setState] = useState<any>(null);
  const [reasons, setReasons] = useState<any[]>([]);
  useEffect(() => {
    api.srBreach(id).then((b) => { setState(b); onChange({ ...value, code: value.code || b.code || '', breached: !!b.breached, needed: !!b.breached && b.mode === 'required' && !b.code }); }).catch(() => setState(null));
    api.srBreachReasons().then(setReasons).catch(() => setReasons([]));
  }, [id]);
  if (!state?.breached || state.mode === 'off') return null;
  return (
    <div className="lg-srwf__card lg-mt-3">
      <div className="lg-fs-md lg-mb-1"><b>This request missed its {state.resolution ? 'resolution' : 'response'} target.</b> {state.mode === 'required' ? 'Choose why before finalising it.' : 'Say why, if you can.'}</div>
      <label className="lg-label" htmlFor={`breach-${id}`}>Breach reason{state.mode === 'required' && !state.code ? <RequiredMark /> : null}</label>
      <select id={`breach-${id}`} className="lg-input lg-mb-2" value={value.code} onChange={(e) => onChange({ ...value, code: e.target.value, needed: state.mode === 'required' && !e.target.value && !state.code })}>
        <option value="">{state.code ? `Keep: ${state.label}` : 'Choose a reason…'}</option>
        {reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
      </select>
      {value.code === 'OTHER' && <><label className="lg-label" htmlFor={`breach-t-${id}`}>Why<RequiredMark /></label>
        <textarea id={`breach-t-${id}`} className="lg-input" value={value.text} onChange={(e) => onChange({ ...value, text: e.target.value })} /></>}
    </div>
  );
}
export function BreachPanel({ id, canEdit }: { id: string; canEdit: boolean }) {
  const [b, setB] = useState<any>(null);
  const [v, setV] = useState<BreachValue>({ code: '', text: '', needed: false, breached: false });
  const [msg, setMsg] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = () => api.srBreach(id).then(setB).catch(() => setB(null));
  useEffect(() => { load(); }, [id]);
  if (!b?.breached) return null;
  return (
    <section className="lg-srwf__card lg-mt-3" aria-labelledby="sr-breach-h">
      <h3 id="sr-breach-h" className="lg-srwf__h">Why the target was missed</h3>
      {b.code ? <div className="lg-fs-md">{b.label}{b.text ? `: ${b.text}` : ''}</div> : <div className="lg-fs-md lg-text-muted">No reason has been recorded yet.</div>}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {msg && <div className="lg-fs-md" role="status">{msg}</div>}
      {canEdit && <>
        <BreachReasonFields id={id} value={v} onChange={setV} />
        <button type="button" className="lg-btn lg-mt-2" onClick={async () => {
          setProblem(null); setMsg(null);
          if (!v.code) { setProblem('Choose a reason first.'); return; }
          try { await api.srSetBreach(id, { code: v.code, text: v.text }); setMsg('Breach reason recorded.'); setV({ ...v, code: '', text: '' }); load(); } catch (e: any) { setProblem(err(e)); }
        }}>Record the reason</button></>}
    </section>
  );
}

// ---- 13 ----------------------------------------------------------------------------
/** A comment box that offers staff names after @, and keeps who was tagged. */
export function MentionBox({ value, onChange, mentions, onMentions, enabled, placeholder }: {
  value: string; onChange: (v: string) => void; mentions: Array<{ id: string; name: string }>; onMentions: (m: Array<{ id: string; name: string }>) => void; enabled: boolean; placeholder?: string;
}) {
  const [offer, setOffer] = useState<any[]>([]);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const term = enabled ? (/(^|\s)@([\w' -]{0,30})$/.exec(value.slice(0, ref.current?.selectionStart ?? value.length))?.[2] ?? null) : null;
  useEffect(() => {
    if (term === null) { setOffer([]); return; }
    const t = setTimeout(() => api.srMentionable(term.trim()).then((r) => { setOffer(r.filter((x: any) => !mentions.some((m) => m.id === x.id))); setActive(0); }).catch(() => setOffer([])), 150);
    return () => clearTimeout(t);
  }, [term]);
  const choose = (u: any) => {
    const caret = ref.current?.selectionStart ?? value.length;
    const before = value.slice(0, caret).replace(/@([\w' -]{0,30})$/, `@${u.name} `);
    onChange(before + value.slice(caret));
    onMentions([...mentions, { id: u.id, name: u.name }]);
    setOffer([]);
    setTimeout(() => ref.current?.focus(), 0);
  };
  // A tag whose name was deleted from the text is dropped.
  useEffect(() => { const kept = mentions.filter((m) => value.includes(`@${m.name}`)); if (kept.length !== mentions.length) onMentions(kept); }, [value]);
  return (
    <div className="lg-srrel__mention">
      <textarea ref={ref} className="lg-input lg-mb-2 lg-service-requests-workspace__min-height-56px" placeholder={placeholder} value={value}
        aria-autocomplete="list" aria-expanded={offer.length > 0} aria-controls="sr-mention-list"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (!offer.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(offer.length - 1, a + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
          else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(offer[active]); }
          else if (e.key === 'Escape') setOffer([]);
        }} />
      {offer.length > 0 && <ul id="sr-mention-list" role="listbox" aria-label="Staff to mention" className="lg-srrel__offer">
        {offer.map((u, i) => <li key={u.id} role="option" aria-selected={i === active}><button type="button" className={`lg-srrel__pick${i === active ? ' lg-srrel__pick--on' : ''}`} onClick={() => choose(u)}>{u.name}</button></li>)}
      </ul>}
      {mentions.length > 0 && <div className="lg-fs-sm lg-text-muted lg-mb-2">Will be told: {mentions.map((m) => m.name).join(', ')}</div>}
      {!enabled && /(^|\s)@\w/.test(value) && <div className="lg-fs-sm lg-text-muted lg-mb-2">Staff can only be mentioned in an internal note.</div>}
    </div>
  );
}

// ---- 16 ----------------------------------------------------------------------------
export function SocialConversation({ id, canEdit, onChanged }: { id: string; canEdit: boolean; onChanged?: (m: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = () => api.channelsForRequest(id).then(setD).catch(() => setD(null));
  useEffect(() => { load(); }, [id]);
  if (!d?.messages?.length) return null;
  return (
    <section className="lg-srwf__card lg-mb-3" aria-labelledby="sr-social-h">
      <h3 id="sr-social-h" className="lg-srwf__h">Social media conversation</h3>
      <ul className="lg-srrel__list">{d.messages.map((m: any) => (
        <li key={m.id} className={`lg-srrel__msg${m.direction === 'outbound' ? ' lg-srrel__msg--out' : ''}`}>
          <span className="lg-fs-sm lg-text-muted">{m.direction === 'outbound' ? `${m.sentBy || 'Council'} replied` : m.senderName || 'Customer'} on {m.channel}, {fmtDateTime(m.occurredAt)}</span>
          <div className="lg-fs-md">{m.body}</div>
        </li>))}</ul>
      {canEdit && d.canReply && <>
        {problem && <div className="lg-err" role="alert">{problem}</div>}
        <label className="lg-label lg-mt-2" htmlFor={`social-${id}`}>Reply in the same conversation</label>
        <textarea id={`social-${id}`} className="lg-input" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="button" className="lg-btn lg-mt-2" disabled={busy} onClick={async () => {
          setProblem(null);
          if (!text.trim()) { setProblem('Write the reply first.'); return; }
          setBusy(true);
          try { const r = await api.channelsReply(id, text.trim()); setText(''); load(); onChanged?.(`Reply sent on ${r.channel}.`); } catch (e: any) { setProblem(err(e)); } finally { setBusy(false); }
        }}>{busy ? 'Sending…' : 'Send reply'}</button></>}
    </section>
  );
}

export function SocialChannelsAdmin({ canAdmin }: { canAdmin: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [msgs, setMsgs] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const [types, setTypes] = useState<any[]>([]);
  const { setFlash, flashRegion } = useFlash('lg-mb-2');
  const load = () => {
    api.channelsList().then((r) => { setProblem(null); setRows(r); }).catch((e) => setProblem(err(e)));
    api.channelsMessages().then(setMsgs).catch(() => setMsgs([]));
  };
  useEffect(() => { load(); api.srTypes().then((t: any[]) => setTypes(t)).catch(() => setTypes([])); }, []);
  const cols: GridCol[] = [
    { key: 'name', label: 'Channel' }, { key: 'platform', label: 'Platform', render: (r: any) => (r.platform === 'facebook' ? 'Facebook page' : 'Generic channel') },
    { key: 'defaultType', label: 'New requests become', render: (r: any) => r.defaultType || 'Kept here, no request' },
    { key: 'isActive', label: 'On', render: (r: any) => (r.isActive ? 'Yes' : 'No') }, { key: 'messages', label: 'Messages', align: 'right' },
    { key: 'lastMessageAt', label: 'Last message', render: (r: any) => (r.lastMessageAt ? fmtDateTime(r.lastMessageAt) : 'None yet') },
  ];
  const mcols: GridCol[] = [
    { key: 'occurredAt', label: 'When', render: (r: any) => fmtDateTime(r.occurredAt) }, { key: 'channel', label: 'Channel' },
    { key: 'direction', label: 'Way', render: (r: any) => (r.direction === 'inbound' ? 'In' : 'Out') }, { key: 'senderName', label: 'From' },
    { key: 'body', label: 'Message', render: (r: any) => <span title={r.body}>{String(r.body || '').slice(0, 80)}</span> },
    { key: 'outcome', label: 'What happened', render: (r: any) => ({ request_created: 'New request', request_updated: 'Added to a request', set_aside: 'Kept here', sent: 'Sent' } as any)[r.outcome] || r.outcome || '' },
    { key: 'reference', label: 'Request' },
  ];
  return (
    <div>
      {flashRegion}
      {problem && <div className="lg-err lg-mb-2" role="alert">{problem}</div>}
      <p className="lg-fs-md lg-mt-0">Messages to the council's Facebook page, or from any other platform that posts to the channel's address, become requests (or are added to the request their conversation is already on), matched to the customer where possible. Staff reply from the request's Communications tab and the reply goes back to the same conversation. Requests made this way have the channel Social media.</p>
      <DataGrid gridId="sr:social-channels" columns={cols} rows={rows} error={problem} createLabel={canAdmin ? 'Add a channel' : undefined} onCreate={canAdmin ? () => setEdit({ platform: 'facebook', isActive: true }) : undefined}
        onRowClick={canAdmin ? (r: any) => setEdit(r) : undefined} empty="No channels are set up yet. Press Add a channel to connect the council's Facebook page or another platform." />
      <h3 className="lg-mt-4">Messages</h3>
      <DataGrid gridId="sr:social-messages" columns={mcols} rows={msgs} error={null} empty="No messages have come in yet. They are listed here as soon as a channel receives one." />
      {edit && <ChannelDrawer row={edit} types={types} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); setFlash('Channel saved.'); }} />}
    </div>
  );
}

function ChannelDrawer({ row, types, onClose, onSaved }: { row: any; types: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>({ code: '', name: '', platform: 'facebook', pageId: '', replyUrl: '', defaultTypeId: '', isActive: true, ...row });
  const [busy, setBusy] = useState(false);
  const base = (typeof window !== 'undefined' ? window.location.origin : '').replace(/:\d+$/, ':3000');
  async function save() { setBusy(true); try { await api.channelsSave(d); onSaved(); } catch (e: any) { form.fail(err(e)); } finally { setBusy(false); } }
  const secret = (k: string, label: string, has: boolean) => (<>
    <label className="lg-label" htmlFor={form.id(k)}>{label}</label>
    <PasswordInput id={form.id(k)} aria-label={label} autoComplete="off" className="lg-input" wrapClassName="lg-mb-3" value={d[k] || ''} onChange={(e) => setD({ ...d, [k]: e.target.value })} placeholder={has ? 'Stored. Leave blank to keep it.' : 'Not set'} />
  </>);
  return (
    <Drawer title={row.id ? `Channel: ${row.name}` : 'Add a channel'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'A name', d.name)} className="lg-input lg-mb-3" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="e.g. Council Facebook page" />
      <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
      <input {...form.require('code', 'A code', d.code)} className="lg-input lg-mb-3" value={d.code} disabled={!!row.id} onChange={(e) => setD({ ...d, code: e.target.value.toLowerCase() })} placeholder="e.g. facebook" />
      <label className="lg-label" htmlFor={form.id('platform')}>Platform</label>
      <select id={form.id('platform')} className="lg-input lg-mb-3" value={d.platform} onChange={(e) => setD({ ...d, platform: e.target.value })}><option value="facebook">A Facebook page (Meta)</option><option value="generic">Another platform (generic channel)</option></select>
      {d.platform === 'facebook' ? <>
        <label className="lg-label" htmlFor={form.id('page')}>Facebook page id<RequiredMark /></label>
        <input id={form.id('page')} className="lg-input lg-mb-3" value={d.pageId || ''} onChange={(e) => setD({ ...d, pageId: e.target.value })} />
        {secret('accessToken', 'Page access token', row.hasAccessToken)}
        {secret('appSecret', 'App secret (Meta signs each message with it)', row.hasAppSecret)}
        {secret('verifyToken', 'Webhook verify token (you choose it, and enter the same in Meta)', row.hasVerifyToken)}
        <div className="lg-fs-sm lg-text-muted lg-mb-3">In the Meta app, set the webhook to {base}/api/channels/{d.code || 'code'}/meta and subscribe the page to messages.</div>
      </> : <>
        {secret('signingSecret', 'Signing secret (the platform signs each message with it, and replies are signed with it)', row.hasSigningSecret)}
        <label className="lg-label" htmlFor={form.id('reply')}>Reply address (where replies are posted)</label>
        <input id={form.id('reply')} className="lg-input lg-mb-3" value={d.replyUrl || ''} onChange={(e) => setD({ ...d, replyUrl: e.target.value })} placeholder="https://…" />
        <div className="lg-fs-sm lg-text-muted lg-mb-3">The platform posts messages to {base}/api/channels/{d.code || 'code'}/inbound with an X-Channel-Signature header (sha256 of the body with the signing secret). The manual has the message format.</div>
      </>}
      <label className="lg-label" htmlFor={form.id('type')}>New conversations become requests of type</label>
      <select id={form.id('type')} className="lg-input lg-mb-3" value={d.defaultTypeId || ''} onChange={(e) => setD({ ...d, defaultTypeId: e.target.value })}>
        <option value="">None: keep messages here for staff to read</option>{types.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={d.isActive !== false} onChange={(e) => setD({ ...d, isActive: e.target.checked })} /> Switched on</label>
    </Drawer>
  );
}

// ---- 15, settings ----------------------------------------------------------------------
export function BreachReasonsAdmin({ mode, onMode, canAdmin }: { mode: string; onMode: (m: string) => void; canAdmin: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const load = () => api.srBreachReasons(true).then((r) => { setProblem(null); setRows(r); }).catch((e) => setProblem(err(e)));
  useEffect(() => { load(); }, []);
  return (
    <section className="lg-srwf__card lg-mt-3" aria-labelledby="breach-admin-h">
      <h3 id="breach-admin-h" className="lg-srwf__h">Breach reasons</h3>
      <label className="lg-label" htmlFor="breach-mode">When a request that missed a target is finalised, a reason is</label>
      <select id="breach-mode" className="lg-input lg-mb-3" value={mode} disabled={!canAdmin} onChange={(e) => onMode(e.target.value)}>
        <option value="optional">asked for, but optional</option><option value="required">required before it can be finalised</option><option value="off">not asked for</option>
      </select>
      <DataGrid gridId="sr:breach-reasons" columns={[{ key: 'label', label: 'Reason' }, { key: 'code', label: 'Code' }, { key: 'isActive', label: 'Offered', render: (r: any) => (r.isActive ? 'Yes' : 'No') }]}
        rows={rows} error={problem} createLabel={canAdmin ? 'Add a reason' : undefined} onCreate={canAdmin ? () => setEdit({ isActive: true }) : undefined}
        onRowClick={canAdmin ? (r: any) => setEdit(r) : undefined} empty="No breach reasons yet. Press Add a reason to start the list officers choose from." />
      {edit && <SimpleReasonDrawer row={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </section>
  );
}
function SimpleReasonDrawer({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [d, setD] = useState<any>({ code: '', label: '', isActive: true, sortOrder: 50, ...row });
  const [busy, setBusy] = useState(false);
  async function save() { setBusy(true); try { await api.srSaveBreachReason(d); onSaved(); } catch (e: any) { form.fail(err(e)); } finally { setBusy(false); } }
  return (
    <Drawer title={row.id ? 'Edit breach reason' : 'Add a breach reason'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('label')}>Wording<RequiredMark /></label>
      <input {...form.require('label', 'The wording', d.label)} className="lg-input lg-mb-3" value={d.label} onChange={(e) => setD({ ...d, label: e.target.value })} />
      <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
      <input {...form.require('code', 'A code', d.code)} className="lg-input lg-mb-3" value={d.code} disabled={!!row.id} onChange={(e) => setD({ ...d, code: e.target.value.toUpperCase() })} />
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={d.isActive !== false} onChange={(e) => setD({ ...d, isActive: e.target.checked })} /> Offered to officers</label>
    </Drawer>
  );
}
