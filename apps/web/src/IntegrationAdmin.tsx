import { useEffect, useState } from 'react';
import { auth, powerBi } from './api';
import { downloadText } from './csv';
import { Drawer } from './Drawer';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { ScreenTabs } from './ScreenTabs';
import { Webhooks } from './CrmScreens3';
import './styles/screens/batch6.css';

/**
 * ADMINISTRATION, INTEGRATION (M02, migration 0331).
 *
 * Integration clients are how a council system (the integration database,
 * Power BI's refresh, an in-house tool, the council's own resident portal)
 * reaches the API without a person signing in: OAuth 2.0 client credentials,
 * a service account holding a role, a throughput limit, and every write in
 * the audit trail under its own name. The secret is shown once.
 *
 * The API contract is generated from the API itself and downloads as
 * OpenAPI. The reporting views are the read-only source for bulk reads.
 */
export function IntegrationAdmin() {
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Integration')} />
      <div className="lg-p-5">
        <ScreenTabs remember="admin.integration" tabs={[
          { key: 'clients', label: 'Integration clients', render: () => <Clients /> },
          { key: 'webhooks', label: 'Outbound webhooks', render: () => <Webhooks /> },
          { key: 'contract', label: 'API contract', render: () => <Contract /> },
          { key: 'reporting', label: 'Reporting views', render: () => <Reporting /> },
        ]} />
      </div>
    </div>
  );
}

function Clients() {
  const [rows, setRows] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState<any | null>(null);
  const [shown, setShown] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ row: any; act: 'rotate' | 'revoke' } | null>(null);
  const load = () => auth.integrationClients().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message || String(e)); });
  useEffect(() => { load(); auth.roles().then((r) => setRoles(r.filter((x: any) => !(x.permissions || []).includes('*')))).catch(() => setRoles([])); }, []);
  async function create() {
    setBusy(true); setErr(null);
    try { const r = await auth.createIntegrationClient(adding); setAdding(null); setShown(r); load(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function act() {
    if (!confirm) return;
    setBusy(true); setErr(null);
    try {
      if (confirm.act === 'rotate') setShown(await auth.rotateIntegrationClient(confirm.row.id));
      else await auth.revokeIntegrationClient(confirm.row.id);
      setConfirm(null); load();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  const cols: GridCol[] = [
    { key: 'name', label: 'System', render: (r) => <><b className={`lg-text-brand ${(r.revokedAt) ? 'lg-integration-admin__b-i1--v1a' : 'lg-integration-admin__b-i1--v1b'}`}>{r.name}</b>{r.purpose ? <div className="lg-fs-sm lg-text-muted">{r.purpose}</div> : null}</> },
    { key: 'clientId', label: 'Client id', render: (r) => <code className="lg-fs-sm">{r.clientId}</code> },
    { key: 'roleName', label: 'Acts with the role' },
    { key: 'rateLimitPerMinute', label: 'Limit', value: (r) => r.rateLimitPerMinute, render: (r) => `${r.rateLimitPerMinute} a minute` },
    { key: 'lastUsedAt', label: 'Last token', render: (r) => (r.lastUsedAt ? String(r.lastUsedAt).slice(0, 16).replace('T', ' ') : 'never'), value: (r) => r.lastUsedAt || '' },
    { key: 'state', label: 'State', value: (r) => (r.revokedAt ? 'Revoked' : 'Active'), render: (r) => (r.revokedAt ? <span className="lg-text-danger">Revoked</span> : <span className="lg-fw-600 lg-integration-admin__clients-text">Active</span>) },
  ];
  return (<>
    <div className="lg-hint lg-mb-3" >A council system signs in with a client id and secret (OAuth 2.0 client credentials) and acts as a service account holding the role you choose: it can read, create, update and delete exactly what that role can, and everything it writes is in the audit trail under its own name. It can never be a full administrator.</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {shown && (
      <div className="lg-banner lg-mb-3" role="status">
        <div className="lg-fw-700 lg-mb-2">The secret for {shown.name}. Copy it now: it is not shown again.</div>
        <div className="lg-fs-md">Client id: <code>{shown.clientId}</code></div>
        <div className="lg-fs-md">Client secret: <code className="lg-integration-admin__clients-code">{shown.clientSecret}</code></div>
        <div className="lg-fs-md lg-text-muted lg-mt-2">Token URL: <code>/api/integration/token</code>, grant type <code>client_credentials</code>, with the header <code>X-Council-Code</code>.</div>
        <button className="lg-btn--ghost lg-mt-2" onClick={() => setShown(null)}>I have copied it</button>
      </div>
    )}
    <DataGrid gridId="admin_integration_clients" columns={cols} rows={rows} error={err}
      createLabel="Add an integration client" onCreate={() => setAdding({ name: '', roleId: '', purpose: '', rateLimitPerMinute: 120, tokenMinutes: 60 })}
      actions={[
        { label: 'New secret', onClick: (r: any) => setConfirm({ row: r, act: 'rotate' }), hide: (r: any) => !!r.revokedAt },
        { label: 'Revoke', onClick: (r: any) => setConfirm({ row: r, act: 'revoke' }), hide: (r: any) => !!r.revokedAt },
      ]}
      empty={emptyState('No integration clients yet.', 'Add one for each council system that needs the API, such as the integration database or Power BI, each with a role holding only what that system needs.')} />
    {confirm && (
      <div className="lg-banner lg-mt-3" >
        <div className="lg-fs-base lg-mb-2">{confirm.act === 'rotate'
          ? `Make a new secret for ${confirm.row.name}? The old secret stops working at once, and so does every token it has. The system has to be given the new one.`
          : `Revoke ${confirm.row.name}? Its secret and every token it holds stop working at once. This cannot be undone; add a new client if it is needed again.`}</div>
        <div className="lg-flex lg-gap-2"><button className="lg-btn--ghost" onClick={() => setConfirm(null)}>Cancel</button><button className={`lg-btn ${((confirm.act === 'revoke')) ? 'lg-integration-admin__button-i2--v1a' : ''}`} disabled={busy} onClick={act}>{confirm.act === 'rotate' ? 'Make a new secret' : 'Revoke it'}</button></div>
      </div>
    )}
    {adding && <Drawer width={480} title="Add an integration client" onClose={() => setAdding(null)}
      footer={<><button className="lg-btn--ghost" onClick={() => setAdding(null)}>Cancel</button><button className="lg-btn" disabled={busy} onClick={create}>{busy ? 'Adding…' : 'Add and show the secret'}</button></>}>
      <div className="lg-drawer-body">
        <label className="lg-label" htmlFor="ic-name">Which system is it?</label>
        <input id="ic-name" className="lg-input" value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} placeholder="Integration database" />
        <label className="lg-label" htmlFor="ic-role">It acts with the role</label>
        <select id="ic-role" className="lg-input" value={adding.roleId} onChange={(e) => setAdding({ ...adding, roleId: e.target.value })}>
          <option value="">Choose a role</option>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <div className="lg-hint lg-mb-2" >Make a role for each system with only what it needs, for example read only on Property and Rates for an integration database. Full administrator roles are not offered.</div>
        <label className="lg-label" htmlFor="ic-purpose">What it is for</label>
        <input id="ic-purpose" className="lg-input" value={adding.purpose} onChange={(e) => setAdding({ ...adding, purpose: e.target.value })} placeholder="Nightly copy into the council's reporting database" />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label" htmlFor="ic-rate">Requests a minute</label><input id="ic-rate" type="number" min="1" max="6000" className="lg-input" value={adding.rateLimitPerMinute} onChange={(e) => setAdding({ ...adding, rateLimitPerMinute: Number(e.target.value) })} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor="ic-mins">Token lasts (minutes)</label><input id="ic-mins" type="number" min="5" max="1440" className="lg-input" value={adding.tokenMinutes} onChange={(e) => setAdding({ ...adding, tokenMinutes: Number(e.target.value) })} /></div>
        </div>
      </div>
    </Drawer>}
  </>);
}

function Contract() {
  const [doc, setDoc] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { auth.openApi().then(setDoc).catch((e: any) => setErr(e.message || String(e))); }, []);
  function download() {
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `lgerp-openapi-${doc?.info?.version || 'current'}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const count = doc ? Object.values<any>(doc.paths || {}).reduce((n, p) => n + Object.keys(p).length, 0) : 0;
  return (<>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <div className="lg-fs-base lg-mb-3">The API contract, in OpenAPI 3, generated from the API itself so it always matches the build that is running{doc ? ` (${doc.info.version}, ${count} operations across ${doc.tags.length} areas)` : ''}. It states each operation, its parameters, the permission it needs, how to sign in, the page size and the throughput limits. Give it to the council&rsquo;s IT team, or load it into Swagger UI or Postman.</div>
    {doc && <button className="lg-btn" onClick={download}>Download the OpenAPI document</button>}
    <div className="lg-hint lg-mt-3" >Signed-in staff and integration clients can also read it at <code>/api/integration/openapi.json</code>.</div>
  </>);
}

function Reporting() {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const load = () => auth.reportingViews().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message || String(e)); });
  useEffect(() => { load(); }, []);
  async function rebuild() {
    setErr(null); setOk(null);
    try { const r = await auth.rebuildReportingViews(); setOk(`Rebuilt ${r.filter((x: any) => !x.skipped).length} view(s).`); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
  }
  const cols: GridCol[] = [
    { key: 'view', label: 'View', render: (r) => <code>reporting.{r.view}</code> },
    { key: 'description', label: 'What it holds' },
    { key: 'columns', label: 'Columns', value: (r) => (r.columns || []).length, render: (r) => (r.built ? `${(r.columns || []).length}` : <span className="lg-text-danger">Not built</span>) },
  ];
  return (<>
    <div className="lg-fs-base lg-mb-2">For Power BI, or for the council&rsquo;s integration database, a read-only database login on the <code>reporting</code> schema is simpler and faster than paging the API. The views are rebuilt from the tables at every upgrade, and never include bank details, tax file numbers, secrets, hardship circumstances or dates of birth.</div>
    <div className="lg-hint lg-mb-3" >A database administrator gives a login to the read-only group on the iConciergeCRM server: <code>CREATE ROLE powerbi LOGIN PASSWORD '…'; GRANT lgerp_reporting TO powerbi;</code> and allows it in pg_hba.conf from the reporting server only.</div>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {ok && <div className="lg-banner lg-mb-3 lg-integration-admin__reporting-panel" role="status">{ok}</div>}
    <div className="lg-hint lg-mb-3">Power BI: download the Power Query script, open Power BI Desktop, choose Transform data, then Advanced Editor (or Get data, Blank query), and paste it in. Set ServerName and DatabaseName and sign in as the read-only login. A data warehouse can instead pull only what changed each night from <code>GET /api/integration/reporting/&lt;view&gt;/feed?since=&lt;time&gt;</code>, page by page with the <code>nextAfter</code> value it returns.</div>
    <div className="lg-flex lg-gap-2 lg-mb-3">
      <button className="lg-btn--ghost" onClick={rebuild}>Rebuild the views now</button>
      <button className="lg-btn--ghost" onClick={async () => { setErr(null); try { const x = await powerBi.script(); downloadText(x.fileName, x.script, 'text/plain;charset=utf-8'); setOk(`Power Query script downloaded with ${x.views} view(s).`); } catch (e: any) { setErr(e.message || String(e)); } }}>Download the Power BI script</button>
    </div>
    <DataGrid gridId="admin_reporting_views" columns={cols} rows={rows} error={err} empty={emptyState('No reporting views.', 'The reporting views are created by the upgrade. If none are listed, rebuild them, or check the upgrade log.')} />
  </>);
}
