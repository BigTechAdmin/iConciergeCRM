import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, useFlash, StatusChip } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm } from './Dialog';
import './styles/screens/batch5.css';
const TABS = [['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['superseded', 'Closed'], ['', 'All']] as const;
const ROLES = [['owner', 'Owner'], ['ratepayer', 'Ratepayer'], ['tenant', 'Tenant'], ['agent', 'Managing agent']];

/* Pending, approved, rejected — three of statusTone's own words, and the three
 * colour pairs that were here (a fourth amber, a third green, a second red) are
 * gone. A status with no tone in the map used to be drawn with NO colour at all,
 * which is a chip a reader cannot see; the shared chip falls back to neutral. */
const statusPill = (s: string) => <StatusChip status={s} />;

/**
 * Property Claims — staff review of the "Add a property" requests residents lodge
 * in the app. Approving VERIFIES ownership and links the property to the
 * resident's account (finally granting them access); rejecting records a reason.
 */
export function PropertyClaims({ canEdit = true, onOpenCustomer }: { canEdit?: boolean; onOpenCustomer?: (id: string) => void }) {
  const [status, setStatus] = useState<string>('pending');
  const [rows, setRows] = useState<any[]>([]);
  const [review, setReview] = useState<any | null>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 4.5-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  /* A failed read used to be written as an empty register, so a permission
     refusal, a stopped database or a half-started server all rendered as a
     confident sentence saying there is nothing here - which is a sentence an
     officer acts on by doing nothing. The grid has taken an `error` prop for
     exactly this since it was written; fifteen other screens were fixed and
     this pass was not finished. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.customerPropertyClaims(status || undefined).then((r) => { setRows(r); setLoadErr(null); })
    .catch((e: any) => { setRows([]); setLoadErr(`The property claims could not be loaded, so none are listed. This is not the same as there being none waiting. ${e?.message || String(e)}`.trim()); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [status]);
  const flash = (m: string) => { setFlash(m); };
  const pendingCount = rows.filter((r) => r.status === 'pending').length;

  const cols: GridCol[] = [
    { key: 'addressText', label: 'Claimed property', render: (r) => <b className="lg-text-brand">{r.addressText}</b> },
    { key: 'customer', label: 'Resident', render: (r) => <span className={`${(onOpenCustomer) ? 'lg-property-claims__span-i1--v1a' : 'lg-property-claims__span-i1--v1b'}`} onClick={() => onOpenCustomer && r.customerId && onOpenCustomer(r.customerId)}>{r.customer || '—'}{r.customerNumber ? ` · ${r.customerNumber}` : ''}</span> },
    { key: 'relationship', label: 'Relationship', render: (r) => <span className="lg-capitalize">{r.relationship || '—'}</span> },
    { key: 'assessmentRef', label: 'Rates ref', render: (r) => r.assessmentRef || '—' },
    { key: 'status', label: 'Status', render: (r) => statusPill(r.status), value: (r) => r.status },
    { key: 'createdAt', label: 'Requested', render: (r) => fmtDate(r.createdAt), value: (r) => r.createdAt },
    { key: 'linkedProperty', label: 'Linked to', render: (r) => r.linkedProperty || (r.reviewNote ? <span className="lg-text-muted">{r.reviewNote}</span> : '—') },
  ];
  const actions = canEdit ? [
    { label: 'Review', onClick: (r: any) => setReview({ ...r, propertyId: null, role: r.relationship && ['owner', 'ratepayer', 'tenant', 'agent'].includes(r.relationship) ? r.relationship : 'owner', note: '' }), hide: (r: any) => r.status !== 'pending' },
    { label: 'View', onClick: (r: any) => setReview({ ...r, readOnly: true }), hide: (r: any) => r.status === 'pending' },
  ] : [];

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Customers', 'Property Claims')} />
      <div className="lg-p-5">
        {flashRegion}
        <div className="lg-fs-md lg-text-muted lg-mb-3">
          Residents can ask, from the app, to have a property linked to their account. For security, the link is only ever created here after a staff member verifies ownership.
          {pendingCount > 0 && <b className="lg-property-claims__strong"> {pendingCount} pending review.</b>}
        </div>
        <div className="lg-inline-flex lg-p-1 lg-mb-4 lg-property-claims__box">
          {TABS.map(([k, l]) => <button key={k} onClick={() => setStatus(k)} className={`lg-pointer lg-fs-md lg-fw-600 lg-property-claims__btn ${(status === k) ? 'lg-property-claims__button-i2--v1a' : 'lg-property-claims__button-i2--v1b'}`}>{l}</button>)}
        </div>
        <DataGrid gridId="property_claims" columns={cols} rows={rows} error={loadErr} actions={actions} empty={emptyState('No property claims waiting.', 'A claim is a resident asking for a property to be linked to their app account. They appear here as residents lodge them, and staff verify each one before any access is granted.')} />
      </div>
      {review && <ReviewDrawer claim={review} canEdit={canEdit} onClose={() => setReview(null)} onDone={(m) => { setReview(null); flash(m); load(); }} />}
    </div>
  );
}

function ReviewDrawer({ claim, canEdit, onClose, onDone }: { claim: any; canEdit: boolean; onClose: () => void; onDone: (m: string) => void }) {
  const [q, setQ] = useState(claim.addressText || '');
  const [results, setResults] = useState<any[]>([]);
  const [picked, setPicked] = useState<any | null>(null);
  /* WHAT THE COUNCIL ALREADY KNOWS about the property the officer picked. Approving
     a claim is a check of the claimant against the owner and ratepayer of record,
     and the drawer used to leave the officer to go and find those in another
     screen. Shown beside the claim, so the comparison is made on one page. */
  const [record, setRecord] = useState<{ owners: any[]; assessments: any[] } | null>(null);
  useEffect(() => {
    if (!picked?.id) { setRecord(null); return; }
    let alive = true;
    api.residentLinkOwnersOfRecord(picked.id).then((r) => { if (alive) setRecord(r); }).catch(() => { if (alive) setRecord({ owners: [], assessments: [] }); });
    return () => { alive = false; };
  }, [picked?.id]);
  const [role, setRole] = useState<string>(claim.role || 'owner');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const readOnly = !!claim.readOnly || !canEdit;

  useEffect(() => {
    if (readOnly || !q || q.trim().length < 3) { setResults([]); return; }
    let alive = true;
    // DELIBERATE: a debounced typeahead, as elsewhere in this app.
    const t = setTimeout(() => { api.searchPropertiesTool(q.trim()).then((r) => { if (alive) setResults(r || []); }).catch(() => {}); }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [q, readOnly]);

  const form = useDialogForm();
  /* The "Search for and select the property to link" guard that used to open this
     function is the form's now, on the Approve path: it named the requirement and
     left the officer to find the box, and require() puts the cursor in it. Reject
     declares nothing, because rejecting a claim needs no property. */
  async function resolve(action: 'approve' | 'reject') {
    setErr(null);
    setBusy(true);
    try {
      await api.resolvePropertyClaim(claim.id, { action, propertyId: action === 'approve' ? picked.id : undefined, role, note: note || undefined });
      onDone(action === 'approve' ? 'Property linked to the resident.' : 'Claim rejected.');
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <Drawer width={520} title={readOnly ? 'Property claim' : 'Review property claim'} onClose={onClose}
      footer={readOnly ? <button className="lg-btn--ghost" onClick={onClose}>Close</button> : <>
        <button className="lg-btn--ghost lg-text-danger" disabled={busy} onClick={() => resolve('reject')}>Reject</button>
        {form.whyDisabled}
        <button {...form.saveButton(() => resolve('approve'), { busy })} className="lg-btn">{busy ? 'Working…' : 'Approve & link'}</button>
      </>}>
      <div className="lg-drawer-body">
        {form.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-field lg-p-3 lg-property-claims__review-drawer-box">
          <div className="lg-fs-md lg-fw-700">{claim.customer || '—'}{claim.customerNumber ? ` · ${claim.customerNumber}` : ''}</div>
          <div className="lg-fs-md lg-mt-1 lg-property-claims__review-drawer-box-2">Claiming: <b>{claim.addressText}</b></div>
          <div className="lg-fs-md lg-text-muted lg-mt-1">
            Relationship: {claim.relationship || '—'}{claim.assessmentRef ? ` · Rates ref: ${claim.assessmentRef}` : ''}
          </div>
          {!!claim.note && <div className="lg-fs-md lg-text-muted lg-mt-1">“{claim.note}”</div>}
          {!!claim.customerEmail && <div className="lg-fs-sm lg-text-muted lg-mt-1">{claim.customerEmail}</div>}
        </div>

        {readOnly ? (
          <div className="lg-field">
            <label className="lg-label">Outcome</label>
            <div>{statusPill(claim.status)}{claim.linkedProperty ? <span className="lg-ml-2 lg-fs-md">→ {claim.linkedProperty}</span> : null}</div>
            {!!claim.reviewNote && <div className="lg-hint lg-mt-2">{claim.reviewNote}</div>}
          </div>
        ) : <>
          <div className="lg-hint lg-property-claims__review-drawer-box-3">Find the property, then compare the resident with the owners and ratepayer the council already holds for it (shown once you pick it). A tenant is linked as Tenant and never sees the rates account. If the name does not match and there is no other evidence, reject the claim with a note saying what would help.</div>
          <div className="lg-field">
            <label className="lg-label" htmlFor={form.id('property')}>Find the property to link<RequiredMark /></label>
            {/* Declared on the SEARCH BOX and satisfied by the picked property:
                what is missing is a choice, and the box is where it is made. */}
            <input {...form.require('property', 'The property to link', picked)} className="lg-input" value={q} onChange={(e) => { setQ(e.target.value); setPicked(null); }} placeholder="Search by address or property number…" />
            {!picked && results.length > 0 && (
              <div className="lg-mt-1 lg-property-claims__review-drawer-box-4">
                {results.map((p) => (
                  <div key={p.id} onClick={() => { setPicked(p); setResults([]); }} className="lg-pointer lg-fs-md lg-property-claims__review-drawer-box-5">
                    <b>{p.address}</b>{p.propertyNumber ? <span className="lg-text-muted"> · {p.propertyNumber}</span> : null}
                  </div>
                ))}
              </div>
            )}
            {picked && <div className="lg-mt-2 lg-fs-md lg-flex lg-justify-between lg-items-center lg-property-claims__review-drawer-box-6">
              <span>✓ {picked.address}{picked.propertyNumber ? ` · ${picked.propertyNumber}` : ''}</span>
              <button className="lg-btn--sm" onClick={() => setPicked(null)}>Change</button>
            </div>}
            {picked && record && <div className="lg-mt-2 lg-fs-md lg-property-claims__review-drawer-box-7">
              <b>On the council's records:</b>{' '}
              {record.owners.length ? record.owners.map((o: any) => `${o.name} (${o.role})`).join(', ') : 'nobody is recorded against this property.'}
              {record.assessments.map((a: any) => <div key={a.id} className="lg-text-muted">Assessment {a.assessmentNumber}{a.ratepayer ? `, ratepayer ${a.ratepayer}` : ''}{claim.assessmentRef && a.assessmentNumber.replace(/[^A-Za-z0-9]/g, '').toUpperCase() === String(claim.assessmentRef).replace(/[^A-Za-z0-9]/g, '').toUpperCase() ? ' (matches the number the resident gave)' : ''}</div>)}
            </div>}
          </div>
          <div className="lg-field">
            <label className="lg-label">Link as</label>
            <select className="lg-input" value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </div>
          <div className="lg-field">
            <label className="lg-label">Note (recorded on the claim)</label>
            <input className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. verified against rate record" />
          </div>
        </>}
      </div>
    </Drawer>
  );
}
