import { useEffect, useState } from 'react';
import { auth, apiBaseUrl } from './api';
import { useFlash, StatusChip } from './ui';
import { PasswordInput } from './PasswordInput';
import { DataGrid } from './DataGrid';
import { Drawer } from './Drawer';
import './styles/screens/signing45.css';

/* =============================================================================
 * MORE THAN ONE IDENTITY PROVIDER, AND FINDING THE RIGHT ONE (build 45: NF08, NF09).
 *
 * The council's own OpenID Connect and SAML settings above stay as they are.
 * Further providers (a contractor's Okta, a shared services tenant, a second
 * Entra tenant) are added here, each with its own button, account rules and
 * group to role mapping. Domains route an email address straight to its
 * provider on the sign-in screen.
 * ===========================================================================*/

const list = (v: any) => (Array.isArray(v) ? v.join(', ') : String(v || ''));
const split = (v: string) => v.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);

export function IdentityProviders({ roles }: { roles: any[] }) {
  const [d, setD] = useState<any>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const [prim, setPrim] = useState<{ oidc: string; saml: string }>({ oidc: '', saml: '' });
  const { setFlash, flashRegion } = useFlash();
  const load = () => auth.idpList().then((x) => { setD(x); setPrim({ oidc: list(x.primary.oidcDomains), saml: list(x.primary.samlDomains) }); setProblem(null); }).catch((e) => setProblem(e.message));
  useEffect(() => { load(); }, []);
  const save = async () => {
    try { await auth.idpSave({ ...edit, hrdDomains: split(edit.hrdDomainsText ?? list(edit.hrdDomains)), allowedDomains: split(edit.allowedDomainsText ?? list(edit.allowedDomains)) }); setFlash('Identity provider saved.'); setEdit(null); load(); }
    catch (e: any) { setProblem(e.message); }
  };
  const savePrim = async () => { try { await auth.idpPrimaryDomains({ oidcDomains: split(prim.oidc), samlDomains: split(prim.saml) }); setFlash('Domains saved.'); load(); } catch (e: any) { setProblem(e.message); } };
  const base = apiBaseUrl().replace(/\/+$/, '');
  const set = (k: string, v: any) => setEdit({ ...edit, [k]: v });
  return (
    <div className="lg-mt-6">
      {flashRegion}
      <div className="lg-group-head">More identity providers</div>
      <div className="lg-hint lg-mb-2">Each provider added here has its own button on the sign-in page. Enter the email domains that belong to a provider and staff who type their email address are sent straight to it; otherwise they are sent to the provider they used last.</div>
      {problem && <div className="lg-err" role="alert">{problem}</div>}
      <div className="lg-mkt45__grid2 lg-mb-3">
        <div className="lg-field"><label className="lg-label" htmlFor="idp-po">Domains for the OpenID Connect provider above</label><input id="idp-po" className="lg-input" value={prim.oidc} placeholder="council.nsw.gov.au" onChange={(e) => setPrim({ ...prim, oidc: e.target.value })} /></div>
        <div className="lg-field"><label className="lg-label" htmlFor="idp-ps">Domains for the SAML provider above</label><input id="idp-ps" className="lg-input" value={prim.saml} onChange={(e) => setPrim({ ...prim, saml: e.target.value })} /></div>
      </div>
      <button type="button" className="lg-btn--ghost lg-mb-3" onClick={savePrim}>Save domains</button>
      <DataGrid gridId="idp45:list" error={null} rows={d?.providers || []} onRowClick={(r: any) => setEdit({ ...r })}
        columns={[{ key: 'name', label: 'Provider' }, { key: 'protocol', label: 'Protocol', render: (r: any) => (r.protocol === 'saml' ? 'SAML 2.0' : 'OpenID Connect') },
          { key: 'hrdDomains', label: 'Domains', render: (r: any) => list(r.hrdDomains) },
          { key: 'enabled', label: 'On the sign-in page', render: (r: any) => <StatusChip tone={r.enabled && r.ready ? 'good' : r.enabled ? 'warning' : 'neutral'} label={r.enabled && r.ready ? 'Yes' : r.enabled ? 'Not fully set up' : 'No'} /> }]}
        actions={[{ label: 'Edit', onClick: (r: any) => setEdit({ ...r }) }]}
        createLabel="Add a provider" onCreate={() => setEdit({ protocol: 'oidc', enabled: false, scopes: 'openid profile email', allowEmailMatch: true, noGroupAction: 'refuse', endSession: true })}
        empty="No further provider. The council's own provider above is the only one until one is added here." />
      {edit && <Drawer title={edit.id ? edit.name : 'Add an identity provider'} onClose={() => setEdit(null)} width={760} guided={false}
        footer={<><button type="button" className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button><button type="button" className="lg-btn" onClick={save}>Save</button></>}>
        <div className="lg-sign45__form">
          <div className="lg-field"><label className="lg-label" htmlFor="ip-n">Name</label><input id="ip-n" className="lg-input" value={edit.name || ''} placeholder="Contractors (Okta)" onChange={(e) => set('name', e.target.value)} /></div>
          <div className="lg-field"><label className="lg-label" htmlFor="ip-p">Protocol</label><select id="ip-p" className="lg-input" disabled={!!edit.id} value={edit.protocol} onChange={(e) => set('protocol', e.target.value)}><option value="oidc">OpenID Connect</option><option value="saml">SAML 2.0</option></select></div>
          <div className="lg-field"><label className="lg-label" htmlFor="ip-b">Words on the button</label><input id="ip-b" className="lg-input" value={edit.buttonLabel || ''} placeholder={`Sign in with ${edit.name || 'the provider'}`} onChange={(e) => set('buttonLabel', e.target.value)} /></div>
          <div className="lg-field"><label className="lg-label" htmlFor="ip-d">Email domains that go to it</label><input id="ip-d" className="lg-input" value={edit.hrdDomainsText ?? list(edit.hrdDomains)} placeholder="contractor.com.au" onChange={(e) => set('hrdDomainsText', e.target.value)} /></div>
          {edit.protocol === 'oidc' ? <>
            <div className="lg-field lg-field--wide"><label className="lg-label" htmlFor="ip-disc">Discovery address</label><input id="ip-disc" className="lg-input" value={edit.discoveryUrl || ''} placeholder="https://login.example.com/.well-known/openid-configuration" onChange={(e) => set('discoveryUrl', e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label" htmlFor="ip-iss">Issuer</label><input id="ip-iss" className="lg-input" value={edit.issuer || ''} onChange={(e) => set('issuer', e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label" htmlFor="ip-cid">Client id</label><input id="ip-cid" className="lg-input" value={edit.clientId || ''} onChange={(e) => set('clientId', e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label" htmlFor="ip-cs">Client secret</label><PasswordInput id="ip-cs" className="lg-input" type="password" autoComplete="off" value={edit.clientSecret || ''} placeholder={edit.clientSecretSet ? 'Kept. Type to replace it.' : ''} onChange={(e) => set('clientSecret', e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label" htmlFor="ip-ru">Redirect address</label><input id="ip-ru" className="lg-input" value={edit.redirectUri || ''} placeholder={`${base.replace(/:3000$/, ':5173')}/`} onChange={(e) => set('redirectUri', e.target.value)} /></div>
          </> : <>
            <div className="lg-field"><label className="lg-label" htmlFor="ip-ie">Identity provider entity id</label><input id="ip-ie" className="lg-input" value={edit.idpEntityId || ''} onChange={(e) => set('idpEntityId', e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label" htmlFor="ip-su">Identity provider sign-in address</label><input id="ip-su" className="lg-input" value={edit.idpSsoUrl || ''} onChange={(e) => set('idpSsoUrl', e.target.value)} /></div>
            <div className="lg-field lg-field--wide"><label className="lg-label" htmlFor="ip-cert">Signing certificate</label><textarea id="ip-cert" className="lg-input lg-fs-sm" rows={4} value={edit.idpCertificate || ''} onChange={(e) => set('idpCertificate', e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label" htmlFor="ip-sp">This service's entity id</label><input id="ip-sp" className="lg-input" value={edit.spEntityId || ''} onChange={(e) => set('spEntityId', e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label" htmlFor="ip-acs">Assertion consumer address</label><input id="ip-acs" className="lg-input" value={edit.acsUrl || ''} placeholder={edit.acsPath ? `${base}${edit.acsPath}` : 'Shown once saved'} onChange={(e) => set('acsUrl', e.target.value)} /></div>
            <div className="lg-field"><label className="lg-label" htmlFor="ip-app">Staff app address</label><input id="ip-app" className="lg-input" value={edit.appUrl || ''} onChange={(e) => set('appUrl', e.target.value)} /></div>
            {edit.metadataUrl && <div className="lg-field lg-field--wide lg-hint">Give the provider this service's metadata: <span className="lg-mkt45__mono">{base}{edit.metadataUrl}</span></div>}
          </>}
          <div className="lg-field"><label className="lg-label" htmlFor="ip-ad">Accounts allowed from these domains only</label><input id="ip-ad" className="lg-input" value={edit.allowedDomainsText ?? list(edit.allowedDomains)} placeholder="Any domain" onChange={(e) => set('allowedDomainsText', e.target.value)} /></div>
          <div className="lg-field"><label className="lg-label" htmlFor="ip-role">Role for an account created at first sign-in</label><select id="ip-role" className="lg-input" value={edit.autoProvisionRoleId || ''} onChange={(e) => set('autoProvisionRoleId', e.target.value || null)}><option value="">None</option>{roles.map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
          <label className="lg-field--wide lg-sig45__agree"><input type="checkbox" checked={edit.allowEmailMatch !== false} onChange={(e) => set('allowEmailMatch', e.target.checked)} /> Match an existing account by email address</label>
          <label className="lg-field--wide lg-sig45__agree"><input type="checkbox" checked={!!edit.autoProvision} onChange={(e) => set('autoProvision', e.target.checked)} /> Create an account for someone signing in for the first time</label>
          <label className="lg-field--wide lg-sig45__agree"><input type="checkbox" checked={!!edit.groupSync} onChange={(e) => set('groupSync', e.target.checked)} /> Roles follow the provider's groups (mapped in Group to role mapping, choosing this provider)</label>
          <label className="lg-field--wide lg-sig45__agree"><input type="checkbox" checked={!!edit.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Offer this provider on the sign-in page</label>
        </div>
      </Drawer>}
    </div>
  );
}
