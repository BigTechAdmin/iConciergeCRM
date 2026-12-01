import { useEffect, useMemo, useState } from 'react';
import { sign45Api } from './api';
import { fmtDate, fmtDateTime, useFlash, StatusChip, type StatusTone } from './ui';
import { PasswordInput } from './PasswordInput';
import { DataGrid, GridCol, GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { useConfirm } from './Dialog';
import { ScreenTabs } from './ScreenTabs';
import { SignaturePad, type SignatureValue } from './SignaturePad';
import './styles/screens/signing45.css';

/* =============================================================================
 * ELECTRONIC SIGNATURES (build 45, FRM-05).
 *
 * The register sits with Correspondence Templates, because a document goes out for
 * signature from a template on a record (a request, a complaint or a venue
 * booking). Documents to Sign is the officer's own list in My Workspace.
 * Signatures are captured here by default; DocuSign or Adobe Acrobat Sign is
 * used only when the council sets one up, and the screen says which.
 * ===========================================================================*/

const STATUS: Record<string, { label: string; tone: StatusTone }> = {
  out: { label: 'Out for signature', tone: 'warning' }, completed: { label: 'Signed by everyone', tone: 'good' },
  declined: { label: 'Declined', tone: 'bad' }, cancelled: { label: 'Withdrawn', tone: 'neutral' }, expired: { label: 'Expired', tone: 'neutral' },
};
const PARTY: Record<string, string> = { waiting: 'Waiting', current: 'To sign now', signed: 'Signed', declined: 'Declined' };
const ENTITY: Record<string, string> = { service_request: 'Service request', complaint: 'Complaint', venue_booking: 'Venue booking', customer: 'Customer' };

function openPdf(f: { filename: string; contentType: string; contentBase64: string }) {
  const bin = atob(f.contentBase64); const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([u8], { type: f.contentType }));
  const a = document.createElement('a'); a.href = url; a.download = f.filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function SigningRegister({ canAdmin }: { canAdmin: boolean }) {
  return (
    <div className="lg-mt-6">
      <h3 className="lg-group-head">Documents sent for signature</h3>
      <ScreenTabs remember="signing45" tabs={[
        { key: 'register', label: 'Signing Register', render: () => <Register /> },
        { key: 'settings', label: 'Signing Settings', render: () => <SigningSettings canAdmin={canAdmin} /> },
      ]} />
    </div>
  );
}

function Register() {
  const [rows, setRows] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const load = () => sign45Api.list({ status }).then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [status]);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' }, { key: 'title', label: 'Document' },
    { key: 'entityCode', label: 'From', render: (r: any) => ENTITY[r.entityCode] || 'Not from a record' },
    { key: 'status', label: 'Status', render: (r: any) => <StatusChip tone={STATUS[r.status]?.tone || 'neutral'} label={STATUS[r.status]?.label || r.status} /> },
    { key: 'waitingOn', label: 'Waiting on', render: (r: any) => r.waitingOn || '' },
    { key: 'provider', label: 'Signed with', render: (r: any) => (r.provider === 'native' ? 'iConciergeCRM' : r.provider === 'docusign' ? 'DocuSign' : 'Adobe Acrobat Sign') },
    { key: 'createdAt', label: 'Sent', render: (r: any) => fmtDate(r.createdAt) },
  ];
  const actions: GridAction[] = [{ label: 'Open', onClick: (r: any) => setOpen(r.id) }];
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-2">
        <label className="lg-label" htmlFor="sign45-st">Show</label>
        <select id="sign45-st" className="lg-input lg-frm45__auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Every document</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      </div>
      <DataGrid gridId="signing45:register" columns={cols} rows={rows} error={problem} onRowClick={(r: any) => setOpen(r.id)} actions={actions}
        empty="Nothing has been sent for signature yet. Open a request, complaint or venue booking, choose a letter template and press Send for signature." />
      {open && <SignDetail id={open} onClose={() => { setOpen(null); load(); }} />}
    </div>
  );
}

function SignDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [v, setV] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const confirm = useConfirm();
  const { setFlash: flash, flashRegion } = useFlash();
  const load = () => sign45Api.detail(id).then(setD).catch((e) => setProblem(e.message));
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);
  const run = async (fn: () => Promise<any>, done: string) => { try { await fn(); flash(done); load(); } catch (e: any) { setProblem(e.message); } };
  const withdraw = () => confirm.ask({ title: `Withdraw ${d.reference}?`, consequence: 'Nobody can sign it from now on. What has been signed stays on the register.', confirmLabel: 'Withdraw the document', danger: true, reason: { label: 'Why it is withdrawn', required: true, requiredMessage: 'Say why the document is withdrawn.' } })
    .then((why) => { if (why !== null) run(() => sign45Api.cancel(id, why), 'Withdrawn.'); });
  return (
    <Drawer title={d ? `${d.reference} ${d.title}` : 'Document'} subtitle={d ? STATUS[d.status]?.label : undefined} onClose={onClose} width={760} guided={false}
      footer={d && <div className="lg-flex lg-gap-2 lg-wrap">
        <button type="button" className="lg-btn--ghost" onClick={() => sign45Api.document(id, 'original').then(openPdf).catch((e) => setProblem(e.message))}>The document as sent</button>
        {d.status === 'completed' && <button type="button" className="lg-btn" onClick={() => sign45Api.document(id, 'signed').then(openPdf).catch((e) => setProblem(e.message))}>The signed copy</button>}
        <button type="button" className="lg-btn--ghost" onClick={() => sign45Api.verify(id).then(setV).catch((e) => setProblem(e.message))}>Check it has not changed</button>
        {d.status === 'out' && d.provider === 'native' && <button type="button" className="lg-btn--ghost" onClick={() => run(() => sign45Api.remind(id), 'Reminder sent.')}>Remind</button>}
        {d.status === 'out' && <button type="button" className="lg-btn--ghost" onClick={withdraw}>Withdraw</button>}
      </div>}>
      {confirm.node}{flashRegion}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {v && <div className={v.valid ? 'lg-banner' : 'lg-err'} role={v.valid ? 'status' : 'alert'}>{v.valid ? 'The document and every signature on it are exactly as recorded.' : v.problems.join(' ')}</div>}
      {d && <>
        {d.providerError && <div className="lg-err" role="alert">The signing service reported: {d.providerError}</div>}
        <h4 className="lg-fs-md">Who signs, in order</h4>
        <ul className="lg-sign45__parties">
          {d.parties.map((p: any) => <li key={p.id}><b>{p.seq}. {p.role}</b>: {p.name || 'Name kept private'}{p.email ? `, ${p.email}` : ''}. {PARTY[p.status] || p.status}{p.signedAt ? ` ${fmtDateTime(p.signedAt)} (${p.method === 'typed' ? 'typed name' : p.method === 'provider' ? 'through the signing service' : 'drawn'})` : ''}{p.declineReason ? `: ${p.declineReason}` : ''}{p.ip ? `, from ${p.ip}` : ''}</li>)}
        </ul>
        {d.expiresOn && <p className="lg-fs-md">Signatures are accepted until {fmtDate(d.expiresOn)}.</p>}
        {d.attachmentId && <p className="lg-fs-md">The signed copy is filed on the record, with the other documents there.</p>}
        <h4 className="lg-fs-md">What happened</h4>
        <DataGrid gridId="signing45:events" error={null} rows={d.events} columns={[{ key: 'at', label: 'When', render: (r: any) => fmtDateTime(r.at) }, { key: 'event', label: 'What' }, { key: 'detail', label: 'Detail' }, { key: 'ip', label: 'From' }]}
          actions={[{ label: 'Filler', hide: () => true, onClick: () => null }]}
          empty="The first row is written when the document is sent." />
        <p className="lg-hint lg-mt-2">Document fingerprint (SHA-256): <span className="lg-mkt45__mono">{d.documentHash}</span>{d.signedHash ? <><br />Signed copy: <span className="lg-mkt45__mono">{d.signedHash}</span></> : null}</p>
      </>}
    </Drawer>
  );
}

function SigningSettings({ canAdmin }: { canAdmin: boolean }) {
  const [s, setS] = useState<any>(null);
  const [token, setToken] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const { setFlash: flash, flashRegion } = useFlash();
  useEffect(() => { sign45Api.settings().then(setS).catch((e) => setProblem(e.message)); }, []);
  if (!s) return problem ? <div className="lg-err" role="alert">{problem}</div> : <div className="lg-text-muted">Loading…</div>;
  const set = (k: string, v: any) => setS({ ...s, [k]: v });
  const save = async () => {
    try { setS(await sign45Api.saveSettings({ ...s, accessToken: token || undefined })); setToken(''); flash('Signing settings saved.'); setProblem(null); }
    catch (e: any) { setProblem(e.message); }
  };
  return (
    <div>
      {flashRegion}
      <div className={s.ready ? 'lg-banner' : 'lg-err'} role="status"><b>{s.provider === 'native' ? 'Signed here.' : s.ready ? 'Connected.' : 'Not set up.'}</b> {s.mode}</div>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <fieldset disabled={!canAdmin} className="lg-sign45__form lg-mt-3">
        <div className="lg-field lg-field--wide"><label className="lg-label" htmlFor="sg-p">How documents are signed</label>
          <select id="sg-p" className="lg-input" value={s.provider} onChange={(e) => set('provider', e.target.value)}>
            <option value="native">Here, in iConciergeCRM (no outside service)</option><option value="docusign">DocuSign</option><option value="adobe">Adobe Acrobat Sign</option>
          </select></div>
        {s.provider !== 'native' && <>
          <div className="lg-field"><label className="lg-label" htmlFor="sg-u">Service address</label><input id="sg-u" className="lg-input" value={s.baseUrl || ''} placeholder={s.provider === 'docusign' ? 'https://demo.docusign.net/restapi' : 'https://api.au1.adobesign.com/api/rest/v6'} onChange={(e) => set('baseUrl', e.target.value)} /></div>
          <div className="lg-field"><label className="lg-label" htmlFor="sg-a">Account id</label><input id="sg-a" className="lg-input" value={s.accountId || ''} onChange={(e) => set('accountId', e.target.value)} /></div>
          <div className="lg-field lg-field--wide"><label className="lg-label" htmlFor="sg-t">Access token</label><PasswordInput id="sg-t" className="lg-input" type="password" autoComplete="off" value={token} placeholder={s.tokenSet ? 'Kept. Type to replace it.' : ''} onChange={(e) => setToken(e.target.value)} /><div className="lg-hint">Kept sealed. It is never shown again.</div></div>
        </>}
        <div className="lg-field"><label className="lg-label" htmlFor="sg-r">Remind every (days)</label><input id="sg-r" className="lg-input" type="number" min={1} max={30} value={s.reminderDays ?? ''} onChange={(e) => set('reminderDays', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-label" htmlFor="sg-m">Reminders at most</label><input id="sg-m" className="lg-input" type="number" min={0} max={10} value={s.maxReminders ?? ''} onChange={(e) => set('maxReminders', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-label" htmlFor="sg-e">Expires after (days)</label><input id="sg-e" className="lg-input" type="number" min={1} max={365} value={s.expireDays ?? ''} onChange={(e) => set('expireDays', e.target.value)} /></div>
        <div className="lg-field"><label className="lg-label" htmlFor="sg-d">Document type when filed</label><input id="sg-d" className="lg-input" value={s.edrmsDocType || ''} onChange={(e) => set('edrmsDocType', e.target.value)} /><div className="lg-hint">The signed copy is filed on the record it came from, and from there to the records system with the record's other documents.</div></div>
      </fieldset>
      {canAdmin ? <button type="button" className="lg-btn lg-mt-3" onClick={save}>Save signing settings</button> : <div className="lg-hint lg-mt-3">Changing these needs the correspondence templates permission.</div>}
    </div>
  );
}

/* ---- My Workspace: Documents to Sign ---------------------------------------- */
export function DocumentsToSign() {
  const [rows, setRows] = useState<any[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => sign45Api.mine().then((r) => { setRows(r); setProblem(null); }).catch((e) => setProblem(e.message));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <DataGrid gridId="signing45:mine" error={problem} rows={rows} onRowClick={(r: any) => setOpen(r.id)}
        columns={[{ key: 'reference', label: 'Reference' }, { key: 'title', label: 'Document' }, { key: 'role', label: 'You sign as' },
          { key: 'status', label: 'Status', render: (r: any) => <StatusChip tone={r.status === 'current' ? 'warning' : 'good'} label={r.status === 'current' ? 'Waiting for you' : 'You have signed'} /> },
          { key: 'createdAt', label: 'Sent', render: (r: any) => fmtDate(r.createdAt) }]}
        actions={[{ label: 'Open', onClick: (r: any) => setOpen(r.id) }]}
        empty="Nothing is waiting for your signature. A document appears here when one is sent with you as a signer, and it is your turn." />
      {open && <SignNow id={open} onClose={() => { setOpen(null); load(); }} />}
    </div>
  );
}

function SignNow({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [sig, setSig] = useState<SignatureValue | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const confirm = useConfirm();
  useEffect(() => { sign45Api.myDetail(id).then(setD).catch((e) => setProblem(e.message)); }, [id]);
  const pdfUrl = useMemo(() => {
    if (!d?.document) return null;
    const bin = atob(d.document.contentBase64); const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([u8], { type: 'application/pdf' }));
  }, [d]);
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl); }, [pdfUrl]);
  const mine = d?.parties?.find((p: any) => p.status === 'current' && p.kind === 'staff');
  const sign = async () => {
    if (!sig) { setProblem('Draw your signature, or type your name.'); return; }
    if (!sig.agree) { setProblem('Tick to agree that this is your signature and that you agree to the document.'); return; }
    try { const r = await sign45Api.sign(id, sig); setDone(r?.completed ? 'Signed. Everyone has now signed, and the signed copy is filed on the record.' : 'Signed. The next person has been asked to sign.'); setProblem(null); }
    catch (e: any) { setProblem(e.message); }
  };
  const decline = () => confirm.ask({ title: 'Decline to sign?', consequence: 'The document stops here and the officer who sent it is told why.', confirmLabel: 'Decline', danger: true, reason: { label: 'Why you are declining', required: true, requiredMessage: 'Say why you are declining.' } })
    .then((why) => { if (why !== null) sign45Api.decline(id, why).then(() => setDone('Declined. The officer who sent it has been told.')).catch((e) => setProblem(e.message)); });
  return (
    <Drawer title={d ? `${d.reference} ${d.title}` : 'Document'} onClose={onClose} width={760} guided={false}
      footer={!done && mine ? <div className="lg-flex lg-gap-2"><button type="button" className="lg-btn" onClick={sign}>Sign</button><button type="button" className="lg-btn--ghost" onClick={decline}>Decline</button></div> : undefined}>
      {confirm.node}
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      {done && <div className="lg-banner" role="status">{done}</div>}
      {pdfUrl && <iframe title="The document to sign" src={pdfUrl} className="lg-sign45__pdf" />}
      {d && <ul className="lg-sign45__parties lg-mt-3">{d.parties.map((p: any) => <li key={p.id}>{p.seq}. {p.role}: {PARTY[p.status] || p.status}{p.signedAt ? ` ${fmtDateTime(p.signedAt)}` : ''}</li>)}</ul>}
      {!done && mine && <SignaturePad value={sig} onChange={setSig} label={`Sign as ${mine.role}`} />}
      {!done && d && !mine && <div className="lg-hint">You have signed this document, or it is not your turn yet.</div>}
    </Drawer>
  );
}
