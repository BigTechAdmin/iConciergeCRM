import { Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/**
 * EVERY OUTSIDE SYSTEM THE COUNCIL CAN CONNECT, IN ONE LIST (7 November).
 *
 * The connections had grown up beside the modules that use them: the email
 * account under Document Templates, maps and SMS under GIS Integration, the
 * payment gateways and push credentials as their own menu rows, single sign-on
 * inside Users & Roles, TechnologyOne inside Developer Contributions, the AI
 * provider inside Service Requests. An administrator asked "what does this
 * system talk to, and is each one working?" had to know where all of them were.
 *
 * 10 November: the settings themselves moved here too. Every connection is
 * set up on the Integrations screen (an inline panel) or on a screen of its own
 * under Integrations in the menu; the module that uses it keeps its own work
 * and points here. The email account left Document Templates, and the AI
 * provider, Email in, Payble, the parking identity service, the Planning
 * Portal, the ATO channel, the fuel feed, the contact centre platform and the
 * ticketing outside systems left their modules.
 *
 * This is the directory behind Administration, Integrations. Each entry says
 * what the connection is for, whether it is switched on and set up, and where
 * its settings are. It reads STATUS ONLY: no key, secret, password or token is
 * ever selected, so the list is safe to show to anybody who may see the
 * council's configuration.
 *
 * Each probe is its own query and its own try: a table that does not exist on
 * an older database, or a column a later build renamed, makes that one entry
 * say "Could not be checked" rather than taking the whole list down.
 */
export type IntegrationStatus = 'on' | 'off' | 'not_set_up' | 'unknown';
export type IntegrationEntry = {
  key: string; name: string; group: string; purpose: string;
  status: IntegrationStatus; detail: string;
  /** Where its settings are: an inline panel on the Integrations screen, or a module screen. */
  panel?: string; open?: { nav: string; tab?: string; label: string };
};

@Injectable()
export class IntegrationDirectoryService {
  constructor(private readonly tenant: TenantService) {}

  private async row(council: string, sql: string): Promise<any | null> {
    try { return (await this.tenant.query<any>(council, sql))[0] ?? null; } catch { return undefined; }
  }

  async directory(council: string): Promise<IntegrationEntry[]> {
    const out: IntegrationEntry[] = [];
    const add = (e: Omit<IntegrationEntry, 'status' | 'detail'>, probe: any, judge: (r: any) => [IntegrationStatus, string]) => {
      if (probe === undefined) { out.push({ ...e, status: 'unknown', detail: 'Could not be checked on this database.' }); return; }
      const [status, detail] = judge(probe);
      out.push({ ...e, status, detail });
    };
    const council0 = await this.row(council, `SELECT settings->'email' AS email, settings->'gis' AS gis, settings->'maps' AS maps, settings->'auspost' AS auspost FROM platform.council LIMIT 1`);

    /* ---- Messaging --------------------------------------------------------- */
    add({ key: 'email', name: 'Email account', group: 'Messaging', purpose: 'The account every notice, letter, receipt and certificate is emailed from (SMTP or Microsoft Graph).', panel: 'email' },
      council0, (r) => {
        const e = r?.email || {};
        const graph = e.provider === 'graph';
        const configured = graph ? !!(e.tenantId && e.clientId && e.senderUpn) : !!e.host;
        if (!configured) return ['not_set_up', 'No mail server or Microsoft Graph registration has been entered.'];
        return e.enabled ? ['on', `Sending through ${graph ? 'Microsoft Graph' : 'SMTP'} as ${e.fromEmail || 'the configured address'}.`] : ['off', 'Set up, but email sending is switched off.'];
      });
    add({ key: 'sms', name: 'SMS', group: 'Messaging', purpose: 'Text messages to residents: reminders, alerts and two-factor codes.', panel: 'sms' },
      await this.row(council, `SELECT sms_provider, gateway_mode FROM property.messaging_settings LIMIT 1`), (r) => {
        if (!r || !r.sms_provider || r.sms_provider === 'none') return ['not_set_up', 'No SMS provider has been chosen.'];
        const who = ({ messagemedia: 'MessageMedia', clickatell: 'Clickatell', generic_http: 'an HTTPS gateway' } as Record<string, string>)[r.sms_provider] || r.sms_provider;
        return r.gateway_mode === 'live' ? ['on', `Sending through ${who}.`] : ['off', `${who} is set up in ${r.gateway_mode || 'test'} mode, so nothing is sent.`];
      });
    add({ key: 'push', name: 'Push notifications', group: 'Messaging', purpose: 'Alerts on residents\' phones from the resident app (Apple and Google).', open: { nav: 'pushcredentials', label: 'Open Push Credentials' } },
      await this.row(council, `SELECT count(*) FILTER (WHERE is_active)::int AS active, string_agg(transport, ', ') FILTER (WHERE is_active) AS t FROM platform.push_credential`), (r) =>
        Number(r?.active) > 0 ? ['on', `Active for ${r.t}.`] : ['not_set_up', 'No Apple or Google credential is active.']);
    add({ key: 'm365', name: 'Microsoft 365 calendar and SharePoint', group: 'Messaging', purpose: 'Appointments in officers\' Outlook calendars, and documents filed to SharePoint.', panel: 'm365' },
      await this.row(council, `SELECT calendar_enabled, sharepoint_enabled FROM property.m365_settings LIMIT 1`), (r) => {
        const on = [r?.calendar_enabled ? 'calendar' : '', r?.sharepoint_enabled ? 'SharePoint' : ''].filter(Boolean);
        return on.length ? ['on', `Switched on for ${on.join(' and ')}.`] : ['off', 'Neither the calendar nor SharePoint is switched on.'];
      });
    add({ key: 'emailin', name: 'Email in', group: 'Messaging', purpose: 'A council mailbox whose messages become service requests or are attached to them.', panel: 'emailin' },
      await this.row(council, `SELECT max_attachment_mb FROM property.inbound_email_settings LIMIT 1`), (r) =>
        r ? ['on', `Accepting mail with attachments up to ${r.max_attachment_mb || 10} MB.`] : ['not_set_up', 'Not set up.']);

    add({ key: 'contactcentre', name: 'Contact centre platform', group: 'Messaging', purpose: 'Calls from the council\'s contact centre (NICE CXone, Genesys Cloud or Microsoft Teams Phone) pop the caller\'s record, and numbers can be dialled from a customer.', panel: 'contactcentre' },
      await this.row(council, `SELECT provider, is_enabled FROM property.cc_config WHERE id=1`), (r) => {
        if (!r || !r.provider || r.provider === 'none') return ['not_set_up', 'No contact centre platform has been chosen.'];
        const nm = ({ nice_cxone: 'NICE CXone', genesys_cloud: 'Genesys Cloud', teams_phone: 'Microsoft Teams Phone', replay: 'Replay (testing)' } as Record<string, string>)[r.provider] || r.provider;
        return r.is_enabled ? ['on', `Connected to ${nm}.`] : ['off', `${nm} is set up but not connected.`];
      });

    /* ---- Maps and addresses ------------------------------------------------ */
    add({ key: 'maps', name: 'Maps and GIS', group: 'Maps and addresses', purpose: 'The map on property, request and asset screens, and the council GIS address service. Choose the default map here: Google Maps or OpenStreetMap.', panel: 'maps', open: { nav: 'gis', label: 'Open Maps and GIS settings' } },
      council0, (r) => {
        const g = r?.gis || {}; const m = r?.maps || {};
        const map = m.provider === 'google' && String(m.googleApiKey || '').trim() ? 'Google Maps' : m.provider === 'google' ? 'OpenStreetMap (Google is chosen but has no key)' : 'OpenStreetMap';
        const parts = [`maps from ${map}`, g.enabled ? `live GIS (${g.provider})` : 'addresses from the street register'];
        return ['on', `Using ${parts.join(' and ')}.`];
      });
    add({ key: 'auspost', name: 'Australia Post address checks', group: 'Maps and addresses', purpose: 'Checks a postal address as it is typed, and the barcode on printed notices.', open: { nav: 'gis', label: 'Open Maps and GIS settings' } },
      council0, (r) => {
        const a = r?.auspost || {};
        if (!a.provider || a.provider === 'none') return ['not_set_up', 'No address service has been chosen.'];
        return a.enabled ? ['on', `Checking addresses through ${a.provider}.`] : ['off', 'Set up, but switched off.'];
      });

    /* ---- Payments ----------------------------------------------------------- */
    add({ key: 'gateways', name: 'Payment gateways', group: 'Payments', purpose: 'Card payments online and in the resident app (for example BPoint), and BPAY.', open: { nav: 'paygateways', label: 'Open Payment Gateways' } },
      await this.row(council, `SELECT count(*) FILTER (WHERE is_active)::int AS active, max(name) FILTER (WHERE is_default AND is_active) AS def FROM property.payment_gateway`), (r) =>
        Number(r?.active) > 0 ? ['on', `${r.active} active${r.def ? `, ${r.def} is the default` : ''}.`] : ['not_set_up', 'No gateway is active.']);
    add({ key: 'embed', name: 'Payment form on the council website', group: 'Payments', purpose: 'A secure payment form the council\'s own website shows, so a resident can pay there without signing in.', open: { nav: 'paygateways', label: 'Open Payment Gateways' } },
      await this.row(council, `SELECT enabled, coalesce(array_length(allowed_origins, 1), 0) AS sites, (api_key IS NOT NULL) AS has_key FROM property.payment_embed_config WHERE id=1`), (r) => {
        if (!r || !r.has_key) return ['not_set_up', 'No website has been given a key yet.'];
        return r.enabled ? ['on', `Allowed on ${r.sites} website${Number(r.sites) === 1 ? '' : 's'}.`] : ['off', 'Set up, but switched off.'];
      });
    add({ key: 'ticketing', name: 'Ticketing: wallet passes and other platforms', group: 'Payments', purpose: 'Tickets added to Apple and Google Wallet, and events sold on another platform (Humanitix, TryBooking and the like) brought in.', panel: 'ticketing' },
      await this.row(council, `SELECT (apple_certificate IS NOT NULL AND apple_pass_type_id IS NOT NULL) AS apple, (google_service_account IS NOT NULL AND google_issuer_id IS NOT NULL) AS google, external_platform FROM property.ticketing_settings WHERE id=1`), (r) => {
        const on = [r?.apple ? 'Apple Wallet' : '', r?.google ? 'Google Wallet' : '', r?.external_platform ? String(r.external_platform) : ''].filter(Boolean);
        return on.length ? ['on', `Set up: ${on.join(', ')}.`] : ['not_set_up', 'No wallet or other ticketing platform is set up.'];
      });
    add({ key: 'eftpos', name: 'EFTPOS terminals (Linkly)', group: 'Payments', purpose: 'Card payments on the counter PIN pad from the cashier screen.', panel: 'eftpos' },
      await this.row(council, `SELECT enabled, environment FROM property.eftpos_settings LIMIT 1`), (r) =>
        r?.enabled ? ['on', `Switched on (${r.environment || 'sandbox'}).`] : ['off', 'Switched off.']);
    add({ key: 'payble', name: 'Payble settlements', group: 'Payments', purpose: 'Rates instalments collected by Payble, received and applied automatically.', panel: 'payble' },
      await this.row(council, `SELECT enabled FROM property.payble_config LIMIT 1`), (r) =>
        r?.enabled ? ['on', 'Receiving settlements.'] : ['off', 'Switched off.']);

    /* Build 39 (Changes for Claude version 9): Bing Mail, EftSure and Credit Sense. */
    const vendor = (code: string) => this.row(council, `SELECT enabled, (api_key IS NOT NULL AND api_key <> '') AS has_key, last_test_ok, settings->>'account' AS account FROM property.vendor_integration WHERE code='${code}'`);
    const judgeVendor = (what: string) => (r: any): [IntegrationStatus, string] => !r?.has_key ? ['not_set_up', 'No API key entered.']
      : !r.enabled ? ['off', 'A key is saved, but it is switched off.']
      : r.last_test_ok === false ? ['off', 'Switched on, but the last connection test failed.'] : ['on', what];
    add({ key: 'bingmail', name: 'Bing Mail', group: 'Messaging', purpose: 'Letters and notices sent to Bing to print and post, addresses checked, and returned mail and email failovers brought back.', panel: 'bingmail' },
      await vendor('bingmail'), judgeVendor('Sending through Bing Mail.'));
    add({ key: 'eftsure', name: 'EftSure', group: 'Payments', purpose: 'Checks a supplier\'s bank account against its ABN and business name before it is paid.', panel: 'eftsure' },
      await vendor('eftsure'), judgeVendor('Verifying supplier bank accounts.'));
    add({ key: 'creditsense', name: 'Credit Sense', group: 'Payments', purpose: 'Verifies a resident\'s bank account for a direct debit, or a supplier\'s bank details, through their own bank.', panel: 'creditsense' },
      await vendor('creditsense'), judgeVendor('Verifying bank accounts.'));

    /* ---- Records ------------------------------------------------------------ */
    add({ key: 'cm', name: 'Content Manager (live)', group: 'Records', purpose: 'Files records straight into OpenText Content Manager through its Service API.', panel: 'cm' },
      await this.row(council, `SELECT enabled, last_test_ok, last_test_at FROM platform.cm_connector_config LIMIT 1`), (r) => {
        if (!r?.enabled) return ['off', 'Switched off; records go to the EDRMS drop folder instead.'];
        return [r.last_test_ok === false ? 'off' : 'on', r.last_test_ok === false ? 'Switched on, but the last connection test failed.' : 'Switched on.'];
      });
    add({ key: 'edrms', name: 'EDRMS drop folder', group: 'Records', purpose: 'Records written to a folder your EDRMS picks up, with the record number returned.', open: { nav: 'edrmsdrop', label: 'Open EDRMS Drop Folder' } },
      await this.row(council, `SELECT enabled FROM platform.edrms_drop_config LIMIT 1`), (r) =>
        r?.enabled ? ['on', 'Switched on.'] : ['off', 'Switched off.']);

    /* ---- Identity ------------------------------------------------------------ */
    add({ key: 'sso', name: 'Staff single sign-on', group: 'Identity', purpose: 'Officers sign in with their council account (Microsoft Entra ID or another OpenID or SAML provider).', panel: 'sso' },
      await this.row(council, `SELECT (SELECT enabled FROM platform.sso_config LIMIT 1) AS oidc, (SELECT provider_name FROM platform.sso_config LIMIT 1) AS oname, (SELECT enabled FROM platform.saml_config LIMIT 1) AS saml`), (r) => {
        if (r?.oidc) return ['on', `OpenID Connect${r.oname ? ` (${r.oname})` : ''} is switched on.`];
        if (r?.saml) return ['on', 'SAML is switched on.'];
        return ['off', 'Officers sign in with a password and two-factor code.'];
      });
    add({ key: 'parkingid', name: 'Identity checks for parking permits', group: 'Identity', purpose: 'Checks a resident\'s identity and address before a residential permit is issued.', panel: 'parkingid' },
      await this.row(council, `SELECT is_active, provider, mode FROM property.parking_identity_config LIMIT 1`), (r) =>
        r?.is_active && r?.provider && r.provider !== 'none' ? ['on', `${r.provider} (${r.mode || 'test'}).`] : ['off', 'Documents are checked by an officer.']);

    /* ---- Government and finance systems -------------------------------------- */
    add({ key: 'planningportal', name: 'NSW Planning Portal', group: 'Government and finance systems', purpose: 'Development applications and certificates lodged on the Planning Portal, brought in automatically.', panel: 'planningportal' },
      await this.row(council, `SELECT enabled, last_sync FROM property.planning_portal_config LIMIT 1`), (r) =>
        r?.enabled ? ['on', r.last_sync ? `Last brought in ${new Date(r.last_sync).toISOString().slice(0, 10)}.` : 'Switched on.'] : ['off', 'Switched off.']);
    add({ key: 'stp', name: 'ATO Single Touch Payroll', group: 'Government and finance systems', purpose: 'Pay events lodged with the ATO through Standard Business Reporting.', panel: 'stp' },
      await this.row(council, `SELECT enabled, environment FROM property.stp_sbr_settings LIMIT 1`), (r) =>
        r?.enabled ? ['on', `Lodging to the ATO (${r.environment || 'test'}).`] : ['off', 'Lodgement is switched off; files are prepared for lodging another way.']);
    /* ML-02 to ML-05 (13b): the connections that send to an agency. Each is off
       until the council enters the address and credential the agency gave it. */
    for (const [code, name, purpose] of [
      ['planning_portal', 'NSW Planning Portal (sending back)', 'Determinations, requests for further information and status updates sent back to the Planning Portal for applications that came from it.'],
      ['fines_referral', 'Fines enforcement referral', 'Overdue penalty notices referred to the enforcement agency (Revenue NSW in NSW), with the agency\'s reference recorded on the notice.'],
      ['pet_registry', 'Pet Registry', 'Registrations, changes of owner and dangerous dog declarations sent to the NSW Pet Registry, with its reference recorded on the animal.'],
      ['transcription', 'Meeting speech to text', 'Meeting recordings sent to an Australian-hosted transcription service, aligned to agenda items and drafted into minutes for an officer to confirm.'],
    ] as const) {
      add({ key: `agency_${code}`, name, group: 'Government and finance systems', purpose, panel: `agency:${code}` },
        await this.row(council, `SELECT enabled, environment, agency, (endpoint IS NOT NULL AND endpoint <> '') AS has_endpoint, (api_key IS NOT NULL AND api_key <> '') AS has_key FROM property.agency_channel WHERE code = '${code}'`), (r) => {
          if (!r || (!r.has_endpoint && !r.has_key)) return ['not_set_up', 'Not set up. Nothing is sent; officers record what they lodged themselves.'];
          if (!r.enabled) return ['off', `Set up for ${r.agency}, but switched off, so nothing is sent.`];
          return r.has_endpoint && r.has_key ? ['on', `Sending to ${r.agency} (${r.environment === 'production' ? 'production' : 'test environment'}).`] : ['not_set_up', 'Switched on, but the address or credential is missing.'];
        });
    }
    /* Build 34 (CRM compliance pack items 20, 21 and 22). */
    add({ key: 'agency_field_service', name: 'Field service or works system', group: 'Government and finance systems', purpose: 'Service requests sent as work orders to the council\'s field service or works system, with status, notes, completion details and photos written back to the request.', panel: 'agency:field_service' },
      await this.row(council, `SELECT enabled, transport, agency, (endpoint IS NOT NULL AND endpoint <> '') AS has_endpoint, (api_key IS NOT NULL AND api_key <> '') AS has_key, (file_folder IS NOT NULL OR sftp_destination IS NOT NULL) AS has_files FROM property.agency_channel WHERE code = 'field_service'`), (r) => {
        if (!r || (!r.has_endpoint && !r.has_key && !r.has_files)) return ['not_set_up', 'Not set up. Officers pass work to the field team themselves.'];
        if (!r.enabled) return ['off', `Set up for ${r.agency}, but switched off, so nothing is sent.`];
        if (r.transport === 'file') return r.has_files ? ['on', `Sending work orders to ${r.agency} as files.`] : ['not_set_up', 'Switched on, but there is nowhere to put the files.'];
        return r.has_endpoint && r.has_key ? ['on', `Sending work orders to ${r.agency}${r.transport === 'platform' ? ' through the integration platform' : ''}.`] : ['not_set_up', 'Switched on, but the address or credential is missing.'];
      });
    add({ key: 'sftp', name: 'SFTP destinations', group: 'Government and finance systems', purpose: 'Scheduled reports and integration files pushed to an SFTP server, signed in with a key kept in the key vault, and every delivery logged.', panel: 'sftp' },
      await this.row(council, `SELECT count(*) FILTER (WHERE is_active)::int AS on_n, count(*)::int AS n FROM property.sftp_destination`), (r) =>
        r?.on_n ? ['on', `${r.on_n} destination${r.on_n === 1 ? '' : 's'} switched on.`] : r?.n ? ['off', 'Destinations are set up but switched off.'] : ['not_set_up', 'No SFTP destination is set up.']);
    add({ key: 'siem', name: 'SIEM forwarding', group: 'AI and the platform', purpose: 'Sign-in, access, permission change, administrator and security events forwarded to the council\'s SIEM (syslog over TLS in CEF, or Microsoft Sentinel).', panel: 'siem' },
      await this.row(council, `SELECT count(*) FILTER (WHERE is_active)::int AS on_n, count(*) FILTER (WHERE is_active AND last_error IS NOT NULL)::int AS bad FROM platform.siem_destination`), (r) =>
        r?.bad ? ['on', `Forwarding, but ${r.bad} destination${r.bad === 1 ? ' is' : 's are'} failing. See System Health.`] : r?.on_n ? ['on', `Forwarding to ${r.on_n} destination${r.on_n === 1 ? '' : 's'}.`] : ['not_set_up', 'No SIEM destination is set up.']);
    add({ key: 'payroll', name: 'External payroll', group: 'Government and finance systems', purpose: 'Pay calculated in another payroll system, with timesheets sent out and results brought back.', open: { nav: 'people', tab: 'payroll', label: 'Open in People & Payroll' } },
      await this.row(council, `SELECT external_payroll, external_system FROM property.payroll_settings LIMIT 1`), (r) =>
        r?.external_payroll ? ['on', `Pay is calculated in ${r.external_system || 'an external payroll'}.`] : ['off', 'Pay is calculated in this system.']);
    add({ key: 't1', name: 'TechnologyOne', group: 'Government and finance systems', purpose: 'Developer contributions receipts, properties, applications and journals exchanged with TechnologyOne.', open: { nav: 'technologyone', label: 'Open TechnologyOne' } },
      await this.row(council, `SELECT interface_style, api_base_url FROM property.contribution_t1_settings LIMIT 1`), (r) =>
        r?.interface_style === 'api' && r?.api_base_url ? ['on', 'Exchanging through the TechnologyOne API.'] : r ? ['on', 'Exchanging by file.'] : ['not_set_up', 'Not set up.']);
    add({ key: 'abr', name: 'ABN Lookup (Australian Business Register)', group: 'Government and finance systems', purpose: 'Checks an ABN entered on a customer and fills in the business and entity names from the register, or finds the ABN from a name.', panel: 'abr' },
      await this.row(council, `SELECT is_active, (guid IS NOT NULL AND guid <> '') AS has_guid FROM property.abr_config LIMIT 1`), (r) =>
        r?.is_active && r?.has_guid ? ['on', 'Looking ABNs up on the register.'] : r?.has_guid ? ['off', 'A GUID is saved, but the lookup is switched off. ABNs are still checked for a valid number.'] : ['not_set_up', 'No GUID entered. ABNs are still checked for a valid number.']);
    add({ key: 'fuel', name: 'Fuel feed', group: 'Government and finance systems', purpose: 'Fuel issued at the depot bowser brought into stores and plant automatically.', panel: 'fuel' },
      await this.row(council, `SELECT enabled, source_system FROM property.fuel_feed_settings LIMIT 1`), (r) =>
        r?.enabled ? ['on', `Receiving from ${r.source_system || 'the fuel system'}.`] : ['off', 'Switched off.']);

    /* ---- AI and the platform --------------------------------------------------- */
    add({ key: 'ai', name: 'AI intake', group: 'AI and the platform', purpose: 'Works out the request type, location and answers from what a resident or officer writes.', panel: 'ai' },
      await this.row(council, `SELECT enabled, provider, model FROM property.sr_ai_config LIMIT 1`), (r) =>
        r?.enabled && r?.provider && r.provider !== 'none' ? ['on', `${r.provider}${r.model ? ` (${r.model})` : ''}.`] : ['off', 'Using the built-in matching only.']);
    add({ key: 'api', name: 'API clients and webhooks', group: 'AI and the platform', purpose: 'Other council systems reading and writing through the API, and being told when records change.', open: { nav: 'integration', label: 'Open API clients and webhooks' } },
      await this.row(council, `SELECT (SELECT count(*) FROM platform.integration_client WHERE revoked_at IS NULL)::int AS clients, (SELECT count(*) FROM property.webhook_subscription WHERE COALESCE(is_active, true))::int AS hooks`), (r) =>
        Number(r?.clients) + Number(r?.hooks) > 0 ? ['on', `${r.clients} client${Number(r.clients) === 1 ? '' : 's'}, ${r.hooks} webhook${Number(r.hooks) === 1 ? '' : 's'}.`] : ['off', 'No other system is connected.']);
    return out;
  }
}
