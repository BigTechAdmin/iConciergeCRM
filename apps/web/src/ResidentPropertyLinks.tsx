import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, useFlash, StatusChip } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
import './styles/screens/batch5.css';

/* =============================================================================
 * RESIDENT PROPERTY LINKS: what residents linked themselves, checked after the fact.
 *
 * Since migration 0325 a resident links their own property in the app and can use
 * it at once (bin days, zoning, requests, bookings). The rates account opens only
 * when an owner or managing agent proves the rates notice, and a tenant never
 * sees it. Nobody waits on this screen to use the app.
 *
 * What this screen is for is the officer's look AFTERWARDS, ordered by what most
 * needs a person:
 *   * a rates check the app could not do (no notice issued yet), or one locked
 *     after too many wrong attempts;
 *   * a resident who proved the notice but whose surname is not on the owner or
 *     ratepayer record (a spouse, a company, a new purchaser, or a problem);
 *   * everything nobody has looked at yet.
 *
 * Addresses the register could not place still arrive as Property Claims, which
 * is the screen beside this one.
 * ========================================================================== */

const QUEUES = [['check', 'Needs a look'], ['rates', 'Rates checks'], ['', 'All linked'], ['ended', 'Ended']] as const;
const REL: Record<string, string> = { owner: 'Owner', agent: 'Managing agent', tenant: 'Tenant', occupier: 'Occupier' };
const RATES: Record<string, { label: string; tone: 'neutral' | 'progress' | 'waiting' | 'good' | 'warning' | 'bad' }> = {
  verified: { label: 'Rates proved', tone: 'good' },
  unverified: { label: 'Rates not proved', tone: 'neutral' },
  not_applicable: { label: 'No rates (tenant)', tone: 'neutral' },
  staff_check: { label: 'Rates: staff check', tone: 'waiting' },
  locked: { label: 'Rates: locked', tone: 'bad' },
};
const CHECK: Record<string, { label: string; tone: 'neutral' | 'progress' | 'waiting' | 'good' | 'warning' | 'bad' }> = {
  unchecked: { label: 'Not looked at', tone: 'waiting' },
  confirmed: { label: 'Confirmed', tone: 'good' },
  queried: { label: 'Queried', tone: 'warning' },
  recorded: { label: 'On the property record', tone: 'good' },
};
const METHOD: Record<string, string> = {
  assessment_and_notice: 'assessment number and notice amount',
  assessment_only: 'assessment number',
  staff: 'an officer',
};

export function ResidentPropertyLinks({ canEdit = true, onOpenCustomer }: { canEdit?: boolean; onOpenCustomer?: (id: string) => void }) {
  const [queue, setQueue] = useState<string>('check');
  const [rows, setRows] = useState<any[]>([]);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');

  const load = () => api.residentPropertyLinks(queue || undefined)
    .then((r) => { setRows(r || []); setLoadErr(null); })
    .catch((e: any) => { setRows([]); setLoadErr(`The resident property links could not be loaded, so none are listed. This is not the same as there being none. ${e?.message || String(e)}`.trim()); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [queue]);

  const cols: GridCol[] = [
    { key: 'address', label: 'Property', render: (r) => <b className="lg-text-brand">{r.address}</b> },
    { key: 'customer', label: 'Resident', render: (r) => <span className={`${(onOpenCustomer) ? 'lg-resident-property-links__span-i1--v1a' : 'lg-resident-property-links__span-i1--v1b'}`} onClick={() => onOpenCustomer && r.customerId && onOpenCustomer(r.customerId)}>{r.customer || 'Unnamed'}{r.customerNumber ? ` · ${r.customerNumber}` : ''}</span> },
    { key: 'relationship', label: 'Says they are', render: (r) => REL[r.relationship] || r.relationship },
    { key: 'ratesStatus', label: 'Rates account', render: (r) => <StatusChip label={RATES[r.ratesStatus]?.label || r.ratesStatus} tone={RATES[r.ratesStatus]?.tone || 'neutral'} />, value: (r) => r.ratesStatus },
    { key: 'nameMatches', label: 'Name on owner record', render: (r) => r.nameMatches === true ? 'Matches' : r.nameMatches === false ? <StatusChip label="Does not match" tone="warning" /> : <span className="lg-text-muted">Not compared</span>, value: (r) => String(r.nameMatches) },
    { key: 'ownersOfRecord', label: 'Owners of record', render: (r) => r.ownersOfRecord || <span className="lg-text-muted">None recorded</span> },
    { key: 'staffCheck', label: 'Officer check', render: (r) => <StatusChip label={CHECK[r.staffCheck]?.label || r.staffCheck} tone={CHECK[r.staffCheck]?.tone || 'neutral'} />, value: (r) => r.staffCheck },
    { key: 'createdAt', label: 'Linked', render: (r) => fmtDate(r.createdAt), value: (r) => r.createdAt },
  ];

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Customers', 'Resident Property Links')} />
      <div className="lg-p-5">
        {flashRegion}
        <div className="lg-fs-md lg-text-muted lg-mb-3 lg-resident-property-links__box">
          Residents link their own property in the app and can use it straight away for bin days, requests and bookings.
          The rates account opens only when an owner or managing agent proves their rates notice, and a tenant never sees it.
          Nothing here holds a resident up: this is where an officer checks the links afterwards, starting with the ones that need a person.
        </div>
        <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4 lg-wrap">
          <div className="lg-inline-flex lg-p-1 lg-resident-property-links__box-2">
            {QUEUES.map(([k, l]) => <button key={k} onClick={() => setQueue(k)} className={`lg-pointer lg-fs-md lg-fw-600 lg-resident-property-links__btn ${(queue === k) ? 'lg-resident-property-links__button-i2--v1a' : 'lg-resident-property-links__button-i2--v1b'}`}>{l}</button>)}
          </div>
          {canEdit && <button className="lg-btn--ghost" onClick={() => setShowSettings(true)}>How residents link properties</button>}
        </div>
        <DataGrid gridId="resident_property_links" columns={cols} rows={rows} error={loadErr}
          actions={[{ label: 'Open', onClick: (r: any) => setOpen(r) }]}
          empty={emptyState(queue === 'check' ? 'Nothing needs a look.' : 'No resident property links here.',
            'A row appears when a resident links a property to their app account themselves. The ones an officer should look at come first: rates checks the app could not make, locked checks, and names that do not match the owner record.')} />
      </div>
      {open && <LinkDrawer link={open} canEdit={canEdit} onClose={() => setOpen(null)} onDone={(m) => { setOpen(null); setFlash(m); load(); }} />}
      {showSettings && <SettingsDrawer onClose={() => setShowSettings(false)} onSaved={() => { setShowSettings(false); setFlash('Saved. Residents see the change the next time they open the app.'); }} />}
    </div>
  );
}

function LinkDrawer({ link, canEdit, onClose, onDone }: { link: any; canEdit: boolean; onClose: () => void; onDone: (m: string) => void }) {
  const [record, setRecord] = useState<{ owners: any[]; assessments: any[] } | null>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [note, setNote] = useState('');
  const [assessmentId, setAssessmentId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const active = link.status === 'active' && canEdit;

  useEffect(() => {
    api.residentLinkOwnersOfRecord(link.propertyId).then((r) => { setRecord(r); if (r?.assessments?.length === 1) setAssessmentId(r.assessments[0].id); }).catch(() => setRecord({ owners: [], assessments: [] }));
    api.residentLinkEvents(link.id).then(setEvents).catch(() => setEvents([]));
  }, [link.id, link.propertyId]);

  async function act(action: string, done: string) {
    setErr(null); setBusy(true);
    try {
      await api.residentLinkAct(link.id, { action, note: note.trim() || undefined, assessmentId: assessmentId || undefined });
      onDone(done);
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  }
  const ratesRel = link.relationship === 'owner' || link.relationship === 'agent';

  return (
    <Drawer width={560} title="Resident property link" onClose={onClose}
      footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      <div className="lg-drawer-body">
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-field lg-p-3 lg-resident-property-links__link-drawer-box">
          <div className="lg-fs-md lg-fw-700">{link.customer || 'Unnamed'}{link.customerNumber ? ` · ${link.customerNumber}` : ''}</div>
          <div className="lg-fs-md lg-mt-1 lg-resident-property-links__link-drawer-box-2">Linked <b>{link.address}</b> as <b>{REL[link.relationship] || link.relationship}</b></div>
          {!!link.customerEmail && <div className="lg-fs-sm lg-text-muted lg-mt-1">{link.customerEmail}</div>}
          <div className="lg-mt-2 lg-flex lg-gap-2 lg-wrap">
            <StatusChip label={RATES[link.ratesStatus]?.label || link.ratesStatus} tone={RATES[link.ratesStatus]?.tone || 'neutral'} />
            <StatusChip label={CHECK[link.staffCheck]?.label || link.staffCheck} tone={CHECK[link.staffCheck]?.tone || 'neutral'} />
          </div>
          {link.ratesStatus === 'verified' && <div className="lg-fs-md lg-text-muted lg-mt-2">
            Rates proved {fmtDate(link.ratesVerifiedAt)} by {METHOD[link.ratesVerifiedMethod] || link.ratesVerifiedMethod}{link.assessmentNumber ? `, assessment ${link.assessmentNumber}` : ''}.
            {link.nameMatches === false && <b className="lg-resident-property-links__link-drawer-strong"> The resident's surname is not on the owner or ratepayer record.</b>}
          </div>}
          {link.failedAttempts > 0 && <div className="lg-fs-md lg-text-muted lg-mt-1">{link.failedAttempts} rates attempt{link.failedAttempts === 1 ? '' : 's'} that did not match.{link.lockedUntil ? ` Locked until ${new Date(link.lockedUntil).toLocaleString('en-AU')}.` : ''}</div>}
          {!!link.staffNote && <div className="lg-fs-md lg-mt-2">Officer note: {link.staffNote}</div>}
        </div>

        <div className="lg-field">
          <label className="lg-label">What the council's own records say about this property</label>
          {!record ? <div className="lg-hint">Loading…</div> : <>
            {record.owners.length === 0 ? <div className="lg-hint">No owner, ratepayer or occupier is recorded on this property.</div>
              : record.owners.map((o, i) => <div key={i} className="lg-fs-md">{o.name}{o.customerNumber ? ` · ${o.customerNumber}` : ''} <span className="lg-text-muted">({o.role})</span></div>)}
            {record.assessments.map((a) => <div key={a.id} className="lg-fs-md lg-text-muted lg-mt-1">Assessment {a.assessmentNumber}{a.ratepayer ? `, ratepayer ${a.ratepayer}` : ''}</div>)}
          </>}
        </div>

        {active && <>
          <div className="lg-field">
            <label className="lg-label" htmlFor="rpl-note">Note</label>
            <input id="rpl-note" className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you checked, for example: matched the transfer on the title search" />
            <div className="lg-hint">Required to give or remove rates access, add them to the property record, or remove the link. The resident is not shown this note.</div>
          </div>
          {ratesRel && link.ratesStatus !== 'verified' && record && record.assessments.length > 1 && (
            <div className="lg-field">
              <label className="lg-label" htmlFor="rpl-asmt">Rates assessment to open</label>
              <select id="rpl-asmt" className="lg-input" value={assessmentId} onChange={(e) => setAssessmentId(e.target.value)}>
                <option value="">Choose…</option>
                {record.assessments.map((a) => <option key={a.id} value={a.id}>{a.assessmentNumber}</option>)}
              </select>
            </div>
          )}
          <div className="lg-flex lg-wrap lg-gap-2 lg-mb-4">
            <button className="lg-btn" disabled={busy} onClick={() => act('confirm', 'Link confirmed.')}>Confirm, nothing to do</button>
            <button className="lg-btn--ghost" disabled={busy} onClick={() => act('query', 'Link marked as queried.')}>Query it</button>
            {ratesRel && link.ratesStatus !== 'verified' && <button className="lg-btn--ghost" disabled={busy} onClick={() => act('grant_rates', 'Rates account opened for the resident.')}>Give rates access</button>}
            {link.ratesStatus === 'verified' && <button className="lg-btn--ghost" disabled={busy} onClick={() => act('remove_rates', 'Rates access removed.')}>Remove rates access</button>}
            {(link.ratesStatus === 'locked' || link.lockedUntil) && <button className="lg-btn--ghost" disabled={busy} onClick={() => act('unlock', 'Rates check unlocked.')}>Unlock the rates check</button>}
            <button className="lg-btn--ghost" disabled={busy} onClick={() => act('record', 'Added to the property record.')}>Add to the property record</button>
            <button className="lg-btn--ghost lg-text-danger" disabled={busy} onClick={() => act('end', 'Link removed and the resident told.')}>Remove the link</button>
          </div>
        </>}

        <div className="lg-field">
          <label className="lg-label">History</label>
          {events.length === 0 ? <div className="lg-hint">Nothing recorded yet.</div> : events.map((e, i) => (
            <div key={i} className="lg-fs-md lg-resident-property-links__link-drawer-box-3">
              <span className="lg-text-muted">{new Date(e.createdAt).toLocaleString('en-AU')}</span> {e.detail}{e.staffName ? <span className="lg-text-muted"> ({e.staffName})</span> : null}
            </div>
          ))}
        </div>
      </div>
    </Drawer>
  );
}

function SettingsDrawer({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [s, setS] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.residentLinkSettings().then(setS).catch((e: any) => setErr(e?.message || String(e))); }, []);
  async function save() {
    setBusy(true); setErr(null);
    try { await api.saveResidentLinkSettings(s); onSaved(); } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer width={520} title="How residents link properties" onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{s && <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>}</>}>
      <div className="lg-drawer-body">
        {err && <div className="lg-err" role="alert">{err}</div>}
        {s && <>
          <div className="lg-field">
            <label className="lg-label lg-flex lg-gap-2 lg-items-center">
              <input type="checkbox" checked={s.selfLink} onChange={(e) => setS({ ...s, selfLink: e.target.checked })} />
              Residents link a property themselves and use it straight away
            </label>
            <div className="lg-hint">Turned off, every property a resident adds waits for an officer on Property Claims, as it did before.</div>
          </div>
          <div className="lg-field">
            <label className="lg-label" htmlFor="rpl-proof">To open the rates account, an owner or agent must give</label>
            <select id="rpl-proof" className="lg-input" value={s.ratesProof} onChange={(e) => setS({ ...s, ratesProof: e.target.value })}>
              <option value="assessment_and_notice">The assessment number and the amount on their latest rates notice (recommended)</option>
              <option value="assessment_only">The assessment number only</option>
              <option value="staff">Nothing online: an officer checks every one</option>
            </select>
            <div className="lg-hint">
              The assessment number alone is printed on every notice and certificate and is often sequential, so somebody who has seen one notice, or can guess, could open another owner's account.
              Asking for the latest notice amount as well means they must hold the current notice.
            </div>
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1">
              <label className="lg-label" htmlFor="rpl-att">Wrong attempts before it locks</label>
              <input id="rpl-att" className="lg-input" type="number" min={1} max={20} value={s.maxAttempts} onChange={(e) => setS({ ...s, maxAttempts: Number(e.target.value) })} />
            </div>
            <div className="lg-field lg-flex-1">
              <label className="lg-label" htmlFor="rpl-lock">Locked for (hours)</label>
              <input id="rpl-lock" className="lg-input" type="number" min={1} max={168} value={s.lockHours} onChange={(e) => setS({ ...s, lockHours: Number(e.target.value) })} />
            </div>
          </div>
        </>}
      </div>
    </Drawer>
  );
}
