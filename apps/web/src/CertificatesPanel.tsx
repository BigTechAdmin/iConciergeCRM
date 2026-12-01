import { useEffect, useState } from 'react';
import { FloatList } from './FloatList';
import { api, ensureDownloadTicket } from './api';
import { fmtDate, fmtMoney } from './ui';
import { EmailDialog } from './EmailDialog';
import { useDialogForm, RequiredMark } from './Dialog';
import './styles/screens/batch1.css';

type Notation = { attribute: string; message?: string };

/**
 * Property certificates — issue, add your own content, edit, list and print the
 * NSW conveyancing set. Officers can add extra matters and free text both when
 * issuing and afterwards (via Edit).
 */
export function CertificatesPanel({ propertyId }: { propertyId: string }) {
  const [types, setTypes] = useState<Array<{ code: string; label: string; fee?: number | null; feeId?: string | null; glAccount?: string | null }>>([]);
  const [rows, setRows] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [typeCode, setTypeCode] = useState('');
  const form = useDialogForm();
  const [applicantName, setApplicantName] = useState('');
  const [applicantReference, setApplicantReference] = useState('');
  const [applicantCustomerId, setApplicantCustomerId] = useState<string | null>(null);
  const [custQuery, setCustQuery] = useState('');
  const [custResults, setCustResults] = useState<Array<{ id: string; customerNumber: string; name: string }>>([]);
  const [waiveFee, setWaiveFee] = useState(false);
  const [extra, setExtra] = useState<Notation[]>([]);
  const [additionalText, setAdditionalText] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [editNotations, setEditNotations] = useState<Notation[]>([]);
  const [editText, setEditText] = useState('');
  const [emailId, setEmailId] = useState<string | null>(null);

  /* Kept apart from `error`, which on this panel is a refused ISSUE, EDIT or
     CANCEL. This one is the register's own read: it failed silently into the
     banner while the table below went on printing "No certificates issued yet.",
     which on a conveyancing panel is the difference between a property that has
     never been certified and one whose certificates nobody could fetch. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  async function load() {
    try { setRows(await api.propertyCertificates(propertyId)); setLoadErr(null); }
    catch (e: any) { setRows([]); setLoadErr(`The certificates issued for this property could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); }
  }
  // Swallowed: an empty type list reads as a council that issues no
  // certificates, on the panel that issues them.
  useEffect(() => { api.certificateTypes().then(setTypes).catch((e: any) => setError(`The certificate types could not be loaded, so none can be issued. ${e?.message || String(e)}`.trim())); load(); /* eslint-disable-next-line */ }, [propertyId]);

  function resetForm() { setAdding(false); setTypeCode(''); setApplicantName(''); setApplicantReference(''); setApplicantCustomerId(null); setCustQuery(''); setCustResults([]); setWaiveFee(false); setExtra([]); setAdditionalText(''); }
  async function searchCust(q: string) {
    setCustQuery(q); setApplicantCustomerId(null);
    if (q.trim().length < 2) { setCustResults([]); return; }
    try { setCustResults(await api.searchCustomers(q)); } catch { setCustResults([]); }
  }
  function pickCust(c: { id: string; name: string }) {
    setApplicantCustomerId(c.id); setCustQuery(c.name); setCustResults([]);
    if (!applicantName.trim()) setApplicantName(c.name);
  }
  const selectedType = types.find((t) => t.code === typeCode);

  async function issue() {
    if (!typeCode) { setError('Choose a certificate type.'); return; }
    setBusy(true); setError(null);
    try {
      const r = await api.issueCertificate({
        propertyId, typeCode, applicantName: applicantName.trim() || undefined, applicantReference: applicantReference.trim() || undefined,
        applicantCustomerId: applicantCustomerId || undefined,
        waiveFee: waiveFee || undefined, extraNotations: extra.filter((n) => n.attribute.trim() || (n.message || '').trim()), additionalText: additionalText.trim() || undefined,
      } as any);
      resetForm(); await load();
      await ensureDownloadTicket();
      window.open(api.certificatePrintUrl(r.id), '_blank');
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  async function openEdit(id: string) {
    setError(null);
    try {
      const c = await api.certificate(id);
      setEditNotations((c.snapshot?.notations || []).map((n: any) => ({ attribute: n.attribute || '', message: n.message || '' })));
      setEditText(c.additionalText || ''); setEditId(id);
    } catch (e: any) { setError(e.message || String(e)); }
  }
  async function saveEdit() {
    if (!editId) return;
    setBusy(true); setError(null);
    try {
      await api.updateCertificateContent(editId, { notations: editNotations, additionalText: editText });
      setEditId(null); await load();
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  async function cancel(id: string) {
    setError(null);
    try { await api.cancelCertificate(id); setConfirmId(null); await load(); } catch (e: any) { setError(e.message || String(e)); }
  }

  const NotationEditor = ({ list, onChange }: { list: Notation[]; onChange: (l: Notation[]) => void }) => (
    <div>
      {list.map((n, i) => (
        <div key={i} className="lg-flex lg-gap-2 lg-mb-2">
          <input className="lg-input lg-mb-0 lg-certificates-panel__input-i1" placeholder="Matter / heading" value={n.attribute} onChange={(e) => onChange(list.map((x, j) => j === i ? { ...x, attribute: e.target.value } : x))} />
          <input className="lg-input lg-mb-0 lg-flex-1" placeholder="Detail (optional)" value={n.message || ''} onChange={(e) => onChange(list.map((x, j) => j === i ? { ...x, message: e.target.value } : x))} />
          <button className="lg-btn--sm" aria-label={`Remove matter ${i + 1}${n.attribute ? `, ${n.attribute}` : ''}`} onClick={() => onChange(list.filter((_, j) => j !== i))}><span aria-hidden="true">✕</span></button>
        </div>
      ))}
      <button className="lg-btn--ghost" onClick={() => onChange([...list, { attribute: '', message: '' }])}>＋ Add a matter</button>
    </div>
  );

  return (
    <div>
      {error && <div className="lg-err" role="alert">{error}</div>}
      {loadErr && <div className="lg-err" role="alert">{loadErr}</div>}
      {!adding && !editId && <button className="lg-btn" onClick={() => setAdding(true)}>＋ Issue a certificate</button>}

      {adding && (
        <div className="lg-p-4 lg-certificates-panel__box-bg-page-bordered">
          {form.banner}
          <div className="lg-mb-3">
            <label className="lg-label" htmlFor={form.id('typeCode')}>Certificate type<RequiredMark /></label>
            <select {...form.require('typeCode', 'Certificate type', typeCode)} className="lg-input" value={typeCode} onChange={(e) => setTypeCode(e.target.value)}>
              <option value="">— select —</option>{types.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
            </select>
          </div>
          <div className="lg-mb-3 lg-certificates-panel__box-relative">
            <label className="lg-label">Link to customer (optional)</label>
            <input className="lg-input" value={custQuery} onChange={(e) => searchCust(e.target.value)} placeholder="Search a customer by name, number, email…" />
            {applicantCustomerId
              ? <div className="lg-fs-sm lg-mt-1 lg-certificates-panel__box-green-750">✓ Linked to this customer — the certificate will show on their 360° view. <a onClick={() => { setApplicantCustomerId(null); setCustQuery(''); }} className="lg-text-brand lg-pointer">clear</a></div>
              : custResults.length > 0 && (
                <FloatList className="lg-certificates-panel__floatlist-i4" maxHeight={200}>
                  {custResults.map((c) => (
                    <div key={c.id} onClick={() => pickCust(c)} className="lg-pointer lg-fs-md lg-certificates-panel__box-rule-bottom-padded">
                      <b>{c.name}</b> <span className="lg-text-muted">· {c.customerNumber}</span>
                    </div>
                  ))}
                </FloatList>
              )}
          </div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-label">Applicant</label><input className="lg-input" value={applicantName} onChange={(e) => setApplicantName(e.target.value)} placeholder="e.g. Smith Conveyancing" /></div>
            <div className="lg-flex-1"><label className="lg-label">Applicant reference</label><input className="lg-input" value={applicantReference} onChange={(e) => setApplicantReference(e.target.value)} placeholder="their matter ref" /></div>
          </div>
          <div className="lg-mb-3">
            <label className="lg-label">Fee</label>
            <div className="lg-flex lg-items-center lg-gap-4 lg-wrap">
              <div className={`lg-fs-lg lg-fw-600 ${(waiveFee) ? 'lg-certificates-panel__div-i2--v1a' : 'lg-certificates-panel__div-i2--v1b'}`}>
                {selectedType ? (selectedType.fee != null ? fmtMoney(selectedType.fee) : 'No fee set for this type') : '—'}
              </div>
              {selectedType?.fee != null && <span className="lg-hint lg-m-0" >from the adopted Fees &amp; Charges schedule{selectedType.glAccount ? ` · posts to GL ${selectedType.glAccount}` : ''}</span>}
              <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-ml-auto">
                <input type="checkbox" checked={waiveFee} onChange={(e) => setWaiveFee(e.target.checked)} /> Waive fee (concession)
              </label>
            </div>
            <div className="lg-hint lg-mt-1" >Issuing receipts the fee to the Payments register and posts it to the general ledger. {waiveFee ? 'This certificate will be issued at $0.00.' : ''}</div>
          </div>

          <div className="lg-group-head">Add your own matters (optional)</div>
          <div className="lg-hint lg-mb-2" >Planning certificates already list the property’s flagged notations; add anything extra here.</div>
          <NotationEditor list={extra} onChange={setExtra} />
          <div className="lg-certificates-panel__box-spaced"><label className="lg-label">Additional information (free text)</label>
            <textarea className="lg-input lg-certificates-panel__textarea-min-h70" value={additionalText} onChange={(e) => setAdditionalText(e.target.value)} placeholder="Any extra wording to appear on the certificate…" /></div>

          <div className="lg-flex lg-justify-end lg-gap-2">
            <button className="lg-btn--ghost" onClick={resetForm}>Cancel</button>
            {form.whyDisabled}
            <button {...form.saveButton(issue, { busy })} className="lg-btn">{busy ? 'Issuing…' : 'Issue & print'}</button>
          </div>
        </div>
      )}

      <div className="lg-group-head">Certificates issued</div>
      <table className="lg-w-full lg-collapse lg-fs-md">
        <thead><tr>{['Number', 'Type', 'Applicant', 'Issued', 'Fee', ''].map((h) => <th key={h} className="lg-text-left lg-text-muted lg-fw-600 lg-certificates-panel__head-rule-bottom-padded">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <>
              <tr key={r.id} className={`${(r.status === 'cancelled') ? 'lg-certificates-panel__tr-i3--v1a' : 'lg-certificates-panel__tr-i3--v1b'}`}>
                <td className="lg-certificates-panel__cell-rule-bottom-v-middle">{r.certificateNumber}</td>
                <td className="lg-certificates-panel__cell-rule-bottom-v-middle">{r.typeLabel}{r.status === 'cancelled' && <span className="lg-text-danger lg-ml-2 lg-fs-sm">(cancelled)</span>}</td>
                <td className="lg-certificates-panel__cell-rule-bottom-v-middle">{r.applicantName || '—'}</td>
                <td className="lg-certificates-panel__cell-rule-bottom-v-middle">{fmtDate(r.issuedAt)}</td>
                {/* This was `$${r.fee}` — the number straight out of JSON, so a
                    $95.50 fee printed as $95.5 and a $1,250 one as $1250. */}
                <td className="lg-certificates-panel__cell-rule-bottom-v-middle">{fmtMoney(r.fee)}</td>
                {/* The five buttons wrap onto a second line in a narrow panel
                    instead of running off its edge (13 November staff testing:
                    "Cancel" was cut off in the property 360 view). */}
                <td className="lg-text-right lg-cert-actions lg-certificates-panel__cell-rule-bottom-v-middle">
                  {/* Uncaught: if the download ticket could not be refreshed the
                      await rejected, the window never opened, and Print read as
                      a button that simply does nothing. */}
                  <button className="lg-btn--sm lg-mr-2" onClick={async () => { try { await ensureDownloadTicket(); setError(null); window.open(api.certificatePrintUrl(r.id), '_blank'); } catch (e: any) { setError(`${r.certificateNumber} could not be opened for printing. ${e?.message || String(e)}`.trim()); } }}>Print</button><button className="lg-btn--sm lg-mr-2" onClick={async () => { try { await ensureDownloadTicket(); setError(null); window.open(api.asPdf(api.certificatePrintUrl(r.id)), '_blank'); } catch (e: any) { setError(`${r.certificateNumber} could not be downloaded as a PDF. ${e?.message || String(e)}`.trim()); } }}>PDF</button>
                  <button className="lg-btn--sm lg-mr-2" onClick={() => setEmailId(r.id)}>Email</button>
                  {r.status !== 'cancelled' && <button className="lg-btn--sm lg-mr-2" onClick={() => openEdit(r.id)}>Edit</button>}
                  {r.status !== 'cancelled' && (confirmId === r.id
                    ? <><span className="lg-fs-sm lg-text-danger lg-mr-2">Cancel?</span><button className="lg-btn--sm lg-mr-2" onClick={() => setConfirmId(null)}>No</button><button className="lg-btn--sm lg-text-white lg-certificates-panel__btn-bg-danger-text-borderless" onClick={() => cancel(r.id)}>Yes</button></>
                    : <button className="lg-btn--sm" onClick={() => setConfirmId(r.id)}>Cancel</button>)}
                </td>
              </tr>
              {emailId === r.id && (
                <tr key={r.id + '-email'}><td colSpan={6} className="lg-p-0">
                  <EmailDialog title={`${r.typeLabel} ${r.certificateNumber}`} defaultSubject={`${r.typeLabel} — ${r.certificateNumber}`}
                    onSend={(dto) => api.emailCertificate(r.id, dto)} onClose={() => setEmailId(null)} />
                </td></tr>
              )}
              {editId === r.id && (
                <tr key={r.id + '-edit'}><td colSpan={6} className="lg-p-0">
                  <div className="lg-p-4 lg-certificates-panel__box-bg-brand-wash-bordered">
                    <div className="lg-group-head">Edit certificate content — {r.certificateNumber}</div>
                    <div className="lg-hint lg-mb-2" >Matters listed on the certificate (auto-added from the property’s notations are included — edit or add as needed).</div>
                    <NotationEditor list={editNotations} onChange={setEditNotations} />
                    <div className="lg-certificates-panel__box-spaced"><label className="lg-label">Additional information (free text)</label>
                      <textarea className="lg-input lg-certificates-panel__textarea-min-h70" value={editText} onChange={(e) => setEditText(e.target.value)} /></div>
                    <div className="lg-flex lg-justify-end lg-gap-2">
                      <button className="lg-btn--ghost" onClick={() => setEditId(null)}>Cancel</button>
                      <button className="lg-btn" disabled={busy} onClick={saveEdit}>{busy ? 'Saving…' : 'Save content'}</button>
                    </div>
                  </div>
                </td></tr>
              )}
            </>
          ))}
          {rows.length === 0 && (loadErr
            ? <tr><td colSpan={6} role="alert" className="lg-text-danger lg-certificates-panel__cell-rule-bottom-v-middle">{loadErr}</td></tr>
            : <tr><td colSpan={6} className="lg-text-muted lg-certificates-panel__cell-rule-bottom-v-middle">No certificates issued yet.</td></tr>)}
        </tbody>
      </table>
      <div className="lg-hint lg-mt-2" >Planning certificates list the property’s attributes flagged “show on certificate”, plus any matters you add. Certificates snapshot the property when issued; use Edit to adjust the wording, then Print again.</div>
    </div>
  );
}
