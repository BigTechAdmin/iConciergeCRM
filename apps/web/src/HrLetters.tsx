import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { fmtDate, useFlash } from './ui';
import { useDialog } from './Dialog';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* =============================================================================
 * WP09.02: offer and contract letters from the council's templates, and the
 * new starter giving their own tax, super and bank details for payroll to
 * check and apply.
 * ========================================================================== */
export function LettersModal({ application, canEdit, onClose }: { application: { id: string; name: string }; canEdit: boolean; onClose: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [templates, setTemplates] = useState<any[]>([]);
  const [letters, setLetters] = useState<any[]>([]);
  const [f, setF] = useState<any>({ templateId: '', offeredSalary: '', startDate: '' });
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.recruitLetters(application.id).then(setLetters).catch((e: any) => setErr(e.message));
  useEffect(() => { api.recruitLetterTemplates().then((t) => { setTemplates(t.filter((x: any) => x.isActive)); }).catch(() => setTemplates([])); load(); }, [application.id]);
  const act = async (fn: () => Promise<any>, msg: (r: any) => string) => { try { const r = await fn(); setErr(null); setFlash(msg(r)); load(); } catch (e: any) { setErr(e.message); } };
  async function generate() {
    if (!f.templateId) { setErr('Choose the letter template.'); return; }
    await act(() => api.recruitGenerateLetter(application.id, { ...f, offeredSalary: f.offeredSalary === '' ? null : Number(f.offeredSalary) }), (r) => `${r.letterNumber} made: ${r.subject}.`);
  }
  async function print(id: string) {
    try {
      const html = await api.recruitLetterHtml(id);
      const u = URL.createObjectURL(new Blob([html], { type: 'text/html' })); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000);
    } catch (e: any) { setErr(e.message); }
  }
  return (
    <div className="lg-overlay">
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-hr-letters__letters-modal-scroll">
        <div className="lg-text-white lg-fw-600 lg-flex lg-justify-between lg-hr-letters__letters-modal-panel">
          <span id={titleId}>Letters for {application.name}</span>
          <button type="button" onClick={onClose} aria-label="Close" className="lg-text-white lg-pointer lg-hr-letters__letters-modal-button">×</button>
        </div>
        <div className="lg-p-5">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          {canEdit && (
            <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mb-4">
              <label className="lg-label lg-flex-2" >Template<select className="lg-input" value={f.templateId} onChange={(e) => setF({ ...f, templateId: e.target.value })}>
                <option value="">Choose a template</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.kind === 'offer' ? 'Offer' : 'Contract'}: {t.name}</option>)}
              </select></label>
              <label className="lg-label lg-flex-1" >Salary offered<input className="lg-input" inputMode="decimal" value={f.offeredSalary} onChange={(e) => setF({ ...f, offeredSalary: e.target.value })} /></label>
              <label className="lg-label lg-flex-1" >Start date<DateInput type="date" className="lg-input" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></label>
              <button className="lg-btn" onClick={generate}>Make the letter</button>
            </div>
          )}
          <table className="lg-table"><thead><tr>{['Reference', 'Letter', 'Salary', 'Start', 'Sent', 'Answer', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
            <tbody>
              {letters.map((l) => (
                <tr key={l.id}>
                  <td className="lg-td">{l.letterNumber}</td><td className="lg-td">{l.subject}</td><td className="lg-td">{l.offeredSalary ? `$${Number(l.offeredSalary).toLocaleString('en-AU')}` : ''}</td>
                  <td className="lg-td">{l.startDate ? fmtDate(l.startDate) : ''}</td><td className="lg-td">{l.sentAt ? `${fmtDate(l.sentAt)} to ${l.sentTo}` : ''}</td>
                  <td className="lg-td">{l.response || ''}</td>
                  <td className="lg-td"><span className="lg-flex lg-gap-1 lg-wrap">
                    <button className="lg-btn--ghost" onClick={() => print(l.id)}>Print</button>
                    {canEdit && <button className="lg-btn--ghost" onClick={() => act(() => api.recruitSendLetter(l.id), (r) => r.sent ? `Emailed to ${r.to}.` : r.withheld ? `Held back: this environment sends no email. It would have gone to ${r.to}.` : `Not sent: ${r.reason}`)}>Email</button>}
                    {canEdit && !l.response && <>
                      <button className="lg-btn--ghost" onClick={() => act(() => api.recruitLetterResponse(l.id, 'accepted'), () => 'Recorded as accepted.')}>Accepted</button>
                      <button className="lg-btn--ghost" onClick={() => act(() => api.recruitLetterResponse(l.id, 'declined'), () => 'Recorded as declined.')}>Declined</button>
                    </>}
                  </span></td>
                </tr>
              ))}
              {!letters.length && <tr><td colSpan={7} className="lg-empty">No letters yet. Choose a template above to make an offer or contract letter for this candidate.</td></tr>}
            </tbody>
          </table>
          <div className="lg-hint lg-mt-2" >The templates loaded with iConciergeCRM are proposals for the council to replace with its own wording. They are not legal advice.</div>
        </div>
      </div>
    </div>
  );
}

export function NewStarterPanel({ caseId, canEdit }: { caseId: string; canEdit: boolean }) {
  const [e, setE] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.recruitNewStarter(caseId).then((r) => { setE(r); setErr(null); }).catch((x: any) => setErr(x.message));
  useEffect(() => { setLink(null); load(); }, [caseId]);
  const invite = async () => {
    try {
      const r = await api.recruitInviteNewStarter(caseId);
      setFlash(r.sent ? `The link was emailed to ${r.to}.` : `This environment sends no email. Give ${r.to} the link below another way.`);
      if (!r.sent) setLink(r.link);
      load();
    } catch (x: any) { setErr(x.message); }
  };
  const apply = async () => { try { const r = await api.recruitApplyNewStarter(caseId); setFlash(`Applied to the employee record, tax scale ${r.taxScale}.`); load(); } catch (x: any) { setErr(x.message); } };
  return (
    <div className="lg-hr-letters__new-starter-panel-card">
      <div className="lg-fw-700 lg-text-brand lg-mb-2">Tax, super and bank details from the new starter</div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!e && <div className="lg-fs-md lg-text-muted">Not asked for yet. The new starter is sent a link that works once, for 14 days, to a form for their tax file number declaration, super fund, bank account and an emergency contact. Nothing reaches their employee record until payroll applies it.</div>}
      {e && (
        <div className="lg-fs-md lg-grid lg-hr-letters__new-starter-panel-box lg-hr-letters__div-i1">
          <span className="lg-text-muted">Status</span><span>{e.status === 'invited' ? `Link sent to ${e.linkSentTo}, waiting for them` : e.status === 'submitted' ? 'Given, waiting for payroll to apply' : e.status === 'applied' ? 'Applied to the employee record' : e.status}</span>
          {e.status !== 'invited' && <>
            <span className="lg-text-muted">Tax file number</span><span>{e.tfn}</span>
            <span className="lg-text-muted">Tax</span><span>{e.residency === 'resident' ? 'Resident' : e.residency === 'foreign' ? 'Foreign resident' : 'Working holiday maker'}{e.claimsTaxFreeThreshold ? ', claims the tax-free threshold' : ''}{e.hasStudyDebt ? ', has a study loan' : ''}</span>
            <span className="lg-text-muted">Super</span><span>{e.superChoice === 'own' ? `${e.superFundName}, USI ${e.superFundUsi}, member ${e.superMemberNumber}` : "The council's default fund"}</span>
            <span className="lg-text-muted">Bank</span><span>{e.bankAccountName}, BSB {e.bankBsb}, account {e.bankAccount}</span>
            <span className="lg-text-muted">Emergency contact</span><span>{[e.emergencyName, e.emergencyPhone].filter(Boolean).join(', ')}</span>
          </>}
        </div>
      )}
      {link && <div className="lg-mt-2 lg-fs-md lg-hr-letters__new-starter-panel-box-2">Link: {link}</div>}
      {canEdit && <div className="lg-flex lg-gap-2 lg-mt-3">
        {(!e || e.status === 'invited') && <button className="lg-btn--ghost" onClick={invite}>{e ? 'Send a new link' : 'Send the new starter a link'}</button>}
        {e?.status === 'submitted' && <button className="lg-btn" onClick={apply}>Apply to the employee record</button>}
      </div>}
    </div>
  );
}
