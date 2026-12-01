import { useEffect, useState } from 'react';
import { cmLive } from './api';
import { fmtDateTime, StatusChip } from './ui';
import { PasswordInput } from './PasswordInput';
import './styles/screens/batch1.css';

/* =============================================================================
 * ADMINISTRATION, EDRMS, CONTENT MANAGER (LIVE). CRM-11, migration 0454.
 *
 * The connection to the council's OpenText Content Manager Service API, where
 * each kind of iConciergeCRM item goes, and the work list. The Service API's
 * address is not typed here: the person who installed iConciergeCRM sets
 * CM_SERVICEAPI_URL in the environment file, for the reason the drop folder's
 * path is not typed here either. The credential is typed here, stored sealed,
 * and never shown again.
 * ===========================================================================*/
const KIND_LABEL: Record<string, string> = {
  customer: 'Customer documents', property: 'Property documents', service_request: 'Service request documents',
  complaint: 'Complaint documents', default: 'Everything else',
};

export function ContentManagerConnector({ canConfigure }: { canConfigure: boolean }) {
  const [st, setSt] = useState<any>(null);
  const [q, setQ] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<any>({});
  const [editKind, setEditKind] = useState<string | null>(null);
  const [map, setMap] = useState<any>({});

  const load = async () => {
    try {
      const s = await cmLive.status();
      setSt(s);
      setForm({ authKind: s.authKind, username: s.username, secret: '', webClientUrl: s.webClientUrl, timeoutMs: s.timeoutMs,
        maxAttempts: s.maxAttempts, fallbackToDrop: s.fallbackToDrop, openSecurityLevels: (s.openSecurityLevels || []).join(', '), extrefClause: s.extrefClause });
      setQ(await cmLive.queue().catch(() => null));
    } catch (e: any) { setErr(e?.message || String(e)); }
  };
  useEffect(() => { load(); }, []);

  const act = async (fn: () => Promise<any>, done: (r: any) => string) => {
    setBusy(true); setErr(null); setFlash(null);
    try { const r = await fn(); setFlash(done(r)); await load(); }
    catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };
  const save = (extra: any = {}) => act(() => cmLive.saveConfig({
    ...form, secret: form.secret || undefined, timeoutMs: Number(form.timeoutMs), maxAttempts: Number(form.maxAttempts),
    openSecurityLevels: String(form.openSecurityLevels || '').split(',').map((x) => x.trim()).filter(Boolean), ...extra,
  }), () => extra.enabled === true ? 'The connector is on. Documents are sent within a minute of being filed.' : extra.enabled === false ? 'The connector is off. Nothing more is sent to Content Manager.' : 'Saved.');

  if (!st) return <div className="lg-text-muted">{err || 'Loading…'}</div>;
  const field = (label: string, el: any, hint?: string) => (
    <label className="lg-block lg-mb-3">
      <div className="lg-fs-md lg-fw-700 lg-text-ink lg-mb-1">{label}</div>
      {el}
      {hint && <div className="lg-hint lg-mt-1" >{hint}</div>}
    </label>
  );
  const sum = st.summary || {};

  return (
    <div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {flash && <div className="lg-hint lg-text-brand lg-mb-3" role="status">{flash}</div>}

      <div className="lg-p-4 lg-mb-4 lg-content-manager-connector__box-bordered-rounded">
        <div className="lg-group-head lg-content-manager-connector__box-spaced">The connection</div>
        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-3">
          <StatusChip label={st.enabled ? (st.boundHere ? 'On' : 'On elsewhere, not here') : 'Off'} tone={st.enabled && st.boundHere ? 'good' : st.enabled ? 'bad' : 'neutral'} />
          <span className="lg-fs-md">Service API: <b>{st.serviceApiUrl || 'not set'}</b></span>
          {st.lastTest && <span className={`lg-fs-md ${(st.lastTest.ok) ? 'lg-content-manager-connector__span-i1--v1a' : 'lg-content-manager-connector__span-i1--v1b'}`}>Last tried {fmtDateTime(st.lastTest.at)}: {st.lastTest.detail}</span>}
        </div>
        {st.serviceApiProblem && <div className="lg-err lg-mb-3" role="alert">{st.serviceApiProblem}</div>}
        {st.boundProblem && <div className="lg-err lg-mb-3" role="alert">{st.boundProblem}</div>}
        <div className="lg-flex lg-gap-6 lg-wrap lg-fs-md lg-mb-3">
          <span>Waiting <b>{sum.waiting ?? 0}</b></span><span>Being retried <b>{sum.retrying ?? 0}</b></span>
          <span>Held for a mapping <b>{sum.held ?? 0}</b></span><span>Handed to the drop folder <b>{sum.fellBack ?? 0}</b></span>
          <span>Failed <b className={`${(sum.failed) ? 'lg-content-manager-connector__b-i2--v1a' : ''}`}>{sum.failed ?? 0}</b></span><span>Captured <b>{sum.captured ?? 0}</b></span>
        </div>
        {canConfigure && (
          <div className="lg-flex lg-gap-2 lg-wrap">
            <button className="lg-btn--ghost" disabled={busy} onClick={() => act(cmLive.test, (r) => r.detail)}>Test the connection</button>
            {st.enabled
              ? <button className="lg-btn--ghost" disabled={busy} onClick={() => save({ enabled: false })}>Switch off</button>
              : <button className="lg-btn" disabled={busy} onClick={() => save({ enabled: true })}>Switch on here</button>}
            {st.enabled && !st.boundHere && <button className="lg-btn" disabled={busy} onClick={() => save({ enabled: true })}>Switch on here instead</button>}
            {st.enabled && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(cmLive.run, (r) => r.detail)}>Send what is waiting now</button>}
            {st.enabled && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => cmLive.enqueue({}), (r) => `${r.queued} earlier document(s) queued.`)}>Queue documents filed before</button>}
          </div>
        )}
      </div>

      <div className="lg-p-4 lg-mb-4 lg-content-manager-connector__box-bordered-rounded">
        <div className="lg-group-head lg-content-manager-connector__box-spaced">Signing in to Content Manager</div>
        <div className="lg-grid lg-content-manager-connector__box-gap lg-content-manager-connector__div-i3">
          {field('How iConciergeCRM signs in', (
            <select className="lg-input" disabled={!canConfigure} value={form.authKind} onChange={(e) => setForm({ ...form, authKind: e.target.value })}>
              <option value="basic">A Content Manager user name and password</option>
              <option value="bearer">A token from the council's identity provider</option>
            </select>))}
          {form.authKind === 'basic' && field('User name', <input className="lg-input" disabled={!canConfigure} value={form.username || ''} onChange={(e) => setForm({ ...form, username: e.target.value })} />, 'A Content Manager service account that may create records in the record types and containers below.')}
          {field(form.authKind === 'basic' ? 'Password' : 'Token', <PasswordInput type="password" autoComplete="new-password" className="lg-input" disabled={!canConfigure} value={form.secret || ''} placeholder={st.hasSecret ? 'Stored. Type to replace it.' : ''} onChange={(e) => setForm({ ...form, secret: e.target.value })} />, 'Stored sealed. It is never shown again.')}
          {field('Web client address', <input className="lg-input" disabled={!canConfigure} value={form.webClientUrl || ''} placeholder="https://cm.council.nsw.gov.au/ContentManagerWeb/?uri={uri}" onChange={(e) => setForm({ ...form, webClientUrl: e.target.value })} />, 'Optional. With {uri} where the record goes, so staff can open a record in Content Manager itself.')}
          {field('Security levels every officer may see', <input className="lg-input" disabled={!canConfigure} value={form.openSecurityLevels || ''} onChange={(e) => setForm({ ...form, openSecurityLevels: e.target.value })} />, 'Separated by commas. Records at any other level show only to records officers (disposal.view) and administrators.')}
          {field('Tries before giving up', <input type="number" min={1} max={50} className="lg-input" disabled={!canConfigure} value={form.maxAttempts} onChange={(e) => setForm({ ...form, maxAttempts: e.target.value })} />, 'Each try waits twice as long as the last, up to six hours.')}
          {field('Seconds to wait for an answer', <input type="number" min={2} max={300} className="lg-input" disabled={!canConfigure} value={Math.round(Number(form.timeoutMs || 30000) / 1000)} onChange={(e) => setForm({ ...form, timeoutMs: Number(e.target.value) * 1000 })} />)}
          {field('External reference search word', <input className="lg-input" disabled={!canConfigure} value={form.extrefClause || ''} onChange={(e) => setForm({ ...form, extrefClause: e.target.value })} />, 'What your Content Manager calls the external ID search, used to find a record a lost reply had already made. Usually externalId.')}
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-content-manager-connector__label-spaced">
          <input type="checkbox" disabled={!canConfigure} checked={!!form.fallbackToDrop} onChange={(e) => setForm({ ...form, fallbackToDrop: e.target.checked })} />
          When a document still cannot be sent after the last try, hand it to the drop folder (if one is set up)
        </label>
        {canConfigure && <button className="lg-btn" disabled={busy} onClick={() => save()}>Save</button>}
      </div>

      <div className="lg-p-4 lg-mb-4 lg-content-manager-connector__box-bordered-rounded">
        <div className="lg-group-head lg-content-manager-connector__box-spaced">Where documents go</div>
        <table className="lg-w-full lg-collapse lg-fs-md">
          <thead><tr>{['Documents', 'Record type', 'Classification', 'Security level', 'Container', 'Fields', ''].map((h, i) => <th key={i} className="lg-text-left lg-text-muted lg-fw-600 lg-content-manager-connector__head-rule-bottom-padded">{h}</th>)}</tr></thead>
          <tbody>
            {(st.itemKinds || []).map((k: string) => {
              const m = (st.mappings || []).find((x: any) => x.itemKind === k);
              return (
                <tr key={k}>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top"><b>{KIND_LABEL[k]}</b></td>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{m?.recordType || <span className="lg-text-muted">Not mapped</span>}</td>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{m?.classification || ''}</td><td className="lg-content-manager-connector__cell-rule-bottom-v-top">{m?.securityLevel || ''}</td>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{!m ? '' : m.containerMode === 'none' ? 'None' : m.containerMode === 'fixed' ? m.fixedContainer : `One ${m.containerRecordType} each`}</td>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{m ? Object.keys(m.additionalFields || {}).join(', ') : ''}</td>
                  <td className="lg-text-right lg-nowrap lg-content-manager-connector__cell-rule-bottom-v-top">
                    {canConfigure && <button className="lg-btn--ghost" onClick={() => { setEditKind(k); setMap(m ? { ...m, fieldsText: Object.entries(m.additionalFields || {}).map(([a, b]) => `${a}=${b}`).join('\n') } : { recordType: 'Document', containerMode: k === 'default' ? 'none' : 'per_item', containerRecordType: '', fieldsText: '' }); }}>{m ? 'Change' : 'Map'}</button>}
                    {canConfigure && m && <button className="lg-btn--ghost lg-ml-2" onClick={() => act(() => cmLive.deleteMapping(k), () => 'Mapping removed.')}>Remove</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {editKind && (
          <div className="lg-mt-3 lg-pt-3 lg-content-manager-connector__box-rule-top">
            <div className="lg-fw-700 lg-mb-2">{KIND_LABEL[editKind]}</div>
            <div className="lg-grid lg-content-manager-connector__box-gap lg-content-manager-connector__div-i4">
              {field('Record type', <input className="lg-input" value={map.recordType || ''} onChange={(e) => setMap({ ...map, recordType: e.target.value })} />, 'As Content Manager names it, for example Document.')}
              {field('Classification', <input className="lg-input" value={map.classification || ''} onChange={(e) => setMap({ ...map, classification: e.target.value })} />, 'Optional.')}
              {field('Security level', <input className="lg-input" value={map.securityLevel || ''} onChange={(e) => setMap({ ...map, securityLevel: e.target.value })} />, 'For ordinary documents. A confidential marking uses the access mapping on the Settings tab.')}
              {field('Container', (
                <select className="lg-input" value={map.containerMode} onChange={(e) => setMap({ ...map, containerMode: e.target.value })}>
                  <option value="none">None</option>
                  <option value="fixed">One container for all of them</option>
                  {editKind !== 'default' && <option value="per_item">A container for each {editKind.replace('_', ' ')}</option>}
                </select>))}
              {map.containerMode === 'fixed' && field('Container record number', <input className="lg-input" value={map.fixedContainer || ''} onChange={(e) => setMap({ ...map, fixedContainer: e.target.value })} />)}
              {map.containerMode === 'per_item' && field('Container record type', <input className="lg-input" value={map.containerRecordType || ''} onChange={(e) => setMap({ ...map, containerRecordType: e.target.value })} />, 'For example Customer File. Made once for each, the first time a document needs it.')}
            </div>
            {field('Additional fields', <textarea className="lg-input lg-content-manager-connector__textarea-min-h70-inherit-font" value={map.fieldsText || ''} onChange={(e) => setMap({ ...map, fieldsText: e.target.value })} />,
              `One per line, as ContentManagerField=value. Values: ${Object.keys(st.fieldTokens || {}).join(', ')}.`)}
            <div className="lg-flex lg-gap-2">
              <button className="lg-btn" disabled={busy} onClick={() => {
                const additionalFields: Record<string, string> = {};
                for (const line of String(map.fieldsText || '').split('\n')) { const [a, b] = line.split('='); if (a && b) additionalFields[a.trim()] = b.trim(); }
                act(() => cmLive.saveMapping(editKind, { ...map, additionalFields }), () => { setEditKind(null); return 'Mapping saved.'; });
              }}>Save mapping</button>
              <button className="lg-btn--ghost" onClick={() => setEditKind(null)}>Cancel</button>
            </div>
          </div>
        )}
      </div>

      <div className="lg-p-4 lg-mb-4 lg-content-manager-connector__box-bordered-rounded">
        <div className="lg-group-head lg-content-manager-connector__box-spaced">Not captured yet</div>
        {!q?.rows?.length ? <div className="lg-text-muted lg-fs-md">Nothing is waiting.</div> : (
          <table className="lg-w-full lg-collapse lg-fs-md">
            <thead><tr>{['Document', 'Where it is', 'Tries', 'Next try', 'Reason', ''].map((h, i) => <th key={i} className="lg-text-left lg-text-muted lg-fw-600 lg-content-manager-connector__head-rule-bottom-padded">{h}</th>)}</tr></thead>
            <tbody>
              {q.rows.map((r: any) => (
                <tr key={r.id}>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{r.title}</td>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{r.status === 'failed' ? <StatusChip label="Failed" tone="bad" /> : r.fellBackAt ? 'Handed to the drop folder' : r.statusDetail ? 'Held' : r.attempts ? 'Being retried' : 'Waiting'}</td>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{r.attempts}</td><td className="lg-content-manager-connector__cell-rule-bottom-v-top">{r.nextTry ? fmtDateTime(r.nextTry) : ''}</td>
                  <td className="lg-content-manager-connector__cell-max-w420-rule-bottom">{r.statusDetail || r.lastError || ''}</td>
                  <td className="lg-text-right lg-content-manager-connector__cell-rule-bottom-v-top">{canConfigure && (r.status === 'failed' || r.fellBackAt) && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => cmLive.requeue([r.id]), () => 'Queued to be tried again.')}>Try again</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="lg-p-4 lg-mb-4 lg-content-manager-connector__box-bordered-rounded">
        <div className="lg-group-head lg-content-manager-connector__box-spaced">Recent calls to Content Manager</div>
        {!q?.calls?.length ? <div className="lg-text-muted lg-fs-md">None yet.</div> : (
          <table className="lg-w-full lg-collapse lg-fs-md">
            <thead><tr>{['When', 'What', 'Answer', 'Record', 'Detail'].map((h) => <th key={h} className="lg-text-left lg-text-muted lg-fw-600 lg-content-manager-connector__head-rule-bottom-padded">{h}</th>)}</tr></thead>
            <tbody>
              {q.calls.map((c: any, i: number) => (
                <tr key={i}>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{fmtDateTime(c.at)}</td><td className="lg-content-manager-connector__cell-rule-bottom-v-top">{c.op}</td>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{c.ok ? <StatusChip label="OK" tone="good" /> : <StatusChip label={c.httpStatus ? String(c.httpStatus) : 'Failed'} tone="bad" />}</td>
                  <td className="lg-content-manager-connector__cell-rule-bottom-v-top">{c.recordNumber || ''}</td><td className="lg-content-manager-connector__cell-max-w480-rule-bottom">{c.detail || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

