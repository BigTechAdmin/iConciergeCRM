import { useEffect, useState } from 'react';
import { api } from './api';
import { useFlash } from './ui';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { Panel, money } from './RatesFunctions';
import { DataGrid, emptyState } from './DataGrid';
import './styles/screens/batch5.css';

const FUNDS: Array<[string, string]> = [['general', 'General'], ['water', 'Water'], ['sewer', 'Sewer'], ['dwm', 'Domestic Waste']];

function Field({ label, children }: { label: string; children: any }) { return <div className="lg-field lg-flex-1"><label className="lg-label">{label}</label>{children}</div>; }

/** Grants register — operating & capital grants; unspent = externally restricted. */
export function GrantsRegister({ canEdit = true }: { canEdit?: boolean }) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<any[]>([]);
  const [dash, setDash] = useState<any>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<any>({ grantType: 'operating', fund: 'general' });
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 5-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  /* Each of these ended in `.catch(() => {})`, so a grants register that could
     not be read drew an empty register and a missing summary with nothing said.
     The list's failure belongs on the grid, the rest on a banner. */
  const [listErr, setListErr] = useState<string | null>(null);
  const [panelErr, setPanelErr] = useState<string | null>(null);
  const load = () => {
    api.grants().then((r) => { setRows(r); setListErr(null); }).catch((e: any) => { setRows([]); setListErr(e?.message || String(e)); });
    api.grantsDashboard().then((d) => { setDash(d); setPanelErr(null); }).catch((e: any) => { setDash(null); setPanelErr(e?.message || String(e)); });
  };
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!openId) { setDetail(null); return; }
    api.grant(openId).then((d) => { setDetail(d); setPanelErr(null); }).catch((e: any) => { setDetail(null); setPanelErr(e?.message || String(e)); });
  }, [openId]);
  /* A refused save, receipt or expenditure used to be flashed into `msg`, the
     GREEN banner, so money the ledger never took read as posted. Failure has
     its own state and its own red region, and neither ever holds the other. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const flash = (m: string) => { setWriteErr(null); setFlash(m); };
  const fail = (e: any) => { setFlash(null); setWriteErr(e?.message || String(e)); };
  async function save() {
    if (!form.title || !form.amount) { fail('Enter a title and amount.'); return; }
    try { await api.saveGrant(form); setAdding(false); setForm({ grantType: 'operating', fund: 'general' }); load(); flash('Grant saved.'); } catch (e: any) { fail(e); }
  }
  // The detail refresh after a write had no catch at all, so a failed reload
  // became an unhandled rejection and the panel kept showing stale figures.
  const refresh = (id: string) => api.grant(id).then((d) => { setDetail(d); setPanelErr(null); }).catch((e: any) => setPanelErr(e?.message || String(e)));
  /* MONEY IS NOT ASKED FOR IN A BROWSER PROMPT.
     Both of these read `const a = prompt(...); if (a == null || !Number(a)) return;`
     — so an officer who typed "12,500" or "$12500" or fat-fingered a letter got
     a dialog that closed and did absolutely nothing, with no message, on a
     figure that posts to the general ledger. The shared dialog validates the
     number and says what is wrong with it. */
  const askAmount = async (title: string, label: string, consequence: string) => {
    const v = await confirm.ask({
      title, consequence, confirmLabel: 'Record it', cancelLabel: 'Cancel',
      reason: {
        label, type: 'number', placeholder: '12500.00',
        requiredMessage: 'Enter the amount. This posts to the general ledger, so it cannot be left blank.',
        validate: (x) => (Number(x) > 0 ? null : 'The amount has to be greater than zero.'),
      },
    });
    return v === null ? null : Number(v);
  };

  async function receive(g: any) {
    const amount = await askAmount(`Record money received for ${g.title}`, 'Amount received',
      'This posts the receipt to the general ledger and increases the unspent balance reported as externally restricted.');
    if (amount == null) return;
    try { await api.grantReceive(g.id, { amount }); load(); if (openId === g.id) refresh(g.id); flash('Receipt posted to the ledger.'); } catch (e: any) { fail(e); }
  }
  async function spend(g: any) {
    const amount = await askAmount(`Record expenditure against ${g.title}`, 'Amount spent',
      'This is what the council acquits the grant with, so it should match what was actually spent against the agreement.');
    if (amount == null) return;
    try { await api.grantExpenditure(g.id, { amount }); load(); if (openId === g.id) refresh(g.id); flash('Expenditure recorded.'); } catch (e: any) { fail(e); }
  }
  return (
    <Panel title="Grants register" blurb="Operating and capital grants: funder, agreement, purpose and conditions. Receiving grant funds posts to the general ledger; expenditure is recorded for acquittal; and unspent grants (received − spent) are reported as externally restricted.">
      {flashRegion}
      {writeErr && <div className="lg-err" role="alert">{writeErr}</div>}
      {panelErr && <div className="lg-err" role="alert">{panelErr}</div>}
      {dash && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
          {[['Awarded', money(dash.totalAwarded)], ['Received', money(dash.totalReceived)], ['Spent', money(dash.totalSpent)], ['Unspent (restricted)', money(dash.unspentRestricted)]].map(([k, v]) => (
            <div key={k} className="lg-grant-reserve-panels__grants-register-box lg-grant-reserve-panels__div-i1">
              <div className="lg-fs-sm lg-text-muted">{k}</div><div className="lg-fs-xl lg-fw-700 lg-text-brand">{v}</div>
            </div>
          ))}
        </div>
      )}
      {canEdit && !adding && <button className="lg-btn lg-mb-3" onClick={() => setAdding(true)}>+ Add grant</button>}
      {adding && (
        <div className="lg-p-4 lg-mb-4 lg-grant-reserve-panels__grants-register-box-2">
          <div className="lg-flex lg-gap-3">
            <Field label="Title"><input className="lg-input" value={form.title ?? ''} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
            <Field label="Funder"><input className="lg-input" value={form.funder ?? ''} onChange={(e) => setForm({ ...form, funder: e.target.value })} /></Field>
          </div>
          <div className="lg-flex lg-gap-3">
            <Field label="Type"><select className="lg-input" value={form.grantType} onChange={(e) => setForm({ ...form, grantType: e.target.value })}><option value="operating">Operating</option><option value="capital">Capital</option></select></Field>
            <Field label="Amount ($)"><input type="number" className="lg-input" value={form.amount ?? ''} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
            <Field label="Fund"><select className="lg-input" value={form.fund} onChange={(e) => setForm({ ...form, fund: e.target.value })}>{FUNDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          </div>
          <Field label="Purpose"><input className="lg-input" value={form.purpose ?? ''} onChange={(e) => setForm({ ...form, purpose: e.target.value })} /></Field>
          {form.grantType === 'capital' && (
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-3">
              <input type="checkbox" checked={!!form.aasb1058Capital} onChange={(e) => setForm({ ...form, aasb1058Capital: e.target.checked })} />
              To build or buy an asset the council will control (AASB 1058): hold the money as a liability (account 2460) and recognise it as income as it is spent
            </label>
          )}
          <div className="lg-flex lg-gap-2 lg-justify-end"><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button><button className="lg-btn" onClick={save}>Save</button></div>
        </div>
      )}
      <DataGrid gridId="grants" empty={emptyState('No grants yet.', 'A grant is funding the council has applied for or been awarded, with its conditions and its acquittal. Add one when you apply, so the unspent balance is visible as restricted.')} rows={rows} error={listErr} onRowClick={(r: any) => setOpenId(r.id === openId ? null : r.id)} columns={[
        { key: 'reference', label: 'Reference' },
        { key: 'title', label: 'Grant' },
        { key: 'funder', label: 'Funder' },
        { key: 'grantType', label: 'Type', render: (r: any) => <span className="lg-capitalize">{r.grantType}</span> },
        { key: 'amount', label: 'Awarded', align: 'right' as const, render: (r: any) => money(r.amount) },
        { key: 'received', label: 'Received', align: 'right' as const, render: (r: any) => money(r.received) },
        { key: 'unspent', label: 'Unspent', align: 'right' as const, render: (r: any) => money(r.unspent) },
        { key: 'status', label: 'Status', render: (r: any) => <span className="lg-capitalize">{r.status}</span> },
      ]} />
      {detail && (
        <div className="lg-mt-4 lg-p-4 lg-grant-reserve-panels__grants-register-box-3">
          <div className="lg-fw-700 lg-text-brand lg-mb-1">{detail.reference} — {detail.title}</div>
          <div className="lg-fs-md lg-text-muted lg-mb-2">{detail.funder} · {detail.program || ''} · {detail.purpose || ''}{detail.conditions ? ` · Conditions: ${detail.conditions}` : ''}</div>
          <div className="lg-flex lg-gap-4 lg-mb-2">
            <span>Received <b>{money(detail.received)}</b></span><span>Spent <b>{money(detail.spent)}</b></span><span>Unspent (restricted) <b className="lg-text-brand">{money(detail.unspent)}</b></span>
            {detail.aasb1058Capital && <><span>Recognised as income (AASB 1058) <b>{money(detail.recognised)}</b></span><span>Held as a liability <b>{money(detail.deferred)}</b></span></>}
          </div>
          {canEdit && <div className="lg-flex lg-gap-2 lg-mb-2"><button className="lg-btn--sm" onClick={() => receive(detail)}>+ Receive funds</button><button className="lg-btn--sm" onClick={() => spend(detail)}>+ Record expenditure</button></div>}
          <table className="lg-table"><tbody>{(detail.transactions || []).map((t: any) => (
            <tr key={t.id}><td className="lg-td">{String(t.txnDate).slice(0, 10)}</td><td className="lg-td" title={t.txnType}>{t.txnType === 'receipt' ? '↓ Receipt' : '↑ Expenditure'}</td><td className="lg-td">{t.description}</td><td className="lg-td lg-text-right">{money(t.amount)}</td></tr>
          ))}</tbody></table>
        </div>
      )}
      {confirm.node}
    </Panel>
  );
}

/** Restricted reserves register — reconciles to the GL control accounts (3200/3300). */
export function ReservesRegister({ canEdit = true }: { canEdit?: boolean }) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<any[]>([]);
  const [recon, setRecon] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  /* This screen exists to prove the reserves reconcile to the GL control
     accounts. With both loads swallowed, a failure drew the panel with every
     section absent, which reads as "no restricted reserves" rather than "the
     reconciliation could not be produced". */
  const [err, setErr] = useState<string | null>(null);
  const load = () => {
    api.reserves().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
    api.reservesReconciliation().then((r) => { setRecon(r); }).catch((e: any) => { setRecon(null); setErr(e?.message || String(e)); });
  };
  useEffect(() => { load(); }, []);
  /* A refused transfer used to be flashed into the GREEN banner, so a movement
     the ledger rejected read as recorded against the reserve. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const flash = (m: string) => { setWriteErr(null); setFlash(m); };
  async function transfer(r: any, type: string) {
    const to = type === 'transfer_to';
    const v = await confirm.ask({
      title: `${to ? 'Transfer money to' : 'Transfer money from'} ${r.name}`,
      consequence: to
        ? 'This moves money into the reserve and increases its closing balance. The aggregate reserve balance is appropriated at year-end close, so the register and the GL control account will differ until then.'
        : `This moves money out of the reserve. Its closing balance is currently ${money(r.closing)}, and taking more than that out leaves a restricted reserve overdrawn, which an auditor will ask about.`,
      confirmLabel: to ? 'Transfer in' : 'Transfer out',
      reason: {
        label: 'Amount', type: 'number', placeholder: '12500.00',
        requiredMessage: 'Enter the amount to transfer.',
        validate: (x) => (Number(x) > 0 ? null : 'The amount has to be greater than zero.'),
      },
    });
    if (v === null) return;
    try { await api.reserveTransfer(r.id, { movementType: type, amount: Number(v) }); load(); flash('Transfer recorded.'); } catch (e: any) { setFlash(null); setWriteErr(e?.message || String(e)); }
  }
  /* ADDING A RESERVE.
     The route (POST /api/reserves) has existed since this module was built and
     nothing in the web app ever called it: there was no client for it in
     api.ts, so there could be no button. A council could see the reserves in
     its sample data, move money to and from them, and never add one of its own
     or correct a name — which on a register that has to reconcile to the GL is
     not a small gap. The form is the same one for both, because amending a
     reserve and creating one differ by an id. */
  const [edit, setEdit] = useState<any | null>(null);
  const resForm = useDialogForm();
  const blank = (type: string) => ({ reserveType: type, name: '', purpose: '', fund: 'general', openingBalance: 0, status: 'active' });
  async function saveReserve() {
    try {
      await api.saveReserve({
        ...edit,
        openingBalance: Number(edit.openingBalance) || 0,
      });
      setEdit(null); load(); flash(edit.id ? 'Reserve updated.' : 'Reserve added.');
    } catch (e: any) { setFlash(null); setWriteErr(e?.message || String(e)); }
  }

  const group = (type: string) => rows.filter((r) => r.reserveType === type);
  const Section = ({ title, type }: { title: string; type: string }) => {
    const list = group(type);
    const tot = (f: (r: any) => number) => list.reduce((s, r) => s + Number(f(r) || 0), 0);
    /* An EMPTY section is still drawn when the officer may edit, because the
       whole point of this change is that a council with no reserves of this
       kind can add its first one. Returning null on an empty list is what made
       "add" unreachable even after there was something to add it with. */
    if (!list.length && !canEdit) return null;
    return (
      <>
        <div className="lg-flex lg-items-baseline lg-gap-3">
          <div className="lg-group-head">{title}</div>
          {canEdit && (
            <button className="lg-btn--sm lg-mb-2" onClick={() => setEdit(blank(type))}>
              + Add a {type === 'internal' ? 'an internally' : 'an externally'} restricted reserve
            </button>
          )}
        </div>
        {!list.length && <p className="lg-hint lg-mt-0">None recorded yet.</p>}
        {list.length > 0 && <table className="lg-table">
          <thead><tr>{['Reserve', 'Opening', 'Transfers to', 'Transfers from', 'Closing', ...(canEdit ? [''] : [])].map((h) => <th key={h} className={`lg-th--last ${(h === 'Reserve' || h === '') ? 'lg-grant-reserve-panels__th-i2--v1a' : 'lg-grant-reserve-panels__th-i2--v1b'}`}>{h}</th>)}</tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.id}><td className="lg-td">{r.name}<div className="lg-fs-xs lg-text-muted">{r.purpose}</div></td>
                <td className="lg-td lg-text-right">{money(r.opening)}</td>
                <td className="lg-td lg-text-right lg-grant-reserve-panels__reserves-register-cell">{r.transfersTo ? money(r.transfersTo) : '—'}</td>
                <td className="lg-td lg-text-right lg-text-danger">{r.transfersFrom ? money(r.transfersFrom) : '—'}</td>
                <td className="lg-td lg-text-right lg-fw-600">{money(r.closing)}</td>
                {canEdit && <td className="lg-td"><button className="lg-btn--sm lg-mr-1" onClick={() => transfer(r, 'transfer_to')}>+ To</button><button className="lg-btn--sm lg-mr-1" onClick={() => transfer(r, 'transfer_from')}>− From</button><button className="lg-btn--sm" onClick={() => setEdit({ id: r.id, reserveType: r.reserveType, name: r.name, purpose: r.purpose || '', fund: r.fund || 'general', openingBalance: r.opening ?? 0, status: r.status || 'active' })}>Edit</button></td>}
              </tr>
            ))}
            <tr className="lg-fw-700"><td className="lg-td">Total {title.toLowerCase()}</td><td className="lg-td lg-text-right">{money(tot((r) => r.opening))}</td><td className="lg-td lg-text-right">{money(tot((r) => r.transfersTo))}</td><td className="lg-td lg-text-right">{money(tot((r) => r.transfersFrom))}</td><td className="lg-td lg-text-right">{money(tot((r) => r.closing))}</td>{canEdit && <td className="lg-td"></td>}</tr>
          </tbody>
        </table>}
      </>
    );
  };
  return (
    <Panel title="Restricted reserves" blurb="Externally restricted reserves (developer contributions, unspent grants, water/sewer/DWM surpluses) and internally restricted reserves (plant replacement, employee leave). Each shows opening, transfers to/from and closing, and reconciles to the GL restricted-reserve control accounts (3200 external / 3300 internal).">
      {flashRegion}
      {writeErr && <div className="lg-err" role="alert">{writeErr}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {recon && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4">
          {[['External reserves', recon.external], ['Internal reserves', recon.internal]].map(([label, r]: any) => (
            <div key={label} className="lg-grant-reserve-panels__grants-register-box lg-grant-reserve-panels__div-i3">
              <div className="lg-fs-sm lg-text-muted">{label}</div>
              <div className="lg-fs-lg lg-fw-700 lg-text-brand">{money(r.registerClosing)}</div>
              <div className={`lg-fs-sm ${(r.reconciled) ? 'lg-grant-reserve-panels__div-i4--v1a' : 'lg-grant-reserve-panels__div-i4--v1b'}`}>GL control {money(r.glControl)} · {r.reconciled ? 'reconciled ✓' : `diff ${money(r.difference)}`}</div>
            </div>
          ))}
          <div className="lg-grant-reserve-panels__reserves-register-box lg-grant-reserve-panels__div-i5">
            <div className="lg-fs-sm lg-text-muted">Total restricted</div><div className="lg-fs-xl lg-fw-700 lg-text-brand">{money(recon.totalRestricted)}</div>
          </div>
        </div>
      )}
      {edit && (
        <div className="lg-p-4 lg-mb-4 lg-grant-reserve-panels__reserves-register-box-2 lg-grant-reserve-panels__div-i6">
          <div className="lg-fw-700 lg-fs-base lg-mb-2">
            {edit.id ? 'Amend this reserve' : `New ${edit.reserveType === 'internal' ? 'internally' : 'externally'} restricted reserve`}
          </div>
          <label className="lg-label" htmlFor={resForm.id('name')}>Name<RequiredMark /></label>
          <input {...resForm.require('name', 'Name', edit.name)} className="lg-input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                 placeholder={edit.reserveType === 'internal' ? 'Plant replacement' : 'Unspent grants'} />
          <label className="lg-label lg-mt-3">What it is for</label>
          <input className="lg-input" value={edit.purpose} onChange={(e) => setEdit({ ...edit, purpose: e.target.value })}
                 placeholder="Developer contributions held for open space works" />
          <div className="lg-hint lg-mb-1">
            Printed beside the reserve in the financial statements, so write it the way the auditor should read it.
          </div>
          <div className="lg-flex lg-gap-3 lg-mt-2">
            <div className="lg-flex-1">
              <label className="lg-label">Fund</label>
              <select className="lg-input" value={edit.fund} onChange={(e) => setEdit({ ...edit, fund: e.target.value })}>
                <option value="general">General</option>
                <option value="water">Water</option>
                <option value="sewer">Sewer</option>
                <option value="dwm">Domestic waste management</option>
              </select>
            </div>
            <div className="lg-flex-1">
              <label className="lg-label">Opening balance</label>
              <input className="lg-input" type="number" step="0.01" value={edit.openingBalance}
                     onChange={(e) => setEdit({ ...edit, openingBalance: e.target.value })} />
              {/* Said because it is the number that decides whether this
                  register reconciles to the GL control account, and it is the
                  one field on this form somebody will type from memory. */}
              <div className="lg-hint">The balance brought forward. It feeds the closing figure and the GL reconciliation above.</div>
            </div>
          </div>
          {resForm.banner}
          <div className="lg-flex lg-gap-2 lg-mt-4">
            <button {...resForm.saveButton(saveReserve)} className="lg-btn">
              {edit.id ? 'Save the reserve' : 'Add the reserve'}
            </button>
            {resForm.whyDisabled}
            <button className="lg-btn--ghost" onClick={() => { setEdit(null); setWriteErr(null); }}>Cancel</button>
          </div>
        </div>
      )}

      <Section title="Externally restricted" type="external" />
      <Section title="Internally restricted" type="internal" />
      {recon && !recon.external.reconciled && <div className="lg-hint lg-mt-2">The register differs from the GL control — the aggregate reserve balances are appropriated at year-end close; reconcile the difference before adopting the statements.</div>}
      {confirm.node}
    </Panel>
  );
}
