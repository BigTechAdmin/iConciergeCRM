import { useEffect, useState } from 'react';
import { auth, apiBaseUrl } from './api';
import { StatusChip } from './ui';
import { RequiredMark } from './Dialog';
import { PasswordInput } from './PasswordInput';
import { IdentityProviders } from './IdentityProviders45';
import './styles/screens/batch3.css';

/* =============================================================================
 * Administration → System Users → Single Sign-On.
 *
 * Configures federation with the council's identity provider (Entra ID, or any
 * compliant OIDC provider) and the authentication policy that goes with it.
 *
 * The screen is deliberately opinionated about ORDER: fill in the provider, use
 * "Test connection" to prove it can be reached, and only then tick Enable. The
 * expensive mistake here is enabling a misconfigured provider on a Friday and
 * discovering it on Monday, so the test is one click away and its result is the
 * biggest thing on the page.
 * ===========================================================================*/

/** `part`: 'provider' is the connection to the identity provider (shown in
 *  Administration, Integrations); 'policy' is the council's own sign-in and
 *  multi-factor policy (shown in Users & Roles). Both by default. */
export function SsoSettings({ roles, flash, part = 'all' }: { roles: any[]; flash: (m: string) => void; part?: 'all' | 'provider' | 'policy' }) {
  const [cfg, setCfg] = useState<any | null>(null);
  const [policy, setPolicy] = useState<any | null>(null);
  const [test, setTest] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [policyErr, setPolicyErr] = useState<string | null>(null);

  const load = () => {
    auth.ssoConfig().then(setCfg).catch((e: any) => setErr(e.message || String(e)));
    /* A swallowed read left `policy` null, which hides the whole authentication
     * policy section below. An administrator then sees a screen with no password
     * policy and no MFA settings on it and concludes the council has none, when
     * in fact they could not be read. The failure is stated instead. */
    auth.authPolicy().then((p) => { setPolicy(p); setPolicyErr(null); }).catch((e: any) => { setPolicy(null); setPolicyErr(e.message || String(e)); });
  };
  useEffect(() => { load(); }, []);

  async function save() {
    setBusy(true); setErr(null);
    try { const r = await auth.saveSsoConfig(cfg); setCfg(r); flash('Single sign-on settings saved.'); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function savePolicy() {
    setBusy(true); setErr(null);
    try { const r = await auth.saveAuthPolicy(policy); setPolicy(r); flash('Authentication policy saved.'); }
    // The refusal to enter "single sign-on only" without a break-glass
    // administrator arrives here as a plain message. It is the most useful error
    // on this screen, so it is shown in full rather than summarised.
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function runTest() {
    setBusy(true); setTest(null);
    try { setTest(await auth.testSso()); } catch (e: any) { setTest({ ok: false, message: e.message || String(e) }); } finally { setBusy(false); }
  }

  if (!cfg) return <div className="lg-text-muted">Loading…</div>;
  const set = (k: string, v: any) => setCfg({ ...cfg, [k]: v });
  const setP = (k: string, v: any) => setPolicy({ ...policy, [k]: v });

  return (
    <div className="lg-sso-settings__max-w-720">
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}

      {part !== 'policy' && <>
      <div className="lg-group-head lg-mt-0" >Identity provider</div>
      <div className="lg-hint lg-mb-3" >
        Staff sign in with their council account instead of an iConciergeCRM password. Register iConciergeCRM as an application in your
        provider (in Entra ID: <b>App registrations → New registration</b>, platform <b>Single-page application</b>), then
        paste the values here. The server needs outbound HTTPS to the provider — on a council network with no internet
        access, leave this switched off and keep using iConciergeCRM passwords.
      </div>

      <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={!!cfg.enabled} onChange={(e) => set('enabled', e.target.checked)} /> <b>Enable single sign-on</b> — adds a sign-in button to the staff sign-in screen</label>

      <Field label="Button label" hint="What staff will see on the sign-in screen.">
        <input className="lg-input" value={cfg.providerName ?? ''} onChange={(e) => set('providerName', e.target.value)} placeholder="Microsoft Entra ID" />
      </Field>
      <Field label="Issuer URL" req hint="Exactly as the provider publishes it. Entra ID: https://login.microsoftonline.com/<tenant-id>/v2.0">
        <input className="lg-input" value={cfg.issuer ?? ''} onChange={(e) => set('issuer', e.target.value)} placeholder="https://login.microsoftonline.com/…/v2.0" />
      </Field>
      <Field label="Application (client) ID" req>
        <input className="lg-input" value={cfg.clientId ?? ''} onChange={(e) => set('clientId', e.target.value)} />
      </Field>
      <Field label="Client secret" hint={cfg.hasClientSecret ? 'A secret is stored. Leave blank to keep it, or type a new one to replace it.' : 'Optional — iConciergeCRM uses PKCE, so a single-page app registration needs no secret at all. A secret we do not have to store is a secret that cannot leak.'}>
        <PasswordInput className="lg-input" type="password" value={cfg.clientSecret ?? ''} onChange={(e) => set('clientSecret', e.target.value)} placeholder={cfg.hasClientSecret ? '•••••••• (unchanged)' : ''} />
        {cfg.hasClientSecret && <button type="button" className="lg-btn--ghost lg-mt-2 lg-fs-sm lg-sso-settings__btn" onClick={() => set('clientSecret', '__clear__')}>Remove the stored secret</button>}
      </Field>
      <Field label="Redirect URI" req hint="The address of THIS staff app. It must match the app registration character for character, including http/https and the port.">
        <input className="lg-input" value={cfg.redirectUri ?? ''} onChange={(e) => set('redirectUri', e.target.value)} placeholder={window.location.origin + '/'} />
        <button type="button" className="lg-btn--ghost lg-mt-2 lg-fs-sm lg-sso-settings__btn" onClick={() => set('redirectUri', window.location.origin + '/')}>Use this address</button>
      </Field>
      <Field label="Discovery URL" hint="Only if your provider does not publish metadata at <issuer>/.well-known/openid-configuration.">
        <input className="lg-input" value={cfg.discoveryUrl ?? ''} onChange={(e) => set('discoveryUrl', e.target.value)} />
      </Field>
      <Field label="Scopes">
        <input className="lg-input" value={cfg.scopes ?? ''} onChange={(e) => set('scopes', e.target.value)} placeholder="openid profile email" />
      </Field>

      <div className="lg-group-head">Matching staff to iConciergeCRM accounts</div>
      <div className="lg-hint lg-mb-2" >
        Once an account is linked, it is identified by the provider’s own permanent identifier — not by email — so a
        person changing their name or address at the provider keeps working. Email is only ever used to make the
        <b> first</b> link.
      </div>
      <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={cfg.allowEmailMatch !== false} onChange={(e) => set('allowEmailMatch', e.target.checked)} /> Link to an existing iConciergeCRM account by verified email address on first sign-in</label>
      <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={!!cfg.autoProvision} onChange={(e) => set('autoProvision', e.target.checked)} /> Create an iConciergeCRM account automatically for anyone who signs in successfully</label>
      {cfg.autoProvision && (
        <div className="lg-banner lg-sso-settings__box" role="status">
          Everyone in your provider’s directory — including contractors, casuals and shared mailboxes — will be able to
          create an iConciergeCRM account by signing in. New accounts get the role below; leave it as <b>no role</b> unless you
          are certain, because even “read only” in iConciergeCRM means every resident’s name, address and balance.
        </div>
      )}
      {cfg.autoProvision && (
        <Field label="Role for new accounts">
          <select className="lg-input" value={cfg.autoProvisionRoleId ?? ''} onChange={(e) => set('autoProvisionRoleId', e.target.value || null)}>
            <option value="">— no role (no access until granted) —</option>
            {roles.filter((r) => !(r.permissions || []).includes('*')).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Permitted email domains" hint="Comma separated. Leave blank to accept anyone your provider authenticates.">
        <input className="lg-input" value={(cfg.allowedDomains || []).join(', ')} onChange={(e) => set('allowedDomains', e.target.value.split(',').map((s) => s.trim()).filter(Boolean))} placeholder="council.nsw.gov.au" />
      </Field>
      <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={cfg.endSession !== false} onChange={(e) => set('endSession', e.target.checked)} /> On sign-out, also sign out of the identity provider <span className="lg-text-muted">— important on shared counter PCs</span></label>

      <div className="lg-group-head">Roles from Entra groups</div>
      <div className="lg-hint lg-mb-2" >
        With this on, each person&rsquo;s iConciergeCRM role is set from their Entra groups every time they sign in, using the mapping below.
        In Entra, add a <b>groups claim</b> to the app registration (Token configuration, Add groups claim, Groups assigned to the application).
        Break-glass administrators are never changed.
      </div>
      <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={!!cfg.groupSync} onChange={(e) => set('groupSync', e.target.checked)} /> Roles follow Entra groups</label>
      {cfg.groupSync && (<>
        <Field label="Someone in none of the mapped groups">
          <select className="lg-input" value={cfg.noGroupAction || 'refuse'} onChange={(e) => set('noGroupAction', e.target.value)}>
            <option value="refuse">Cannot sign in (recommended)</option>
            <option value="keep">Signs in with the role they already hold</option>
          </select>
        </Field>
        <Field label="Claim holding the groups" hint="groups unless your app registration sends them under another name. App roles (the roles claim) are matched too.">
          <input className="lg-input lg-sso-settings__w-200" value={cfg.groupClaim || 'groups'} onChange={(e) => set('groupClaim', e.target.value)} />
        </Field>
      </>)}
      <GroupRoleMapping roles={roles} flash={flash} />

      <div className="lg-group-head">Automatic provisioning (SCIM)</div>
      <div className="lg-hint lg-mb-2" >
        Entra&rsquo;s provisioning service creates iConciergeCRM accounts for people assigned to the application, keeps their names current,
        and <b>switches off the account of anyone removed</b> (a leaver), ending every session they hold. Nothing is deleted.
        In Entra: Enterprise applications, iConciergeCRM, Provisioning, Automatic. Tenant URL:
        <code className="lg-block lg-sso-settings__code">{apiBaseUrl()}/api/scim/{cfg.councilCode || 'COUNCIL'}/v2</code>
        The server must be reachable from Microsoft&rsquo;s provisioning service for this to work.
      </div>
      <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={!!cfg.scimEnabled} onChange={(e) => set('scimEnabled', e.target.checked)} /> Accept provisioning from Entra</label>
      {cfg.scimEnabled && <ScimToken hint={cfg.scimTokenHint} at={cfg.scimTokenAt} flash={flash} />}

      <div className="lg-flex lg-gap-3 lg-sso-settings__box-2">
        <button className="lg-btn--ghost" disabled={busy} onClick={runTest}>Test connection</button>
        <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</button>
      </div>
      {test && (
        <div className={`${test.ok ? 'lg-banner' : 'lg-err'} lg-mb-5`} role={test.ok ? 'status' : 'alert'}>
          <b>{test.ok ? 'Provider reached.' : 'Could not use this configuration.'}</b> {test.message}
          {test.ok && <div className="lg-fs-sm lg-mt-2 lg-sso-settings__tone">Authorize: {test.authorizationEndpoint}<br />Token: {test.tokenEndpoint}<br />Sign-out: {test.endSessionEndpoint || 'not published'}</div>}
        </div>
      )}
      {cfg.health?.lastFailure && (
        <div className="lg-hint lg-mb-5" >Last provider error: {cfg.health.lastFailure} ({String(cfg.health.lastFailureAt).slice(0, 19).replace('T', ' ')}).</div>
      )}

      </>}
      {part !== 'provider' && <>
      {/* No heading above this one. The sentence names the policy itself, and a
          second "Authentication policy" heading in the file reads to a screen
          reader (and to db/recordfiletest.js) as two different lists under one
          name, which is the confusion that check exists to stop. */}
      {policyErr && (
        <div className="lg-err" role="alert">
          The council&rsquo;s authentication policy could not be read, so the password policy and multi-factor settings are not shown below. They have not been changed. {policyErr}
        </div>
      )}
      {policy && (<>
        <div className="lg-group-head">Authentication policy</div>
        <Field label="iConciergeCRM passwords" hint="“Single sign-on only” means a linked account must authenticate at the provider. iConciergeCRM will not let you choose it unless at least one administrator can still sign in without the provider, and it suspends itself automatically if the provider becomes unreachable — otherwise an expired certificate would lock out the whole council permanently.">
          <select className="lg-input" value={policy.localPasswordPolicy} onChange={(e) => setP('localPasswordPolicy', e.target.value)}>
            <option value="allow">Allow iConciergeCRM passwords (recommended)</option>
            <option value="sso_only">Single sign-on only for linked accounts</option>
          </select>
        </Field>

        <div className="lg-group-head lg-mt-4" >Multi-factor authentication</div>
        <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={!!policy.mfaRequiredAll} onChange={(e) => setP('mfaRequiredAll', e.target.checked)} /> Require a second factor of everyone</label>
        <div className="lg-hint lg-mb-2" >You can also require it of a single role (Roles &amp; permissions) or one person (Staff accounts), which is usually the better fit — require it of anyone who can write off rates or run a payment file, without imposing it on the whole depot.</div>
        <Field label="Days to enrol before it becomes compulsory" hint="0 means immediately: anyone required to use a second factor is asked to set one up at their next sign-in and cannot continue until they have.">
          <input className="lg-input lg-sso-settings__w-100" type="number" min={0} max={90} value={policy.mfaGraceDays ?? 7} onChange={(e) => setP('mfaGraceDays', Number(e.target.value))} />
        </Field>
        <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={policy.mfaTrustIdp !== false} onChange={(e) => setP('mfaTrustIdp', e.target.checked)} /> Don’t ask again when the identity provider has already done multi-factor authentication</label>
        <div className="lg-hint lg-mb-3" >Only applies when the provider’s response actually says a second factor was used. A provider that authenticated with a password alone will still be challenged by iConciergeCRM.</div>
        <div className="lg-flex lg-gap-3 lg-mb-5">
          <button className="lg-btn" disabled={busy} onClick={savePolicy}>{busy ? 'Saving…' : 'Save policy'}</button>
        </div>
      </>)}
      </>}
      {part !== 'policy' && <SamlSettings flash={flash} />}
      {part !== 'policy' && <IdentityProviders roles={roles} />}
    </div>
  );
}

/* SAML 2.0 (CRM-16): the alternative to OpenID Connect. The same account
 * rules and the same group to role mapping apply. */
function SamlSettings({ flash }: { flash: (m: string) => void }) {
  const [c, setC] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { auth.samlConfig().then(setC).catch((e: any) => setErr(e.message || String(e))); }, []);
  if (!c) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  const set = (k: string, v: any) => setC({ ...c, [k]: v });
  const save = async () => {
    if (busy) return;
    setBusy(true); setErr(null);
    try { setC(await auth.saveSamlConfig(c)); flash('SAML settings saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  };
  const base = apiBaseUrl().replace(/\/+$/, '');
  return (
    <div className="lg-mt-6">
      <div className="lg-group-head">SAML 2.0 single sign-on</div>
      <div className="lg-hint lg-mb-2" >For an identity provider that speaks SAML (ADFS, Okta, Ping, Shibboleth, or an Entra ID SAML app). Give the provider this service's metadata: <a href={`${base}${c.metadataUrl}`} target="_blank" rel="noreferrer">{`${base}${c.metadataUrl}`}</a>. Staff are matched to their accounts, and roles follow groups, exactly as for OpenID Connect above.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Field label="Name on the sign-in button"><input className="lg-input" value={c.providerName || ''} onChange={(e) => set('providerName', e.target.value)} /></Field>
      <Field label="Identity provider entity id" req><input className="lg-input" value={c.idpEntityId || ''} onChange={(e) => set('idpEntityId', e.target.value)} /></Field>
      <Field label="Identity provider sign-in address" req hint="Where staff are sent to sign in (HTTP-Redirect binding)."><input className="lg-input" value={c.idpSsoUrl || ''} onChange={(e) => set('idpSsoUrl', e.target.value)} /></Field>
      <Field label="Identity provider signing certificate" req hint="The X.509 certificate from the provider's metadata. A second one can be added below while the provider rolls its certificate over.">
        <textarea className="lg-input lg-w-full lg-fs-sm lg-sso-settings__saml-settings-textarea" value={c.idpCertificate || ''} onChange={(e) => set('idpCertificate', e.target.value)} /></Field>
      <Field label="Second certificate (optional)"><textarea className="lg-input lg-w-full lg-fs-sm lg-sso-settings__saml-settings-textarea-2" value={c.idpCertificate2 || ''} onChange={(e) => set('idpCertificate2', e.target.value)} /></Field>
      {(c.certificates || []).map((x: any, i: number) => <div key={i} className="lg-hint">{x.error || `Certificate ${i + 1}: ${x.subject}, valid to ${x.validTo}`}</div>)}
      <Field label="This service's entity id" req><input className="lg-input" value={c.spEntityId || ''} onChange={(e) => set('spEntityId', e.target.value)} /></Field>
      <Field label="Assertion consumer address" req hint={`Where the provider posts its response. Usually ${base}/api/auth/saml/acs/<council code>.`}><input className="lg-input" value={c.acsUrl || ''} onChange={(e) => set('acsUrl', e.target.value)} /></Field>
      <Field label="Staff app address" hint="Where staff land after signing in."><input className="lg-input" value={c.appUrl || ''} onChange={(e) => set('appUrl', e.target.value)} /></Field>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <Field label="Email attribute"><input className="lg-input" value={c.emailAttribute || ''} onChange={(e) => set('emailAttribute', e.target.value)} /></Field>
        <Field label="Name attribute"><input className="lg-input" value={c.nameAttribute || ''} onChange={(e) => set('nameAttribute', e.target.value)} /></Field>
        <Field label="Groups attribute"><input className="lg-input" value={c.groupsAttribute || ''} onChange={(e) => set('groupsAttribute', e.target.value)} /></Field>
      </div>
      <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={!!c.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Offer SAML sign-in on the sign-in page</label>
      <label className="lg-flex lg-sso-settings__row-label"><input type="checkbox" checked={!!c.allowSha1} onChange={(e) => set('allowSha1', e.target.checked)} /> Accept SHA-1 signatures (only for an old provider that cannot sign with SHA-256)</label>
      <div className="lg-flex lg-gap-3 lg-sso-settings__saml-settings-box"><button className="lg-btn" aria-busy={busy} onClick={save}>{busy ? 'Saving…' : 'Save SAML settings'}</button></div>
    </div>
  );
}


/** Which Entra group gives which role. Saved as each row is added or removed. */
function GroupRoleMapping({ roles, flash }: { roles: any[]; flash: (m: string) => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<any>({ groupId: '', groupName: '', roleId: '', priority: 100 });
  const load = () => auth.ssoGroupRoles().then((r) => { setRows(r); setErr(null); }).catch((e: any) => setErr(e.message || String(e)));
  /* Build 45 (NF08): a mapping can belong to one of the further providers. */
  const [providers, setProviders] = useState<any[]>([]);
  useEffect(() => { load(); auth.idpList().then((x) => setProviders(x.providers || [])).catch(() => setProviders([])); }, []);
  async function add() {
    try { await auth.addSsoGroupRole(form); setForm({ groupId: '', groupName: '', roleId: '', priority: 100 }); flash('Group mapped.'); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
  }
  async function remove(id: string) {
    try { await auth.removeSsoGroupRole(id); flash('Mapping removed.'); load(); } catch (e: any) { setErr(e.message || String(e)); }
  }
  return (
    <div className="lg-sso-settings__group-role-mapping-box">
      {err && <div className="lg-err lg-mb-2" role="alert">{err}</div>}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Provider</th><th className="lg-th--last">Entra group</th><th className="lg-th--last">Object id or name</th><th className="lg-th--last">iConciergeCRM role</th><th className="lg-th--last">Priority</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {(rows || []).length === 0 && <tr><td className="lg-td" colSpan={6}><span className="lg-text-muted lg-italic">No group is mapped yet.</span></td></tr>}
          {(rows || []).map((r) => (
            <tr key={r.id}>
              <td className="lg-td">{r.providerName || 'Any provider'}</td>
              <td className="lg-td">{r.groupName || ''}</td>
              <td className="lg-td lg-fs-sm lg-sso-settings__group-role-mapping-cell">{r.groupId}</td>
              <td className="lg-td">{r.roleName}</td>
              <td className="lg-td">{r.priority}</td>
              <td className="lg-td"><button type="button" className="lg-btn--ghost lg-fs-sm lg-sso-settings__btn" onClick={() => remove(r.id)}>Remove</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
        {providers.length > 0 && <label className="lg-label">Provider<select className="lg-input" value={form.providerId || ''} onChange={(e) => setForm({ ...form, providerId: e.target.value || null })}>
          <option value="">Any provider</option>{providers.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>}
        <label className="lg-label">Group name<input className="lg-input" value={form.groupName} onChange={(e) => setForm({ ...form, groupName: e.target.value })} placeholder="Finance Officers" /></label>
        <label className="lg-label">Object id, app role or SCIM name<input className="lg-input" value={form.groupId} onChange={(e) => setForm({ ...form, groupId: e.target.value })} /></label>
        <label className="lg-label">Role<select className="lg-input" value={form.roleId} onChange={(e) => setForm({ ...form, roleId: e.target.value })}>
          <option value="">Choose a role</option>
          {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select></label>
        <label className="lg-label">Priority<input type="number" className="lg-input lg-sso-settings__group-role-mapping-w-80" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} /></label>
        <button type="button" className="lg-btn" onClick={add}>Map group</button>
      </div>
      <div className="lg-hint lg-mt-1" >Where a person is in several mapped groups, the lowest priority number wins.</div>
    </div>
  );
}

/** The SCIM secret token: made here, shown once. */
function ScimToken({ hint, at, flash }: { hint?: string | null; at?: string | null; flash: (m: string) => void }) {
  const [shown, setShown] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function make() {
    try { const r = await auth.newScimToken(); setShown(r.token); flash('A new provisioning token was made. The old one no longer works.'); }
    catch (e: any) { setErr(e.message || String(e)); }
  }
  return (
    <div className="lg-sso-settings__group-role-mapping-box">
      {err && <div className="lg-err lg-mb-2" role="alert">{err}</div>}
      <div className="lg-fs-md lg-mb-2">{hint ? <>A token ending <code>{hint}</code> was made {String(at || '').slice(0, 10)}.</> : 'No token has been made yet.'}</div>
      {shown && <div className="lg-banner lg-mb-2" role="status">Paste this into Entra as the Secret Token. It is shown once: <code className="lg-sso-settings__scim-token-code">{shown}</code></div>}
      <button type="button" className="lg-btn--ghost" onClick={make}>{hint ? 'Make a new token' : 'Make a token'}</button>
    </div>
  );
}

function Field({ label, hint, req, children }: { label: string; hint?: string; req?: boolean; children: any }) {
  return (
    <div className="lg-field">
      <label className="lg-label">{label}{req && <RequiredMark />}</label>
      {children}
      {hint && <div className="lg-hint">{hint}</div>}
    </div>
  );
}

/** Small badge used by the users grid to show federation / MFA state at a glance. */
/* The three facts about a user's sign-in that a list of users has to show at a
 * glance. None of them is a status word, so each names its meaning: SSO is a
 * statement of fact, MFA on is good, MFA due is an outstanding thing to do, and
 * break-glass is neither good nor bad but is worth seeing. The four colour pairs
 * that were here included a fifth amber and a reversed-out brand fill that was
 * the only one of its kind in the product. */
export function SecurityBadges({ u }: { u: any }) {
  return (
    <span>
      {u.ssoLinked && <StatusChip label="SSO" tone="progress" className="lg-mr-1" />}
      {u.mfaEnabled
        ? <StatusChip label="MFA on" tone="good" className="lg-mr-1" />
        : (u.mfaRequired || u.roleMfaRequired) ? <StatusChip label="MFA due" tone="waiting" className="lg-mr-1" /> : null}
      {u.breakGlass && <StatusChip label="break-glass" tone="neutral" className="lg-mr-1" />}
    </span>
  );
}
