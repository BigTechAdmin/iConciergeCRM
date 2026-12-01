import { useEffect, useState } from 'react';
import { fmtDateTime, StatusChip } from './ui';
import { api, crm2 } from './api';
import './styles/screens/batch6.css';

/* =============================================================================
 * THE CRM SCREENS, TRANCHE TWO (CRM-04, CRM-06, CRM-07, CRM-08)
 *
 *   SmartSearch        search by meaning across requests, complaints, articles
 *                      and documents, showing where each result came from
 *   SuggestedReply     a draft reply for an officer to check, with its sources
 *   TriageQueue        new requests with suggestions to accept or change, and
 *                      the acceptance report
 *   AiFeatures         the council's switches for each AI feature
 *   KbCommunityPanel   whether residents may read an article, and which
 *                      request types to suggest it on
 *   KbResidentFeedback what residents said about the articles
 *   StatePackCard      load a state's configuration in one step
 * ========================================================================== */

const errOf = (e: any) => e?.body?.message || e?.message || String(e);
const Err = ({ e }: { e: string | null }) => (e ? <div className="lg-err" role="alert">{e}</div> : null);
const Ok = ({ m }: { m: string | null }) => (m ? <div role="status" className="lg-fs-md lg-crm-screens2__ok-block">{m}</div> : null);
function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<any>) => { if (busy) return; setBusy(true); try { return await fn(); } finally { setBusy(false); } };
  return { busy, run };
}
/** The snippet comes back with « » around the matched words. Drawn as text
 *  with <mark>, never as HTML. */
function Snippet({ text }: { text: string }) {
  const parts = String(text || '').split(/(«[^»]*»)/g);
  return <span>{parts.map((p, i) => (p.startsWith('«') ? <mark key={i}>{p.slice(1, -1)}</mark> : <span key={i}>{p}</span>))}</span>;
}

export function SmartSearch({ onOpenRequest }: { onOpenRequest?: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [entity, setEntity] = useState('');
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [status, setStatus] = useState<any>(null);
  useEffect(() => { crm2.searchStatus().then(setStatus).catch(() => setStatus(null)); }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setR(null); return; }
    const t = setTimeout(() => crm2.search(q, entity).then((x) => { setR(x); setErr(null); }).catch((e) => setErr(errOf(e))), 300);
    return () => clearTimeout(t);
  }, [q, entity]);
  return (
    <div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">Search by what you mean, not only the exact words: "bins not picked up in the rain" also finds "garbage not collected during the storm". Only what you are allowed to see is searched.{status ? ` ${status.indexed} items indexed${status.queued ? `, ${status.queued} waiting` : ''}.` : ''}</div>
      <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
        <input className="lg-input lg-flex-1 lg-crm-screens2__input-i1" aria-label="Search" placeholder="Describe what you are looking for" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="lg-input" aria-label="Search in" value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="">Everything</option><option value="service_request">Service requests</option><option value="complaint">Complaints and feedback</option>
          <option value="kb_article">Knowledge articles</option><option value="itsm_record">IT records</option><option value="attachment">Documents</option>
        </select>
      </div>
      <Err e={err} />
      {r && <div className="lg-fs-sm lg-text-muted lg-mb-2">{r.results.length} result{r.results.length === 1 ? '' : 's'} in {r.tookMs} ms{r.expandedByAi ? ', with related words from the council\'s AI provider' : ''}.</div>}
      {r?.results.map((x: any) => (
        <div key={`${x.entity}:${x.id}`} className="lg-p-3 lg-mb-2 lg-crm-screens2__smart-search-box">
          <div className="lg-flex lg-gap-2 lg-items-center">
            <StatusChip label={x.source} tone="neutral" />
            <b>{x.title}</b>
            {x.entity === 'service_request' && onOpenRequest && <button className="lg-btn--ghost lg-ml-auto" onClick={() => onOpenRequest(x.id)}>Open</button>}
          </div>
          <div className="lg-fs-md lg-mt-1 lg-crm-screens2__smart-search-block"><Snippet text={x.snippet} /></div>
        </div>
      ))}
      {r && !r.results.length && <div className="lg-text-muted">Nothing you can see matches.</div>}
    </div>
  );
}

/** A draft reply. It goes into the officer's own box to check and send. */
export function SuggestedReply({ entity, id, onUse }: { entity: 'service_request' | 'complaint'; id: string; onUse: (text: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { busy, run } = useBusy();
  return (
    <div className="lg-crm-screens2__suggested-reply-block">
      <button className="lg-btn--ghost" aria-busy={busy} onClick={() => run(async () => { try { setD(await crm2.suggestReply(entity, id)); setErr(null); } catch (e) { setErr(errOf(e)); } })}>Suggest a reply</button>
      <Err e={err} />
      {d && <div className="lg-p-3 lg-mt-2 lg-crm-screens2__suggested-reply-box">
        <div className="lg-fs-sm lg-text-muted lg-mb-2">{d.usedAi ? 'Drafted by the council\'s AI provider' : 'Put together from the best matching article'}. {d.note}</div>
        <div className="lg-pre-wrap lg-fs-base">{d.draft}</div>
        {d.sources?.length > 0 && <div className="lg-fs-sm lg-text-muted lg-mt-2">Sources: {d.sources.map((s: any) => s.title).join('; ')}</div>}
        <button className="lg-btn lg-mt-2" onClick={() => onUse(d.draft)}>Use this draft</button>
      </div>}
    </div>
  );
}

const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export function TriageQueue({ canEdit, canAdmin }: { canEdit: boolean; canAdmin: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [rep, setRep] = useState<any>(null);
  const [set, setSet] = useState<any>(null);
  const [open, setOpen] = useState<any>(null);
  const [choice, setChoice] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => Promise.all([crm2.triageQueue(), crm2.triageReport(), crm2.triageSettings()]).then(([q, r, s]) => { setRows(q); setRep(r); setSet(s); setErr(null); }).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, []);
  const openOne = (id: string) => crm2.triageOne(id).then((x) => { setOpen(x); setChoice({ priority: true, hazard: true, team: !!x.suggestedTeamId, type: x.suggestedTypeId && x.suggestedTypeId !== x.typeId, duplicate: false }); }).catch((e) => setErr(errOf(e)));
  const pct = (v: any) => (v == null ? 'no decisions yet' : `${v}% accepted`);
  const conf = (v: any) => (v == null ? '' : ` (${Math.round(Number(v) * 100)}% sure)`);
  return (
    <div>
      <Err e={err} /><Ok m={msg} />
      {rep && <div className="lg-fs-md lg-mb-3">
        {rep.totals.suggested} requests triaged, {rep.totals.decided} decided, {rep.totals.duplicates} likely duplicates. {rep.byField.map((f: any) => `${f.field}: ${pct(f.acceptanceRate)}`).join('; ')}
      </div>}
      <table className="lg-table"><thead><tr>{['Request', 'Summary', 'Type', 'Suggested priority', 'Hazard', 'Team', 'Duplicate of', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{(rows || []).map((x) => <tr key={x.requestId}>
          <td className="lg-td"><b>{x.reference}</b></td><td className="lg-td">{x.summary || x.description}</td><td className="lg-td">{x.typeName}</td>
          <td className="lg-td">{x.suggestedPriority}{conf(x.confidence?.priority)}</td><td className="lg-td">{x.suggestedHazard ? 'Yes' : 'No'}</td><td className="lg-td">{x.suggestedTeamName || ''}</td>
          <td className="lg-td">{x.duplicateReference || ''}</td><td className="lg-td"><button className="lg-btn--ghost" onClick={() => openOne(x.requestId)}>Review</button></td></tr>)}
          {rows && !rows.length && <tr><td className="lg-td lg-text-muted" colSpan={8}>Nothing waiting for triage.</td></tr>}
        </tbody></table>
      {open && <div className="lg-p-4 lg-mt-4 lg-crm-screens2__triage-queue-box">
        <h3 className="lg-fs-lg lg-crm-screens2__triage-queue-heading">{open.reference}: {open.summary}</h3>
        <div className="lg-fs-md lg-text-muted lg-mb-2">Suggested {open.source === 'ai' ? 'by the council\'s AI provider' : 'on this server from the words of the request'}. The council's own rules win where they apply.</div>
        {[
          ['type', 'Type', `${open.suggestedTypeName || open.typeName}${conf(open.confidence?.type)}`, open.reasons?.type, open.typeName],
          ['priority', 'Priority', `${open.suggestedPriority}${conf(open.confidence?.priority)}`, open.reasons?.priority, open.priority],
          ['hazard', 'Hazard', `${open.suggestedHazard ? 'Yes' : 'No'}${conf(open.confidence?.hazard)}`, open.reasons?.hazard, open.hazard ? 'Yes' : 'No'],
          ['team', 'Team', `${open.suggestedTeamName || 'None'}${open.teamSource === 'rules' ? ' (from the request type\'s routing)' : ''}`, open.reasons?.team, open.teamName || 'None'],
        ].map(([k, l, s, why, now]) => (
          <div key={k} className="lg-flex lg-gap-3 lg-items-center lg-fs-md lg-wrap lg-crm-screens2__suggested-reply-block">
            <b className="lg-crm-screens2__triage-queue-bold">{l}</b><span>Suggested: {s}</span><span className="lg-text-muted">{why}</span><span className="lg-text-muted">Now: {now}</span>
            {k === 'priority'
              ? <select className="lg-input" aria-label="Priority decision" value={choice.priority === true ? 'accept' : choice.priority === false ? 'keep' : choice.priority} onChange={(e) => setChoice({ ...choice, priority: e.target.value === 'accept' ? true : e.target.value === 'keep' ? false : e.target.value })}>
                  <option value="accept">Accept</option><option value="keep">Keep as it is</option>{PRIORITIES.map((p) => <option key={p} value={p}>Change to {p}</option>)}</select>
              : <label><input type="checkbox" checked={choice[k] === true} onChange={(e) => setChoice({ ...choice, [k]: e.target.checked })} /> Accept</label>}
          </div>
        ))}
        {open.duplicateOf && <label className="lg-block lg-fs-md lg-crm-screens2__suggested-reply-block"><input type="checkbox" checked={choice.duplicate === true} onChange={(e) => setChoice({ ...choice, duplicate: e.target.checked })} /> Link to {open.duplicateReference}{open.duplicateDistanceM != null ? `, ${open.duplicateDistanceM} m away` : ', same property'}, and tell the resident it is already being handled</label>}
        {canEdit && <button className="lg-btn" aria-busy={busy} onClick={() => run(async () => { try { await crm2.triageDecide(open.requestId, choice); setMsg(`${open.reference} triaged.`); setOpen(null); await load(); } catch (e) { setErr(errOf(e)); } })}>Save decision</button>}
      </div>}
      {set && <div className="lg-fs-md lg-mt-4">A likely duplicate is the same type within <input className="lg-input lg-crm-screens2__triage-queue-bold" aria-label="Distance in metres" value={set.duplicateDistanceM} readOnly={!canAdmin} onChange={(e) => setSet({ ...set, duplicateDistanceM: Number(e.target.value) || '' })} /> metres and <input className="lg-input lg-crm-screens2__triage-queue-input" aria-label="Days" value={set.duplicateDays} readOnly={!canAdmin} onChange={(e) => setSet({ ...set, duplicateDays: Number(e.target.value) || '' })} /> days.
        {canAdmin && <button className="lg-btn--ghost lg-ml-2" aria-busy={busy} onClick={() => run(async () => { try { setSet(await crm2.saveTriageSettings(set)); setMsg('Saved.'); } catch (e) { setErr(errOf(e)); } })}>Save</button>}</div>}
    </div>
  );
}

export function AiFeatures({ canAdmin }: { canAdmin: boolean }) {
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { crm2.aiFeatures().then(setF).catch((e) => setErr(errOf(e))); }, []);
  if (!f) return <Err e={err} />;
  const flip = (k: string, v: boolean) => crm2.saveAiFeatures({ [k]: v }).then((x) => { setF(x); setMsg('Saved.'); setErr(null); }).catch((e) => setErr(errOf(e)));
  const row = (k: string, label: string) => <label key={k} className="lg-block lg-fs-md lg-crm-screens2__ai-features-label"><input type="checkbox" checked={!!f[k]} readOnly={!canAdmin} onChange={(e) => canAdmin && flip(k, e.target.checked)} /> {label}</label>;
  return (
    <div className="lg-p-4 lg-mt-4 lg-crm-screens2__triage-queue-box">
      <h3 className="lg-fs-lg lg-crm-screens2__triage-queue-heading">AI features</h3>
      <div className="lg-fs-md lg-text-muted lg-mb-2">Each uses the provider set above. With a feature off, or no provider, the product does the same job on this server without one. Every prompt and response is kept in the AI log. Councils' data is not used to train public models: the providers offered do not train on API traffic.</div>
      <Err e={err} /><Ok m={msg} />
      {row('searchExpansion', 'Add related words to staff searches')}{row('suggestedReplies', 'Draft suggested replies for staff')}{row('triage', 'Suggest priority, hazard and a summary for new requests')}{row('residentAssistant', 'Answer residents\' questions in the app')}
    </div>
  );
}

export function KbCommunityPanel({ articleId }: { articleId: string }) {
  const [c, setC] = useState<any>(null);
  const [types, setTypes] = useState<any[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  useEffect(() => { crm2.kbCommunity(articleId).then((x) => { setC(x); setChosen(x.types.map((t: any) => t.id)); }).catch((e) => setErr(errOf(e))); api.srTypes(undefined, {}).then(setTypes).catch(() => setTypes([])); }, [articleId]);
  if (!c) return <Err e={err} />;
  return (
    <div className="lg-p-3 lg-mt-3 lg-crm-screens2__smart-search-box">
      <b className="lg-fs-md">Help and Information for residents</b>
      <div className="lg-fs-md lg-text-muted lg-crm-screens2__kb-community-panel-block">When this is on and the article is published, residents can read the external body and the public attachments in the app and on the web, without signing in. The internal body never leaves the staff side.</div>
      <label className="lg-fs-md"><input type="checkbox" checked={!!c.visible} onChange={(e) => setC({ ...c, visible: e.target.checked })} /> Show to residents</label>
      <div className="lg-fs-md lg-mt-2">Suggest it while a resident lodges:</div>
      <select multiple className="lg-input lg-w-full lg-crm-screens2__kb-community-panel-select" aria-label="Request types to suggest it on" value={chosen} onChange={(e) => setChosen(Array.from(e.target.selectedOptions).map((o) => o.value))}>
        {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      <Err e={err} /><Ok m={msg} />
      <button className="lg-btn--ghost lg-mt-2" aria-busy={busy} onClick={() => run(async () => { try { await crm2.saveKbCommunity(articleId, { visible: c.visible, typeIds: chosen }); setMsg('Saved.'); setErr(null); } catch (e) { setErr(errOf(e)); } })}>Save</button>
    </div>
  );
}

export function KbResidentFeedback() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { crm2.kbFeedback().then(setRows).catch((e) => setErr(errOf(e))); }, []);
  return (
    <div>
      <Err e={err} />
      <div className="lg-fs-md lg-text-muted lg-mb-2">What residents said when asked "Was this helpful?" at the end of each article.</div>
      <table className="lg-table"><thead><tr>{['Article', 'Shown to residents', 'Views', 'Helpful', 'Not helpful', 'Latest comments'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{(rows || []).map((r) => <tr key={r.id}><td className="lg-td">{r.title}</td><td className="lg-td">{r.visible ? 'Yes' : 'No'}</td><td className="lg-td">{r.views || 0}</td>
          <td className="lg-td">{r.helpful}</td><td className="lg-td">{r.notHelpful}</td><td className="lg-td">{(r.comments || []).map((c: any, i: number) => <div key={i}>{c.helpful ? 'Helpful' : 'Not helpful'}: {c.comment}</div>)}</td></tr>)}
          {rows && !rows.length && <tr><td className="lg-td lg-text-muted" colSpan={6}>No published articles yet.</td></tr>}
        </tbody></table>
    </div>
  );
}

export function StatePackCard({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const load = () => crm2.statePacks().then(setD).catch((e) => setErr(errOf(e)));
  useEffect(() => { load(); }, []);
  if (!d) return <Err e={err} />;
  return (
    <div className="lg-p-4 lg-mt-4 lg-crm-screens2__triage-queue-box">
      <h3 className="lg-fs-lg lg-crm-screens2__triage-queue-heading">State configuration packs</h3>
      <div className="lg-fs-md lg-text-muted lg-mb-2">Sets the council's state and time zone, loads that state's public holidays, title types, planning zones and kerbside bins, and adds a starter catalogue of request types and help articles. Nothing already set up is removed: an old title type or zone still in use stays.</div>
      <Err e={err} /><Ok m={msg} />
      {d.available.map((p: any) => <div key={p.state} className="lg-flex lg-gap-3 lg-items-center lg-fs-md lg-crm-screens2__ai-features-label">
        <b>{p.name}</b><span className="lg-text-muted">{p.titles} title types, {p.zones} zones, {p.bins} bins, {p.requestTypes} request types, {p.articles} articles</span>
        {canEdit && <button className="lg-btn" aria-busy={busy} onClick={() => run(async () => { try { const r = await crm2.loadStatePack(p.state); setMsg(`${p.name} loaded: ${r.summary.titles?.added ?? 0} title types, ${r.summary.zones?.added ?? 0} zones, ${r.summary.requestTypes ?? 0} request types and ${r.summary.articles ?? 0} articles added.`); setErr(null); await load(); } catch (e) { setErr(errOf(e)); } })}>Load the {p.name} pack</button>}
      </div>)}
      {d.history.length > 0 && <div className="lg-fs-md lg-text-muted lg-mt-2">{d.history.map((h: any, i: number) => <div key={i}>{h.state} loaded {fmtDateTime(h.loadedAt)}{h.loadedBy ? ` by ${h.loadedBy}` : ''}</div>)}</div>}
    </div>
  );
}
