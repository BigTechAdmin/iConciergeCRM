import { IntegrationPointer } from './IntegrationPointer';
import { useEffect, useState } from 'react';
import { auth } from './api';
import { MUT } from './ui';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { ScreenTabs } from './ScreenTabs';
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import { PasswordInput } from './PasswordInput';
import './styles/screens/batch1.css';

/**
 * RATES, PAYMENT SETTLEMENTS (M02, migration 0333).
 *
 * BPAY and Australia Post Billpay files from the bank, read and previewed
 * before anything posts, each payment posted once however many times a file
 * is loaded, and every payment that matched no assessment kept for an
 * officer to apply. Payble posts itself, by signed webhook, once switched on.
 */
const money = (n: any) => `$${Number(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const channelName: Record<string, string> = { bpay: 'BPAY', auspost: 'Australia Post', payble: 'Payble' };

export function PaymentSettlements({ canRun, canConfig }: { canRun: boolean; canConfig: boolean }) {
  return (
    <div>
      <div className="lg-fs-base lg-mb-3">Payments that reach the council through BPAY, Australia Post Billpay and Payble. Each payment is posted once, to the assessment its reference names, and a payment that matches no assessment is kept here to apply, never dropped.</div>
      <ScreenTabs remember="rates.settlements" tabs={[
        { key: 'load', label: 'Load a file', render: () => <LoadFile canRun={canRun} /> },
        { key: 'unmatched', label: 'Unmatched payments', render: () => <Unmatched canRun={canRun} /> },
        { key: 'files', label: 'Files loaded', render: () => <Files /> },
        { key: 'payble', label: 'Payble', render: () => <IntegrationPointer integration="payble" name="Payble" note="Payments it sends are applied here, under the other tabs." /> },
      ]} />
    </div>
  );
}

function LoadFile({ canRun }: { canRun: boolean }) {
  const [channel, setChannel] = useState<'bpay' | 'auspost'>('bpay');
  const [content, setContent] = useState(''); const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<any | null>(null);
  const [result, setResult] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [encodingNote, setEncodingNote] = useState<string | null>(null);
  // readCsvFile, not File.text(): a bank file written by Windows software is often not UTF-8 (see csv-encoding.mjs).
  async function readFile(f: File | undefined) { if (!f) return; setFileName(f.name); const read = await readCsvFile(f); setEncodingNote(encodingNotice(read)); setContent(read.text); setPreview(null); setResult(null); }
  async function doPreview() {
    setBusy(true); setErr(null); setResult(null);
    try { setPreview(await auth.previewSettlement(channel, { content, fileName })); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function doLoad() {
    setBusy(true); setErr(null);
    try { setResult(await auth.loadSettlement(channel, { content, fileName })); setPreview(null); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  if (!canRun) return <div className="lg-text-muted lg-fs-md">Loading settlement files needs the receipting permission.</div>;
  const counts = preview ? preview.items.reduce((m: any, i: any) => ({ ...m, [i.outcome]: (m[i.outcome] || 0) + 1 }), {}) : {};
  return (<>
    <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-3">
      <div><label className="lg-label" htmlFor="st-channel">From</label>
        <select id="st-channel" className="lg-input lg-mb-0 lg-payment-settlements__select-w200" value={channel} onChange={(e) => { setChannel(e.target.value as any); setPreview(null); setResult(null); }}>
          <option value="bpay">BPAY</option><option value="auspost">Australia Post Billpay</option>
        </select></div>
      <div><label className="lg-label" htmlFor="st-file">Settlement file</label><input id="st-file" type="file" accept=".txt,.csv,.dat,text/plain,text/csv" onChange={(e) => readFile(e.target.files?.[0])} /></div>
      {content ? <button className="lg-btn--ghost" disabled={busy} onClick={doPreview}>{busy ? 'Reading…' : 'Preview'}</button> : <span className="lg-fs-md lg-text-muted">Choose a file to preview it.</span>}
    </div>
    <div className="lg-hint lg-mb-3" >BPAY: the bank&rsquo;s fixed-width biller file, or its CSV export. Australia Post: the Billpay CSV. Columns are found by their names. Always preview first, the first time a council loads a file from a new bank in particular.</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {encodingNote && <div className="lg-banner lg-mb-3" role="status">{encodingNote}</div>}
    {result && <div className="lg-banner lg-mb-3 lg-payment-settlements__box-bg-success-wash-green-750" role="status">Loaded {result.records} payment(s) totalling {money(result.total)}: {result.applied} posted, {result.unmatched} kept as unmatched, {result.duplicates} already posted before and not posted again.{result.errors?.length ? ` ${result.errors.length} line(s) could not be read and are listed below.` : ''}</div>}
    {preview && (<>
      <div className="lg-fs-base lg-mb-2">Read as {preview.format}: {preview.items.length} payment(s), {money(preview.total)}. {counts.post || 0} will post, {counts.reverse || 0} will reverse a payment, {counts.unmatched || 0} match no assessment, {counts['already posted'] || 0} were posted before.{preview.trailerAgrees === false ? ' The file\'s own trailer gives a different count: check the file before loading it.' : ''}</div>
      {preview.alreadyLoaded && <div className="lg-err lg-mb-2" role="alert">This exact file was loaded on {String(preview.alreadyLoaded).slice(0, 16).replace('T', ' ')}. Loading it again posts nothing.</div>}
      <table className="lg-table lg-mb-3" >
        <thead><tr><th className="lg-th--last">Line</th><th className="lg-th--last">Receipt</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Paid</th><th className="lg-th--last">Amount</th><th className="lg-th--last">Will</th></tr></thead>
        <tbody>{preview.items.slice(0, 300).map((i: any) => (
          <tr key={`${i.line}-${i.receiptRef}`}><td className="lg-td">{i.line}</td><td className="lg-td">{i.receiptRef}</td><td className="lg-td">{i.customerRef}{i.assessmentNumber && i.assessmentNumber !== i.customerRef ? <div className="lg-fs-sm lg-text-muted">assessment {i.assessmentNumber}</div> : null}</td>
            <td className="lg-td">{i.paidOn}</td><td className="lg-td">{i.kind === 'reversal' ? `-${money(i.amount)}` : money(i.amount)}</td><td className="lg-td">{i.outcome}</td></tr>
        ))}</tbody>
      </table>
      {preview.errors?.length > 0 && <div className="lg-err lg-mb-3" role="alert">{preview.errors.length} line(s) could not be read and will not post: {preview.errors.slice(0, 10).map((e: any) => `line ${e.line}: ${e.message}`).join('; ')}</div>}
      {!preview.alreadyLoaded && preview.items.length > 0 && <button className="lg-btn" disabled={busy} onClick={doLoad}>{busy ? 'Posting…' : `Post ${preview.items.length} payment(s)`}</button>}
    </>)}
  </>);
}

function Unmatched({ canRun }: { canRun: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  const [applying, setApplying] = useState<any | null>(null); const [num, setNum] = useState('');
  const load = () => auth.unmatchedSettlements().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message || String(e)); });
  useEffect(() => { load(); }, []);
  async function apply() {
    setErr(null);
    try { await auth.applySettlement(applying.id, num); setApplying(null); setNum(''); load(); } catch (e: any) { setErr(e.message || String(e)); }
  }
  const cols: GridCol[] = [
    { key: 'channel', label: 'From', value: (r) => channelName[r.channel] || r.channel },
    { key: 'receiptRef', label: 'Receipt' },
    { key: 'customerRef', label: 'Reference given' },
    { key: 'paidOn', label: 'Paid', render: (r) => String(r.paidOn).slice(0, 10) },
    { key: 'amount', label: 'Amount', align: 'right' as const, render: (r) => (r.kind === 'reversal' ? `-${money(r.amount)}` : money(r.amount)) },
  ];
  return (<>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {applying && (
      <div className="lg-banner lg-mb-3" >
        <label className="lg-label" htmlFor="st-apply">Which assessment was the {money(applying.amount)} from {channelName[applying.channel]} (reference {applying.customerRef}) for?</label>
        <input id="st-apply" className="lg-input" value={num} onChange={(e) => setNum(e.target.value)} placeholder="Assessment number" />
        <div className="lg-flex lg-gap-2"><button className="lg-btn--ghost" onClick={() => setApplying(null)}>Cancel</button><button className="lg-btn" onClick={apply}>Apply it</button></div>
      </div>
    )}
    <DataGrid gridId="rates_settlements_unmatched" columns={cols} rows={rows} error={err}
      actions={canRun ? [{ label: 'Apply to an assessment', onClick: (r: any) => { setApplying(r); setNum(''); } }] : undefined}
      empty={emptyState('No unmatched payments.', 'Every payment from BPAY, Australia Post and Payble has reached an assessment. A payment whose reference matches none would wait here.')} />
  </>);
}

function Files() {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { auth.settlementFiles().then(setRows).catch((e: any) => setErr(e.message || String(e))); }, []);
  const cols: GridCol[] = [
    { key: 'importedAt', label: 'Loaded', render: (r) => String(r.importedAt).slice(0, 16).replace('T', ' '), value: (r) => r.importedAt },
    { key: 'channel', label: 'From', value: (r) => channelName[r.channel] || r.channel },
    { key: 'fileName', label: 'File' },
    { key: 'records', label: 'Payments' },
    { key: 'total', label: 'Total', align: 'right' as const, render: (r) => money(r.total) },
    { key: 'applied', label: 'Posted' }, { key: 'unmatched', label: 'Unmatched' }, { key: 'duplicates', label: 'Already posted' },
    { key: 'importedBy', label: 'By' },
  ];
  return <DataGrid gridId="rates_settlement_files" columns={cols} rows={rows} error={err} empty={emptyState('No files loaded yet.', 'Each BPAY or Australia Post file loaded is listed here with what it posted, so the bank statement can be ticked off against it.')} />;
}

export function PaybleSettings({ canConfig }: { canConfig: boolean }) {
  const [cfg, setCfg] = useState<any | null>(null); const [secret, setSecret] = useState('');
  const [shape, setShape] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const load = () => auth.paybleConfig().then((c: any) => { setCfg(c); setShape({ fieldMap: { ...(c.fieldMap || {}) }, amountUnit: c.amountUnit || 'dollars', signatureHeader: c.signatureHeader || 'x-payble-signature', signatureScheme: c.signatureScheme || 'timestamped' }); }).catch((e: any) => setErr(e.message || String(e)));
  useEffect(() => { load(); }, []);
  async function save(patch: any) {
    setErr(null); setOk(null);
    try { setCfg(await auth.savePaybleConfig(patch)); setOk('Saved.'); setSecret(''); } catch (e: any) { setErr(e.message || String(e)); }
  }
  return (<>
    <div className="lg-fs-base lg-mb-2">With Payble switched on, each payment a ratepayer makes in Payble is posted to their assessment as it happens, with no file to download. Payble signs every payment with the council&rsquo;s webhook secret, and anything unsigned or wrongly signed is refused. Payble reads balances through an integration client holding the balances permission (Administration, Integration).</div>
    <div className="lg-hint lg-mb-3" >Give Payble the webhook address <code>/api/integration/payble/webhook</code> on the council&rsquo;s iConciergeCRM server, with the header <code>X-Council-Code</code>. Payments that match no assessment wait under Unmatched payments.</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {ok && <div className="lg-banner lg-mb-3 lg-payment-settlements__box-bg-success-wash-green-750" role="status">{ok}</div>}
    {cfg && <>
      <div className="lg-fs-md lg-mb-2">Webhook secret: {cfg.hasSecret ? 'stored (sealed, never shown)' : 'not set'}. Status: {cfg.enabled ? 'on' : 'off'}.</div>
      {canConfig ? <>
        <label className="lg-label" htmlFor="payble-secret">Webhook secret from Payble</label>
        <PasswordInput id="payble-secret" type="password" autoComplete="off" className="lg-input" wrapClassName="lg-payment-settlements__passwordinput-wrap-i1" value={secret} onChange={(e) => setSecret(e.target.value)} />
        <div className="lg-flex lg-gap-2">
          {secret && <button className="lg-btn--ghost" onClick={() => save({ webhookSecret: secret })}>Save the secret</button>}
          {cfg.hasSecret ? <button className="lg-btn" onClick={() => save({ enabled: !cfg.enabled })}>{cfg.enabled ? 'Switch Payble off' : 'Switch Payble on'}</button> : <span className="lg-fs-md lg-text-muted">Save Payble&rsquo;s webhook secret, then it can be switched on.</span>}
        </div>
        {shape && <div className="lg-mt-4">
          <div className="lg-fw-600 lg-fs-md lg-mb-1">What Payble sends</div>
          <div className="lg-hint lg-mb-2" >Enter these from the council&rsquo;s Payble account, so the payments are read the way Payble actually writes them. A field inside another is written with a dot, such as <code>payment.id</code>.</div>
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
            {[['id', 'Payment id'], ['reference', 'Assessment number or CRN'], ['amount', 'Amount'], ['paidAt', 'Date paid'], ['type', 'Payment or refund']].map(([k, l]) => (
              <label key={k} className="lg-label">{l}<input className="lg-input lg-payment-settlements__input-w170" value={shape.fieldMap[k] || ''} onChange={(e) => setShape({ ...shape, fieldMap: { ...shape.fieldMap, [k]: e.target.value } })} /></label>))}
            <label className="lg-label">Amounts in<select className="lg-input" value={shape.amountUnit} onChange={(e) => setShape({ ...shape, amountUnit: e.target.value })}><option value="dollars">Dollars</option><option value="cents">Cents</option></select></label>
            <label className="lg-label">Signature header<input className="lg-input lg-payment-settlements__input-w190" value={shape.signatureHeader} onChange={(e) => setShape({ ...shape, signatureHeader: e.target.value })} /></label>
            <label className="lg-label">Signature form<select className="lg-input" value={shape.signatureScheme} onChange={(e) => setShape({ ...shape, signatureScheme: e.target.value })}><option value="timestamped">t=…,v1=… (timestamped)</option><option value="hex_body">HMAC of the body, hex</option><option value="base64_body">HMAC of the body, base64</option></select></label>
            <button className="lg-btn--ghost" onClick={() => save(shape)}>Save what Payble sends</button>
          </div>
        </div>}
      </> : <div className="lg-text-muted lg-fs-md">Changing this needs the rates configuration permission.</div>}
    </>}
    <div className="lg-hint lg-mt-3" >Ratepayers can also pay their rates in the council&rsquo;s own resident app, which needs no third party at all. Payble is here for councils that already use it.</div>
  </>);
}
