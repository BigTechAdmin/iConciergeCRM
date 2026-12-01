import { useEffect, useId, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { useDialog, useConfirm } from './Dialog';
import { downloadText } from './csv';
import { SbrChannelPanel, LodgeDialog, LodgementHistory } from './StpAtoLodgement';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* Was `toLocaleString(undefined, …)` — the WORKSTATION's locale for the grouping
   and the decimal mark, on figures that are reported to the ATO. One format for
   the whole product now; see fmtMoney in ui.ts. */
const money = fmtMoney;

/**
 * WHAT EACH STATUS IS ALLOWED TO SAY.
 *
 * There used to be a green "Lodged" chip here, and it was the mechanism of the
 * harm this screen was rebuilt to remove. LGERP does not transmit to the ATO
 * and never did; a green chip reading "Lodged" told a council it had met a
 * statutory obligation that nothing had discharged. See the header of
 * apps/api/src/stp/stp.service.ts and migration 0251.
 *
 * Three rules hold for every chip below:
 *   · NOTHING IS GREEN unless a person has produced an ATO receipt reference.
 *     Green means "the ATO has this", and only the receipt proves that.
 *   · Every chip says its meaning in words, so the status survives greyscale, a
 *     colour-blind reader and a screen reader (WCAG 1.4.1). The colour is a
 *     second signal and never the only one.
 *   · The words are what happened, not what we wish had. "Prepared, not lodged"
 *     is longer than "Prepared" and it is longer on purpose: an officer glancing
 *     down this column must not be able to read it as done.
 */
export const STP_STATUS_LABEL: Record<string, string> = {
  prepared: 'Prepared, not lodged',
  recorded_lodged: 'Lodged by the council',
  lodgement_unverified: 'Lodgement not verified',
  finalised: 'Finalised',
  ato_received: 'Lodged by iConciergeCRM, ATO receipt',
  ato_partial: 'Lodged, some payees rejected',
  ato_rejected: 'Rejected by the ATO',
};
function statusChip(s: string) {
  const label = STP_STATUS_LABEL[s] || s;
  // Green only for a lodgement backed by a receipt the ATO actually gave.
  if (s === 'recorded_lodged' || s === 'ato_received') return <StatusChip label={label} tone="good" />;
  if (s === 'ato_partial' || s === 'ato_rejected') return <StatusChip label={label} tone="bad" />;
  // Red, because an unverified lodgement is an open compliance question and the
  // council has to go and answer it. Amber would file it alongside "not done
  // yet", which is exactly the wrong shelf.
  if (s === 'lodgement_unverified') return <StatusChip label={label} tone="bad" />;
  /* `finalised` here is not the product's ordinary "done": a finalised STP year
     is one the council has closed its own books on, and the ATO has still not
     been told anything. Progress, not good — the green is reserved above for a
     lodgement backed by a receipt. */
  if (s === 'finalised') return <StatusChip label={label} tone="progress" />;
  return <StatusChip label={label} tone="warning" />;
}

/**
 * `canLodge` is separate from `canEdit`. Preparing a pay event from an approved
 * run is ordinary `people.edit` work, but recording a lodgement against the ATO
 * is a statement about the council's statutory compliance, so the API gates it
 * on `stp.lodge` (StpController). Both buttons used to sit behind `people.edit`,
 * which meant any HR officer was offered an ATO action that answered 403.
 */
export function StpWorkspace({ canEdit = true, canLodge = true }: { canEdit?: boolean; canLodge?: boolean }) {
  const [payer, setPayer] = useState<any>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [selRun, setSelRun] = useState<string>('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [payloadFor, setPayloadFor] = useState<any>(null);
  const [recordFor, setRecordFor] = useState<any>(null);
  const [sbr, setSbr] = useState<any>(null);
  const [lodgeFor, setLodgeFor] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [payerErr, setPayerErr] = useState<string | null>(null);
  const [runsErr, setRunsErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    /* The payer's ABN and BMS ID go on every worksheet the council lodges from,
     * and the notice beside them asks the officer to check they are the
     * ATO-registered values. A swallowed read painted them as "—", which reads
     * as "not registered" rather than "we could not find out", so the failure
     * is stated instead. */
    api.stpPayer().then((p) => { setPayer(p); setPayerErr(null); }).catch((e: any) => { setPayer(null); setPayerErr(String(e.message || e)); });
    api.stpEvents().then(setEvents).catch((e) => setErr(String(e.message || e)));
    /* Likewise the approved pay runs: an empty picker says "No approved pay
     * runs", which is a different statement from "the list could not be read". */
    api.payRuns().then((rs) => { const appr = rs.filter((r: any) => r.status === 'approved'); setRuns(appr); setRunsErr(null); if (!selRun && appr[0]) setSelRun(appr[0].id); })
      .catch((e: any) => { setRuns([]); setRunsErr(String(e.message || e)); });
  };
  useEffect(load, []);

  async function prepare() {
    if (!selRun) { setMsg('Approve a pay run first, then prepare its STP pay event.'); return; }
    setBusy(true); setErr(null);
    try { const ev = await api.stpPrepare(selRun); setMsg('STP pay event prepared.'); load(); setOpenId(ev.id); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  /** Save the worksheet the officer hands to their agent or keys into ATO Online. */
  async function worksheet(id: string) {
    setBusy(true); setErr(null);
    try {
      const w = await api.stpWorksheet(id);
      downloadText(w.fileName, w.csv);
      setMsg(`Worksheet saved as ${w.fileName}. Lodge these figures through the council's own channel, then use "Record lodgement" to enter the receipt reference the ATO gives you back.`);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function finalise() {
    const fy = events.find((e) => e.financialYear)?.financialYear || '2026-27';
    if (await ask({
      title: `Prepare the year-end STP finalisation declaration for ${fy}?`,
      consequence: `A finalisation event for ${fy} is added to the register below, holding each employee's year-to-date figures as they stand right now. Nothing is sent to the ATO by iConciergeCRM: you still lodge it through the council's own channel and record the receipt reference here afterwards.`,
      confirmLabel: 'Prepare the declaration',
    }) === null) return;
    setBusy(true);
    setErr(null);
    try { await api.stpFinalise(fy); setMsg(`Finalisation declaration prepared for ${fy}.`); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <div className="lg-screen lg-app">
      {confirmNode}
      <ScreenTitleBar {...moduleHeader('Payroll', 'Single Touch Payroll')} />
      <div className="lg-p-5">
        {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
        {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}

        {/*
          THE NOTICE THAT HAD TO EXIST, AND WHY IT IS FIRST ON THE PAGE.

          Everything below it is a register of returns. Somebody reading a
          register of returns assumes the returns went somewhere. This screen has
          to say, before anything else and where the officer cannot miss it, that
          nothing on it has been transmitted by this product.

          It is text first and amber second: the heading is a full sentence, so
          the warning survives greyscale, a colour-blind reader and a screen
          reader (WCAG 1.4.1), and role="note" gives it a landmark rather than
          leaving it as decoration.
        */}
        <div role="note" aria-label="How iConciergeCRM handles Single Touch Payroll lodgement"
          className="lg-mb-4 lg-fs-base lg-stp-workspace__callout">
          <b>iConciergeCRM prepares your Single Touch Payroll pay events. It does not lodge them with the ATO.</b>{' '}
          Nothing on this screen has been sent anywhere. Single Touch Payroll must be reported on or before each pay
          day, so for every pay event: prepare it, save the lodgement worksheet, lodge those figures through the
          council&rsquo;s registered agent, its Sending Service Provider or ATO Online, and then use
          <b> Record lodgement</b> to enter the receipt reference the ATO gives you back. A pay event with no receipt
          reference against it has not been reported.
        </div>

        {/* payer registration */}
        <div className="lg-mb-4 lg-flex lg-wrap lg-gap-6 lg-items-center lg-stp-workspace__panel">
          {payerErr && <div className="lg-err lg-mb-0 lg-w-full" role="alert">The council&rsquo;s STP reporting party could not be read, so the ABN and BMS ID below are blank rather than what is registered. Do not lodge from a worksheet until this loads. {payerErr}</div>}
          <div><div className="lg-stp-workspace__eyebrow">Reporting party (payer)</div><div className="lg-fs-lg lg-fw-800 lg-mt-1">{payer?.payerName || '—'}</div></div>
          <div><div className="lg-stp-workspace__eyebrow">ABN</div><div className="lg-fs-base lg-fw-600 lg-mt-1 lg-tabular">{payer?.abn || '—'} <span className="lg-text-muted">/{payer?.abnBranch}</span></div></div>
          <div className="lg-stp-workspace__div-i1"><div className="lg-stp-workspace__eyebrow">BMS ID</div><div className="lg-fs-md lg-fw-600 lg-mt-1 lg-text-muted lg-tabular">{payer?.bmsId || '—'}</div></div>
          <div className="lg-ml-auto lg-fs-sm lg-stp-workspace__callout-2">
            STP Phase 2. Check that the ABN and BMS ID above are the council&rsquo;s ATO-registered values, because they go on every worksheet you lodge from.
          </div>
        </div>

        <SbrChannelPanel canLodge={canLodge} onChange={setSbr} />

        {/* actions */}
        {canEdit && (
          <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4 lg-wrap">
            {runsErr && <div className="lg-err lg-mb-0 lg-w-full" role="alert">The approved pay runs could not be read, so the picker below is empty rather than showing none. {runsErr}</div>}
            <span className="lg-fs-md lg-text-muted">Prepare a pay event from an approved pay run:</span>
            <select aria-label="Prepare a pay event from an approved pay run" value={selRun} onChange={(e) => setSelRun(e.target.value)} className="lg-input lg-mb-0 lg-stp-workspace__select">
              {runs.length === 0 && <option value="">{runsErr ? 'Pay runs could not be read' : 'No approved pay runs'}</option>}
              {runs.map((r) => <option key={r.id} value={r.id}>{r.reference} — {fmtDate(r.periodEnd)}</option>)}
            </select>
            {/* LEFT DEAD DELIBERATELY: the picker beside it is a select whose own
                only option says why it is empty — "No approved pay runs", or "Pay
                runs could not be read" with the reason in the red line above. There
                is nothing to choose and nothing to type, so there is nowhere for a
                refused press to send anybody. */}
            <button className="lg-btn" title="Choose an approved pay run first." disabled={busy || !selRun} onClick={prepare}>Prepare pay event</button>
            {canLodge
              ? <button className="lg-btn--ghost" disabled={busy} onClick={finalise}>Prepare the year-end finalisation</button>
              : <span className="lg-fs-md lg-stp-workspace__callout-3">Recording an STP lodgement and preparing the year-end finalisation both need the <b>stp.lodge</b> permission. Ask an administrator to add it to your role.</span>}
          </div>
        )}

        {/* register */}
        <div className="lg-stp-workspace__panel-2">
          <div className="lg-fw-700 lg-fs-base lg-stp-workspace__ruled">Pay events prepared, and what the council did with each</div>
          <div className="lg-stp-workspace__scroll">
          <table className="lg-table">
            <thead><tr>
              <th className="lg-th--last">Event</th><th className="lg-th--last">Financial year</th><th className="lg-th--last">Pay date</th>
              <th className="lg-th--last lg-text-right" >Payees</th><th className="lg-th--last lg-text-right" >YTD gross</th>
              <th className="lg-th--last lg-text-right" >YTD PAYG</th><th className="lg-th--last lg-text-right" >YTD super</th>
              <th className="lg-th--last">Status</th>
              {/* The receipt gets its own column rather than a line under the
                  status. It is the single fact that separates a reported pay day
                  from an unreported one, so it has to be scannable down a page. */}
              <th className="lg-th--last">ATO receipt</th>
              <th className="lg-th--last">Actions</th>
            </tr></thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="lg-td"><b>{e.isFinalisation ? 'Finalisation' : 'Pay event'}</b>{e.runReference ? <div className="lg-fs-sm lg-text-muted">{e.runReference}</div> : null}</td>
                  <td className="lg-td">{e.financialYear}</td>
                  {/* The pay date came straight out of the API as 2026-09-26. Display
                      only; the value sent to the ATO worksheet is untouched. */}
                  <td className="lg-td">{fmtDate(e.payDate)}</td>
                  <td className="lg-td lg-text-right lg-tabular">{e.recordCount}</td>
                  <td className="lg-td lg-text-right lg-tabular">{money(e.ytdGross)}</td>
                  <td className="lg-td lg-text-right lg-tabular">{money(e.ytdPayg)}</td>
                  <td className="lg-td lg-text-right lg-text-muted lg-tabular">{money(e.ytdSuper)}</td>
                  <td className="lg-td">{statusChip(e.status)}</td>
                  <td className="lg-td lg-tabular">
                    {e.atoReceiptReference
                      ? <span>{e.atoReceiptReference}</span>
                      : <span className="lg-stp-workspace__tone">None recorded</span>}
                  </td>
                  <td className="lg-td lg-text-right lg-nowrap" >
                    <button className="lg-stp-workspace__link-btn" onClick={() => setOpenId(e.id)}>Open</button>
                    <button className="lg-ml-2 lg-stp-workspace__link-btn" disabled={busy} onClick={() => worksheet(e.id)}>Worksheet</button>
                    {/* Offered for anything without a receipt, including an
                        unverified row: a council that finds out its old "lodged"
                        pay event really was reported needs somewhere to put the
                        reference, and blocking that would leave the register
                        permanently wrong. */}
                    {canLodge && sbr?.readiness?.ready && (
                      <button className="lg-ml-2 lg-stp-workspace__link-btn" disabled={busy} onClick={() => setLodgeFor(e)}>Lodge with the ATO</button>
                    )}
                    {canLodge && !['recorded_lodged', 'ato_received', 'ato_partial'].includes(e.status) && (
                      <button className="lg-ml-2 lg-text-white lg-stp-workspace__link-btn-2"
                        disabled={busy} onClick={() => setRecordFor(e)}>Record lodgement</button>
                    )}
                  </td>
                </tr>
              ))}
              {events.length === 0 && <tr><td className="lg-td lg-text-muted" colSpan={10}>No STP pay events have been prepared yet. Approve a pay run, then prepare its pay event above.</td></tr>}
            </tbody>
          </table>
          </div>
        </div>
      </div>

      {openId && <EventDetail id={openId} canLodge={canLodge} onClose={() => setOpenId(null)} onPayload={setPayloadFor} />}
      {lodgeFor && sbr && (
        <LodgeDialog event={lodgeFor} declaration={sbr.declaration} onClose={() => setLodgeFor(null)}
          onDone={(r) => {
            setLodgeFor(null);
            setMsg(r.status === 'received'
              ? (r.environment === 'production' ? `The ATO received the pay event: receipt ${r.receiptId}.` : `The ATO's test environment received it (receipt ${r.receiptId}). A test lodgement does not mark the pay event lodged.`)
              : r.status === 'partial' ? `The ATO received it and rejected ${r.messages.filter((m: any) => m.payrollId).length} payee record(s). Open the pay event to see which, fix them, and send an update.`
              : r.status === 'rejected' ? `The ATO rejected it: ${r.messages.map((m: any) => m.text).join(' ')}`
              : `It did not reach the ATO: ${r.error || 'no answer'}. Send it again from the pay event.`);
            load();
          }} />
      )}
      {payloadFor && <PayloadModal data={payloadFor} onClose={() => setPayloadFor(null)} />}
      {recordFor && (
        <RecordLodgementDialog
          event={recordFor}
          onClose={() => setRecordFor(null)}
          onDone={(reference) => {
            setRecordFor(null);
            setMsg(`Lodgement recorded against this pay event, with ATO receipt reference ${reference}. iConciergeCRM did not send it; this is the council's own record of lodging.`);
            load();
          }}
        />
      )}
    </div>
  );
}

function EventDetail({ id, canLodge, onClose, onPayload }: { id: string; canLodge: boolean; onClose: () => void; onPayload: (d: any) => void }) {
  const [ev, setEv] = useState<any>(null);
  /* A swallowed load left this drawer saying "Loading…" for ever, which reads as
   * a slow network rather than a refusal. */
  const [evErr, setEvErr] = useState<string | null>(null);
  useEffect(() => { setEvErr(null); api.stpEvent(id).then(setEv).catch((e: any) => { setEv(null); setEvErr(String(e.message || e)); }); }, [id]);
  return (
    <div className="lg-flex lg-justify-end lg-stp-workspace__event-detail-layer" onClick={onClose}>
      <div className="lg-stp-workspace__event-detail-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-flex lg-justify-between lg-items-center lg-stp-workspace__event-detail-box-2">
          <div>
            <div className="lg-fs-lg lg-fw-800">{ev?.isFinalisation ? 'STP finalisation declaration' : 'STP Phase 2 pay event'}</div>
            <div className="lg-fs-sm lg-mt-1 lg-stp-workspace__event-detail-box-3">{ev ? `${ev.financialYear} · pay date ${fmtDate(ev.payDate)} · ABN ${ev.payerAbn}/${ev.payerBranch}` : ''}</div>
          </div>
          <div className="lg-flex lg-gap-2">
            <button onClick={() => api.stpPayload(id).then(onPayload).catch((e: any) => setEvErr(String(e.message || e)))} className="lg-text-white lg-pointer lg-fw-700 lg-fs-sm lg-stp-workspace__event-detail-btn">View payload</button>
            <button onClick={onClose} className="lg-text-white lg-pointer lg-fw-700 lg-fs-sm lg-stp-workspace__event-detail-btn">Close</button>
          </div>
        </div>
        <div className="lg-p-5">
          {evErr && <div className="lg-err lg-mb-3" role="alert">{evErr}</div>}
          {!ev && !evErr && <div className="lg-text-muted">Loading…</div>}
          {ev && (
            <>
              {/* The status and what it means sit above the figures, because a
                  drawer full of correct numbers is the most persuasive thing on
                  this screen and the least informative about whether the ATO
                  has them. `statusDetail` is a full sentence written by the
                  server and says what to do next. */}
              <div role="status" className="lg-mb-4 lg-fs-md lg-stp-workspace__event-detail-box-4 lg-stp-workspace__div-i2" style={cssVars({ '--lg-stp-workspace-i2-background': cssPx(ev.status === 'recorded_lodged' ? 'var(--lg-grey-50-15)' : ev.status === 'lodgement_unverified' ? 'var(--lg-grey-50-6)' : 'var(--lg-amber-50)'), '--lg-stp-workspace-i2-border': cssPx(`1px solid ${ev.status === 'recorded_lodged' ? 'var(--lg-green-150-3)' : ev.status === 'lodgement_unverified' ? 'var(--lg-red-150-4)' : 'var(--lg-amber-200-2)'}`), '--lg-stp-workspace-i2-color': cssPx(ev.status === 'recorded_lodged' ? 'var(--lg-green-750-5)' : ev.status === 'lodgement_unverified' ? 'var(--lg-red-700-3)' : 'var(--lg-amber-700-2)') })}>
                <div className="lg-mb-1">{statusChip(ev.status)}</div>
                {ev.statusDetail
                  ? <span>{ev.statusDetail}</span>
                  : <span>This pay event has been prepared and nothing has been sent to the ATO. Save the lodgement worksheet, lodge it through the council&rsquo;s own channel, then record the receipt reference you are given.</span>}
                {ev.atoReceiptReference && <div className="lg-mt-2 lg-tabular"><b>ATO receipt reference:</b> {ev.atoReceiptReference}</div>}
              </div>
              <div className="lg-mb-3 lg-fs-md lg-text-muted">Each payee reports year-to-date, with the Phase 2 disaggregated gross, income type, tax treatment code and employment basis.</div>
              <div className="lg-stp-workspace__scroll">
                <table className="lg-table lg-stp-workspace__table-i3">
                  <thead><tr>
                    <th className="lg-th--last">Payee</th><th className="lg-th--last">TFN</th><th className="lg-th--last">Income</th><th className="lg-th--last">Tax code</th><th className="lg-th--last">Basis</th>
                    <th className="lg-th--last lg-text-right" >YTD gross</th><th className="lg-th--last lg-text-right" >o/t</th>
                    <th className="lg-th--last lg-text-right" >allow.</th><th className="lg-th--last lg-text-right" >PAYG</th><th className="lg-th--last lg-text-right" >Super</th>
                  </tr></thead>
                  <tbody>
                    {(ev.payees || []).map((p: any, i: number) => (
                      <tr key={i}>
                        <td className="lg-td"><b>{p.name}</b><div className="lg-fs-xs lg-text-muted lg-tabular">{p.payrollId}</div></td>
                        <td className="lg-td lg-tabular">{p.tfnMasked}</td>
                        <td className="lg-td">{p.incomeType}</td>
                        <td className="lg-fw-700 lg-td lg-tabular">{p.taxTreatmentCode}</td>
                        <td className="lg-td">{p.employmentBasis}</td>
                        <td className="lg-td lg-text-right lg-fw-700 lg-tabular">{money(p.ytdGross)}</td>
                        <td className="lg-td lg-text-right lg-tabular">{money(p.ytdOvertime)}</td>
                        <td className="lg-td lg-text-right lg-tabular">{money(p.ytdAllowances)}</td>
                        <td className="lg-td lg-text-right lg-tabular">{money(p.ytdPayg)}</td>
                        <td className="lg-td lg-text-right lg-text-muted lg-tabular">{money(p.ytdSuper)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <LodgementHistory eventId={id} canLodge={canLodge} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function PayloadModal({ data, onClose }: { data: any; onClose: () => void }) {
  return (
    <div className="lg-flex lg-items-center lg-justify-center lg-p-6 lg-stp-workspace__payload-modal-layer" onClick={onClose}>
      <div className="lg-flex lg-col lg-stp-workspace__payload-modal-callout" onClick={(e) => e.stopPropagation()}>
        <div className="lg-flex lg-justify-between lg-items-center lg-stp-workspace__payload-modal-ruled">
          <div className="lg-text-white lg-fw-700 lg-fs-md">STP pay-event payload (the figures, for checking; iConciergeCRM has not sent them)</div>
          <button onClick={onClose} className="lg-text-white lg-pointer lg-fw-700 lg-fs-sm lg-stp-workspace__payload-modal-btn">Close</button>
        </div>
        <pre className="lg-m-0 lg-p-5 lg-fs-sm lg-stp-workspace__payload-modal-pre">{JSON.stringify(data, null, 2)}</pre>
      </div>
    </div>
  );
}

/**
 * Recording that the council lodged, through its own channel.
 *
 * The dialog exists to make the officer supply the three things the product
 * cannot know, and the reason it asks rather than assuming is the whole point of
 * this screen: a form the officer can submit empty is a green chip with extra
 * steps. So the receipt reference is required, the channel is a choice with no
 * default, and the date defaults to today but can be back-dated, because a
 * lodgement recorded a fortnight after the pay day is a compliance fact the
 * council needs recorded accurately rather than flattered.
 *
 * The heading says what this is NOT before it says what it is, because "Record
 * lodgement" read quickly is indistinguishable from "Lodge".
 */
const CHANNEL_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'registered_agent', label: 'Through the council’s registered tax or BAS agent' },
  { value: 'sending_service_provider', label: 'Through a Sending Service Provider (SBR)' },
  { value: 'ato_online', label: 'Keyed into ATO Online services for business' },
  { value: 'other', label: 'Another channel, described in the note below' },
];

function RecordLodgementDialog({ event, onClose, onDone }: { event: any; onClose: () => void; onDone: (reference: string) => void }) {
  // The shared hook, not a hand-rolled overlay: it gives initial focus, the Tab
  // trap, Escape to close, focus restoration, and `inert` on everything behind,
  // so a screen-reader user cannot arrow straight back out into the register
  // while a dialog about a statutory record is open (WCAG 2.4.3 and 2.1.2).
  const dialog = useDialog(onClose);
  const titleId = useId();
  const refId = useId(), chanId = useId(), dateId = useId(), noteId = useId();
  const [reference, setReference] = useState('');
  const [channel, setChannel] = useState('');
  // Local calendar date, not toISOString(): a Sydney officer at 9am sees today,
  // where the UTC date would still read as yesterday and be quietly wrong on
  // every record made before 10 or 11 in the morning.
  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const [lodgedOn, setLodgedOn] = useState(todayIso);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: any) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      await api.stpRecordLodgement(event.id, { atoReceiptReference: reference.trim(), lodgementChannel: channel, lodgedOn, note: note.trim() || undefined });
      onDone(reference.trim());
    } catch (ex: any) { setErr(ex.message || String(ex)); } finally { setBusy(false); }
  }

  return (
    <div className="lg-flex lg-items-start lg-justify-center lg-stp-workspace__record-lodgement-dialog-layer">
      <form ref={dialog.ref as any} onKeyDown={dialog.onKeyDown} tabIndex={-1}
        onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="lg-stp-workspace__record-lodgement-dialog-form">
        <div className="lg-text-white lg-stp-workspace__record-lodgement-dialog-box">
          <div id={titleId} className="lg-fw-800 lg-fs-lg">Record a lodgement the council has already made</div>
          <div className="lg-fs-sm lg-mt-1 lg-stp-workspace__record-lodgement-dialog-box-2">{event?.isFinalisation ? 'Finalisation declaration' : 'Pay event'} · {event?.financialYear} · pay date {fmtDate(event?.payDate)}</div>
        </div>
        <div className="lg-p-5">
          <div role="note" className="lg-mb-4 lg-fs-md lg-stp-workspace__record-lodgement-dialog-callout">
            <b>This does not send anything to the ATO.</b> It records that the council lodged this pay event
            itself. Only fill it in after you have lodged and the ATO has given you a receipt reference.
          </div>
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}

          <label className="lg-label" htmlFor={refId}>Receipt reference the ATO gave you <span aria-hidden="true">*</span></label>
          <input id={refId} required className="lg-input" value={reference} onChange={(e) => setReference(e.target.value)}
            aria-describedby={`${refId}-hint`} autoComplete="off" />
          <div id={`${refId}-hint`} className="lg-hint lg-mb-3 lg-stp-workspace__record-lodgement-dialog-box-3">
            Copy it exactly as your agent, your Sending Service Provider or ATO Online reported it. Without it there is
            nothing in this register that the ATO can be asked to confirm.
          </div>

          <label className="lg-label" htmlFor={chanId}>How the council lodged <span aria-hidden="true">*</span></label>
          <select id={chanId} required className="lg-input" value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">Choose how this pay event was lodged</option>
            {CHANNEL_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>

          <label className="lg-label" htmlFor={dateId}>Date the council lodged <span aria-hidden="true">*</span></label>
          <DateInput id={dateId} required type="date" max={todayIso} className="lg-input" value={lodgedOn} onChange={(e) => setLodgedOn(e.target.value)}
            aria-describedby={`${dateId}-hint`} />
          <div id={`${dateId}-hint`} className="lg-hint lg-mb-3 lg-stp-workspace__record-lodgement-dialog-box-3">
            The date it was actually lodged, which may be before today. Single Touch Payroll is due on or before the pay day.
          </div>

          <label className="lg-label" htmlFor={noteId}>Note (optional)</label>
          <textarea id={noteId} className="lg-input lg-stp-workspace__record-lodgement-dialog-textarea" value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="For example, the agent's name, or why the lodgement was late." />
        </div>
        <div className="lg-flex lg-gap-3 lg-justify-end lg-stp-workspace__record-lodgement-dialog-box-4">
          <button type="button" className="lg-btn--ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="lg-btn" disabled={busy}>{busy ? 'Recording…' : 'Record this lodgement'}</button>
        </div>
      </form>
    </div>
  );
}

