import { useEffect, useState } from 'react';
import { MapProviderSetting } from './GisSettings';
import { BingMailPanel, BankVerifyPanel } from './VendorIntegrations';
import { auth } from './api';
import { StatusChip, useFlash, type StatusTone, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { EmailSettings } from './EmailSettings';
import { SmsSettingsPanel } from './SmsSettingsPanel';
import { M365SettingsPanel } from './M365SettingsPanel';
import { EftposSettingsPanel } from './Eftpos';
import { ContentManagerConnector } from './ContentManagerConnector';
import { SsoSettings } from './SsoSettings';
import { AbrSettingsPanel } from './AbrLookup';
import { EmailInSettings } from './CrmScreens3';
import { AiSettings } from './ServiceRequestsWorkspace';
import { PaybleSettings } from './PaymentSettlements';
import { IdentityConfig } from './ParkingWorkspace';
import { PortalSettings } from './PlanningWorkspace';
import { SbrChannelPanel } from './StpAtoLodgement';
import { FuelFeed } from './StoresWorkspace';
import { ContactCentreSettings } from './ContactCentre';
import { TicketingSettings } from './TicketingWorkspace';
import { AgencyChannelPanel } from './AgencyConnections';
import { SftpPanel, SiemPanel } from './SecurityControls';
import './styles/screens/batch1.css';

/**
 * ADMINISTRATION, INTEGRATIONS: every outside system the council connects, in
 * one place (7 November).
 *
 * The list on the left is every connection, grouped, with whether it is on and
 * set up, read from GET /api/integration/directory (status only, never a key or
 * secret). Choosing one shows its settings on the right: the connections whose
 * settings are a panel of their own (email, SMS, Microsoft 365, EFTPOS, Content
 * Manager, single sign-on) are set up right here, and the ones that live inside
 * the module that uses them (TechnologyOne, the AI provider, the Planning
 * Portal, Single Touch Payroll and the rest) open that screen.
 */
/** The connections whose settings are a whole screen, listed under Integrations in the menu. */
const OWN_SCREEN = new Set(['gis', 'paygateways', 'edrmsdrop', 'technologyone', 'integration', 'pushcredentials']);
type Entry = { key: string; name: string; group: string; purpose: string; status: 'on' | 'off' | 'not_set_up' | 'unknown'; detail: string; panel?: string; open?: { nav: string; tab?: string; label: string } };
const TONE: Record<Entry['status'], [string, StatusTone]> = {
  on: ['On', 'good'], off: ['Off', 'neutral'], not_set_up: ['Not set up', 'warning'], unknown: ['Not checked', 'neutral'],
};

export function IntegrationsHub({ can, onOpen, initial }: { can: (p: string) => boolean; onOpen: (nav: string, tab?: string) => void; initial?: string | null }) {
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [roles, setRoles] = useState<any[]>([]);
  const { setFlash, flashRegion } = useFlash();
  const load = () => auth.integrationDirectory().then((r: Entry[]) => { setErr(null); setRows(r); setSel((s) => s || (initial && r.some((x) => x.key === initial) ? initial : r[0]?.key) || null); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); auth.roles().then(setRoles).catch(() => setRoles([])); }, []);
  const groups = rows ? [...new Set(rows.map((r) => r.group))] : [];
  /* Build 39: numbered in the order they are listed, group by group. */
  const listed = rows ? groups.flatMap((g) => rows.filter((r) => r.group === g)) : [];
  const cur = rows?.find((r) => r.key === sel) || null;
  const counts = rows ? { on: rows.filter((r) => r.status === 'on').length, all: rows.length } : null;
  const panel = (k: string) => {
    /* ML-02 to ML-05 (13b): the connections that send to an agency. */
    if (k.startsWith('agency:')) return <AgencyChannelPanel code={k.slice(7)} canConfig={can('admin.config')} />;
    /* Build 34 (items 21 and 22). */
    if (k === 'sftp') return <SftpPanel canConfig={can('admin.config')} />;
    if (k === 'siem') return <SiemPanel canConfig={can('admin.config')} />;
    if (k === 'email') return <EmailSettings />;
    if (k === 'abr') return <AbrSettingsPanel />;
    /* Build 39 (Changes for Claude version 9). */
    if (k === 'bingmail') return <BingMailPanel canConfig={can('admin.config')} />;
    if (k === 'eftsure') return <BankVerifyPanel code="eftsure" canConfig={can('admin.config')} />;
    if (k === 'creditsense') return <BankVerifyPanel code="creditsense" canConfig={can('admin.config')} />;
    if (k === 'sms') return <SmsSettingsPanel />;
    if (k === 'm365') return <M365SettingsPanel />;
    if (k === 'eftpos') return <EftposSettingsPanel />;
    if (k === 'cm') return <ContentManagerConnector canConfigure={can('admin.config')} />;
    /* Moved here from the module that uses each one (10 November). The module
       keeps its own work and points here for the settings. Each keeps the gate
       its module gave it. */
    const needs = (perm: string, what: string, el: any) => can(perm) ? el
      : <div className="lg-text-muted lg-fs-md">Changing {what} needs the {perm} permission. Ask an administrator.</div>;
    if (k === 'emailin') return needs('requests.admin', 'the mailboxes read', <EmailInSettings />);
    if (k === 'ai') return needs('requests.admin', 'the AI provider', <AiSettings canAdmin={can('requests.admin')} />);
    if (k === 'payble') return <PaybleSettings canConfig={can('rates.config')} />;
    if (k === 'parkingid') return <IdentityConfig canConfig={can('admin.config')} />;
    if (k === 'planningportal') return needs('planning.edit', 'the Planning Portal connection', <PortalSettings canEdit={can('planning.edit')} />);
    if (k === 'stp') return <SbrChannelPanel canLodge={can('stp.lodge')} inIntegrations />;
    if (k === 'fuel') return <FuelFeed canConfig={can('stores.config')} />;
    if (k === 'maps') return can('admin.config') ? <MapProviderSetting onOpenGis={() => onOpen('gis')} /> : <div className="lg-text-muted lg-fs-md">The default map is chosen by an administrator (admin.config).</div>;
    if (k === 'contactcentre') return needs('requests.admin', 'the contact centre platform', <ContactCentreSettings />);
    if (k === 'ticketing') return <TicketingSettings canConfig={can('admin.config')} flash={(m) => setFlash(m)} part="integrations" />;
    if (k === 'sso') return can('admin.users') ? <SsoSettings roles={roles} flash={(m) => setFlash(m)} part="provider" /> : <div className="lg-text-muted lg-fs-md">Single sign-on is set up by an administrator who can manage users (admin.users).</div>;
    return null;
  };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Integrations')} />
      {flashRegion}
      <div className="lg-p-5">
        <div className="lg-fs-md lg-text-muted lg-mb-4">
          Every outside system this council's iConciergeCRM connects to, whether each one is switched on and set up, and its settings.
          {counts && <> {counts.on} of {counts.all} are on.</>}
          <button className="lg-btn--ghost lg-fs-md lg-ml-3 lg-integrations-hub__btn-padded" onClick={load}>Refresh</button>
        </div>
        {err && <div className="lg-err" role="alert">The list of integrations could not be read. {err}</div>}
        {!rows ? <div className="lg-text-muted">Loading…</div> : (
          <div className="lg-flex lg-gap-5 lg-items-start lg-wrap">
            <nav aria-label="Integrations" className="lg-shrink-0 lg-integrations-hub__nav-w330">
              {/* Build 39 (Changes for Claude version 9): the group headings stand out, and each
                  integration is numbered, as the steps on Set Up Your Council are. */}
              {groups.map((g) => (
                <div key={g} className="lg-mb-4 lg-integrations-hub__group">
                  <h3 className="lg-integrations-hub__group-head">{g}</h3>
                  {rows.filter((r) => r.group === g).map((r) => {
                    const on = r.key === sel; const [label, tone] = TONE[r.status];
                    const num = listed.indexOf(r) + 1;
                    return (
                      <button key={r.key} type="button" onClick={() => setSel(r.key)} aria-current={on ? 'true' : undefined}
                        className={`lg-flex lg-w-full lg-items-center lg-justify-between lg-gap-2 lg-text-left lg-fs-base lg-mb-1 lg-pointer lg-integrations-hub__btn-rounded-inherit-font lg-integrations-hub__button-i1 ${(on) ? 'lg-integrations-hub__button-i1--v1a' : 'lg-integrations-hub__button-i1--v1b'}`} style={cssVars({ '--lg-integrations-hub-i1-border': cssPx(`1px solid ${on ? 'var(--lg-brand-edge)' : 'transparent'}`) })}>
                        <span className="lg-flex lg-items-center lg-gap-3"><span aria-hidden="true" className="lg-integrations-hub__num">{num}</span><span>{r.name}</span></span><StatusChip label={label} tone={tone} />
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
            <section aria-label={cur ? cur.name : 'Integration'} className="lg-flex-1 lg-integrations-hub__section-i2">
              {cur && (<>
                <h2 className="lg-fs-xl lg-text-brand lg-integrations-hub__heading-spaced">{cur.name}</h2>
                <div className="lg-fs-md lg-mb-2 lg-integrations-hub__box-blue-750">{cur.purpose}</div>
                <div className="lg-flex lg-gap-2 lg-items-center lg-mb-4 lg-fs-md"><StatusChip label={TONE[cur.status][0]} tone={TONE[cur.status][1]} /><span>{cur.detail}</span></div>
                {cur.panel ? panel(cur.panel) : cur.open ? (
                  <div className="lg-p-4 lg-integrations-hub__box-bordered-rounded">
                    <div className="lg-fs-md lg-mb-3 lg-integrations-hub__box-blue-750">{OWN_SCREEN.has(cur.open.nav)
                      ? 'This connection has a screen of its own, under Integrations in the menu.'
                      : 'This connection has nothing to set up here: it is worked from the screen that uses it.'}</div>
                    <button className="lg-btn" onClick={() => onOpen(cur.open!.nav, cur.open!.tab)}>{cur.open.label}</button>
                  </div>
                ) : null}
              </>)}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
