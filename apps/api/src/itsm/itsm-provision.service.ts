import { BadRequestException, ForbiddenException, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { EmailService } from '../email/email.service';
import { hasPermission } from '../auth/auth.decorators';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
import { secrets } from '../identity/secret-store';
import { ITSM_SCCM_SECRET } from './itsm-secret';
import { Actor, UUID } from './itsm.shared';

/* =============================================================================
 * IT SERVICE MANAGEMENT: software installation (build 41; ITSM-03)
 *
 * When an approved software request is fulfilled, the requester's device is
 * added to the software's deployment, and the installation is followed until it
 * reports installed or failed:
 *
 *   Microsoft Configuration Manager (SCCM), through its AdminService REST API on
 *   the council's SMS Provider: the device's ResourceID is looked up in
 *   SMS_R_System by name, then a direct membership rule is added to the
 *   software's collection (SMS_Collection.AddMembershipRule). Status is read
 *   from SMS_AppDeploymentAssetDetails for that machine and application.
 *
 *   Microsoft Intune, through Microsoft Graph with the council's own app
 *   registration (the one its email and Microsoft 365 integration use): the
 *   device's Entra directory object is added to the group the app is assigned to
 *   as required. Status is read from the app's device install statuses (Graph
 *   beta, the only place Intune publishes it).
 *
 * The council chooses manual, SCCM or Intune in the IT settings. Manual is the
 * default and needs nothing: IT gets a task. A connector that fails is retried
 * with backing off (5, 15, 60, 240 minutes) and then falls back to a manual task,
 * so nothing is lost. Outside production nothing leaves the machine (the
 * outbound gate), and the screen says which mode is in use.
 * ===========================================================================*/

const BACKOFF = [5, 15, 60, 240];

@Injectable()
export class ItsmProvisionService implements OnModuleInit {
  private readonly log = new Logger('ItsmProvision');
  constructor(
    private readonly tenant: TenantService,
    @Optional() private readonly maintenance?: MaintenanceService,
    @Optional() private readonly email?: EmailService,
  ) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('itsm.provision', async (council) => { await this.run(council); });
  }

  private async settings(council: string) {
    return (await this.tenant.query<any>(council, `SELECT provisioning_mode, sccm_base_url, sccm_auth, sccm_username, sccm_secret FROM property.itsm_settings WHERE id=1`))[0] || { provisioning_mode: 'manual' };
  }

  /** Everything due: queued (or due a retry) and in flight (asking for status). */
  async run(council: string, only?: string) {
    const due = await this.tenant.query<any>(council,
      `SELECT p.*, s.name AS software, s.sccm_collection_id, s.sccm_app_name, s.intune_app_id, s.intune_group_id,
              d.device_name, d.name AS device, d.entra_device_id, r.reference, r.group_id, r.requester_user_id
         FROM property.itsm_provision p JOIN property.itsm_software s ON s.id=p.software_id
         JOIN property.itsm_record r ON r.id=p.record_id LEFT JOIN property.itsm_ci d ON d.id=p.device_ci_id
        WHERE p.target IN ('sccm','intune') AND p.status IN ('queued','sent','installing') AND COALESCE(p.next_try_at, now()) <= now()
          AND ($1::uuid IS NULL OR p.id=$1::uuid) AND r.approval_state IS DISTINCT FROM 'pending' ORDER BY p.created_at LIMIT 50`, [only || null]).catch(() => [] as any[]);
    const out = { sent: 0, installed: 0, failed: 0, waiting: 0, withheld: 0 };
    for (const p of due) {
      const gate = await outboundGateFor(council, 'itsm-provision', p.target);
      if (!gate.allowed) {
        await recordWithheld(council, gate, { target: p.target, summary: `install ${p.software} on ${p.device || 'a device'} for ${p.reference}` });
        await this.note(council, p, 'queued', `Not sent: ${gate.reason}`, 60, false);
        out.withheld++;
        continue;
      }
      try {
        const r = p.target === 'sccm' ? await this.sccm(council, p) : await this.intune(council, p);
        if (r.state === 'installed') { await this.finish(council, p, 'installed', r.note, r.ref); out.installed++; }
        else if (r.state === 'failed') { await this.finish(council, p, 'failed', r.note, r.ref); out.failed++; }
        else { await this.note(council, p, r.state, r.note, r.state === 'sent' ? 5 : 15, false, r.ref); out[r.state === 'sent' ? 'sent' : 'waiting']++; }
      } catch (e: any) {
        const msg = String(e?.response?.message || e?.message || e).slice(0, 500);
        const attempts = Number(p.attempts) + 1;
        if (attempts > BACKOFF.length) { await this.finish(council, p, 'failed', `${msg}. Tried ${attempts} times; handed to IT as a manual installation.`); out.failed++; }
        else { await this.note(council, p, p.status, msg, BACKOFF[attempts - 1], true); out.waiting++; }
      }
    }
    return out;
  }

  private async note(council: string, p: any, status: string, message: string | null, retryMins: number, failedAttempt: boolean, ref?: string | null) {
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.itsm_provision SET status=$2, last_error=$3, next_try_at=now() + make_interval(mins => $4::int), attempts=attempts + $5::int,
                       external_ref=COALESCE($6, external_ref), updated_at=now() WHERE id=$1`, [p.id, status, failedAttempt ? message : null, retryMins, failedAttempt ? 1 : 0, ref || null]);
      if (status !== p.status || failedAttempt) {
        await c.query(`INSERT INTO property.itsm_history (record_id, kind, note) VALUES ($1,'provisioning',$2)`,
          [p.record_id, `${p.software}: ${failedAttempt ? `attempt ${Number(p.attempts) + 1} failed (${message}); trying again in ${retryMins} minutes` : message || status}`.slice(0, 2000)]);
      }
    });
  }

  /** Installed: tick the installation; failed: fall back to a manual task for IT. */
  private async finish(council: string, p: any, state: 'installed' | 'failed', message: string | null, ref?: string | null) {
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.itsm_provision SET status=$2, last_error=$3, external_ref=COALESCE($4, external_ref), next_try_at=now(), updated_at=now() WHERE id=$1`,
        [p.id, state === 'installed' ? 'installed' : 'failed', state === 'failed' ? message : null, ref || null]);
      await c.query(`INSERT INTO property.itsm_history (record_id, kind, note) VALUES ($1,'provisioning',$2)`,
        [p.record_id, `${p.software} ${state === 'installed' ? `installed on ${p.device || 'the device'}` : `could not be installed automatically: ${message}`}`.slice(0, 2000)]);
      if (state === 'failed') {
        await c.query(`INSERT INTO property.itsm_task (record_id, title, group_id, stage, status) VALUES ($1,$2,$3,1,'open')`,
          [p.record_id, `Install ${p.software} on ${p.device || 'the requester\'s device'} by hand (the automatic installation failed)`.slice(0, 200), p.group_id]);
      }
      // Installed on the device: record it in the CMDB against the licence, so licence counts stay true.
      if (state === 'installed' && p.device_ci_id) {
        const lic = (await c.query(`SELECT licence_ci_id FROM property.itsm_software WHERE id=$1`, [p.software_id])).rows[0]?.licence_ci_id;
        if (lic) {
          await c.query(`INSERT INTO property.itsm_ci_relation (from_ci_id, to_ci_id, kind) VALUES ($1,$2,'installed_on') ON CONFLICT DO NOTHING`, [lic, p.device_ci_id]).catch(() => undefined);
        }
      }
    });
  }

  // ---------------------------------------------------------------------------
  //  SCCM AdminService
  // ---------------------------------------------------------------------------
  private async sccmFetch(council: string, s: any, method: string, path: string, body?: any) {
    const base = String(s.sccm_base_url || '').replace(/\/+$/, '');
    if (!base) throw new BadRequestException('The Configuration Manager SMS Provider address is not set.');
    await assertConfiguredUrl(base, 'Configuration Manager SMS Provider', { requireHttps: true, when: 'saving' });
    await secrets.ensureMigrated(this.tenant, council).catch(() => 'legacy' as const);
    const secret = await secrets.readOrNull(this.tenant, council, ITSM_SCCM_SECRET(council), s.sccm_secret);
    if (!secret) throw new BadRequestException('The Configuration Manager password or token is not set.');
    const auth = s.sccm_auth === 'bearer' ? `Bearer ${secret}` : `Basic ${Buffer.from(`${s.sccm_username || ''}:${secret}`).toString('base64')}`;
    const res = await fetchWithTimeout(`${base}${path}`, { method, headers: { Authorization: auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, timeoutMs: 20000 } as any);
    const t = await res.text().catch(() => '');
    let json: any = null; try { json = t ? JSON.parse(t) : null; } catch { json = null; }
    if (res.status === 401 || res.status === 403) throw new Error(`Configuration Manager refused the sign in (${res.status})`);
    if (res.status >= 300) throw new Error(`Configuration Manager answered ${res.status}${json?.error?.message ? `: ${String(json.error.message).slice(0, 200)}` : ''}`);
    return { status: res.status, json };
  }

  private async sccm(council: string, p: any): Promise<{ state: 'sent' | 'installing' | 'installed' | 'failed'; note: string; ref?: string | null }> {
    const s = await this.settings(council);
    if (!p.sccm_collection_id) throw new Error(`${p.software} has no Configuration Manager collection set`);
    const name = p.device_name || p.device;
    if (!name) throw new Error('The device has no device name to find it by in Configuration Manager');
    if (p.status === 'queued') {
      const q = await this.sccmFetch(council, s, 'GET', `/AdminService/wmi/SMS_R_System?$filter=${encodeURIComponent(`Name eq '${String(name).replace(/'/g, "''")}'`)}`);
      const resId = q.json?.value?.[0]?.ResourceId;
      if (!resId) return { state: 'failed', note: `Configuration Manager has no device called ${name}` };
      const add = await this.sccmFetch(council, s, 'POST', `/AdminService/wmi/SMS_Collection('${encodeURIComponent(p.sccm_collection_id)}')/AdminService.AddMembershipRule`, {
        collectionRule: { '@odata.type': '#AdminService.SMS_CollectionRuleDirect', ResourceClassName: 'SMS_R_System', ResourceID: resId, RuleName: `${name} (${p.reference})` },
      });
      if (add.status >= 300) throw new Error(`Configuration Manager answered ${add.status} adding ${name} to the collection`);
      return { state: 'sent', note: `${name} added to collection ${p.sccm_collection_id} in Configuration Manager`, ref: String(resId) };
    }
    if (!p.sccm_app_name) return { state: 'installing', note: 'Waiting for Configuration Manager (no application name set to read the status)' };
    const st = await this.sccmFetch(council, s, 'GET', `/AdminService/wmi/SMS_AppDeploymentAssetDetails?$filter=${encodeURIComponent(`MachineName eq '${String(name).replace(/'/g, "''")}' and AppName eq '${String(p.sccm_app_name).replace(/'/g, "''")}'`)}`);
    const row = st.json?.value?.[0];
    // AppStatusType: 1 success, 2 in progress, 3 requirements not met, 4 unknown, 5 error.
    const code = Number(row?.AppStatusType);
    if (code === 1) return { state: 'installed', note: 'Configuration Manager reports it installed' };
    if (code === 5) return { state: 'failed', note: `Configuration Manager reports an error${row?.ErrorCode ? ` (${row.ErrorCode})` : ''}` };
    if (code === 3) return { state: 'failed', note: 'Configuration Manager reports the device does not meet the application\'s requirements' };
    return { state: 'installing', note: 'Configuration Manager is installing it' };
  }

  // ---------------------------------------------------------------------------
  //  Intune through Microsoft Graph
  // ---------------------------------------------------------------------------
  private async intune(council: string, p: any): Promise<{ state: 'sent' | 'installing' | 'installed' | 'failed'; note: string; ref?: string | null }> {
    if (!this.email) throw new Error('Microsoft Graph is not available');
    if (!p.intune_group_id || !p.intune_app_id) throw new Error(`${p.software} has no Intune app and group set`);
    if (!p.entra_device_id) throw new Error('The device has no Entra device ID (import it from Intune to fill it in)');
    if (p.status === 'queued') {
      const d = await this.email.graphFetch(council, 'GET', `/devices?$filter=${encodeURIComponent(`deviceId eq '${String(p.entra_device_id).replace(/'/g, "''")}'`)}&$select=id,displayName`);
      if (d.status >= 300) throw new Error(`Microsoft Graph answered ${d.status} looking up the device`);
      const obj = d.json?.value?.[0]?.id;
      if (!obj) return { state: 'failed', note: 'Microsoft Entra has no device with that device ID' };
      const add = await this.email.graphFetch(council, 'POST', `/groups/${encodeURIComponent(p.intune_group_id)}/members/$ref`, { '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${obj}` });
      // 400 "already exist" means the device is already in the group: carry on to the status.
      if (add.status >= 300 && !(add.status === 400 && /already exist/i.test(JSON.stringify(add.json || '')))) throw new Error(`Microsoft Graph answered ${add.status} adding the device to the group`);
      return { state: 'sent', note: `${p.device || 'The device'} added to the Intune group for ${p.software}`, ref: obj };
    }
    const st = await this.email.graphFetch(council, 'GET', `/deviceAppManagement/mobileApps/${encodeURIComponent(p.intune_app_id)}/deviceStatuses`, undefined, 'application/json', 'beta');
    if (st.status >= 300) throw new Error(`Microsoft Graph answered ${st.status} reading the install status`);
    const want = String(p.entra_device_id).toLowerCase();
    const row = (st.json?.value || []).find((v: any) => String(v.deviceId || '').toLowerCase() === want || (p.device_name && String(v.deviceName || '').toLowerCase() === String(p.device_name).toLowerCase()));
    const state = String(row?.installState || '');
    if (state === 'installed') return { state: 'installed', note: 'Intune reports it installed' };
    if (state === 'failed' || state === 'uninstallFailed') return { state: 'failed', note: `Intune reports the installation failed${row?.errorCode ? ` (${row.errorCode})` : ''}` };
    if (state === 'notApplicable') return { state: 'failed', note: 'Intune reports the app does not apply to this device' };
    return { state: 'installing', note: 'Intune is installing it' };
  }

  // ---------------------------------------------------------------------------
  //  The screen
  // ---------------------------------------------------------------------------
  async list(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT p.id, p.target, p.status, p.attempts, p.last_error AS "lastError", p.next_try_at AS "nextTryAt", p.external_ref AS "externalRef", p.updated_at AS "updatedAt",
              s.name AS software, d.name AS device, r.id AS "recordId", r.reference, u.display_name AS requester
         FROM property.itsm_provision p JOIN property.itsm_software s ON s.id=p.software_id JOIN property.itsm_record r ON r.id=p.record_id
         LEFT JOIN property.itsm_ci d ON d.id=p.device_ci_id LEFT JOIN platform.app_user u ON u.id=r.requester_user_id
        WHERE ($1::text IS NULL OR p.status=$1) ORDER BY p.updated_at DESC LIMIT 500`, [q.status || null]);
  }

  /** Try one now (an IT administrator), or retry a failed one. */
  async retry(council: string, actor: Actor, id: string) {
    if (!hasPermission(actor.permissions || [], 'itsm.admin') && !hasPermission(actor.permissions || [], 'itsm.edit')) throw new ForbiddenException('Retrying an installation needs the IT edit permission.');
    if (!UUID.test(String(id))) throw new BadRequestException('That installation was not found.');
    const s = await this.settings(council);
    await this.tenant.withUser(council, actor.id, async (c) => {
      const p = (await c.query(`SELECT * FROM property.itsm_provision WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!p) throw new BadRequestException('That installation was not found.');
      if (p.status === 'installed' || p.status === 'cancelled') throw new BadRequestException('That installation is finished.');
      if (s.provisioning_mode === 'manual') throw new BadRequestException('Automatic installation is switched off. Install it by hand and tick the task.');
      await c.query(`UPDATE property.itsm_provision SET target=$2, status=CASE WHEN status IN ('failed','manual') THEN 'queued' ELSE status END, attempts=0, next_try_at=now(), last_error=NULL WHERE id=$1`, [id, s.provisioning_mode]);
      await c.query(`INSERT INTO property.itsm_history (record_id, kind, note, created_by) VALUES ($1,'provisioning','Installation retried',$2)`, [p.record_id, actor.id]);
    });
    return this.run(council, id);
  }

  /** Prove the connection: SCCM answers the AdminService, or Graph gives a token and the app exists. */
  async test(council: string) {
    const s = await this.settings(council);
    if (s.provisioning_mode === 'manual') return { mode: 'manual', ok: true, message: 'Automatic installation is off. IT installs software by hand and ticks the task.' };
    const gate = await outboundGateFor(council, 'itsm-provision', s.provisioning_mode);
    if (!gate.allowed) return { mode: s.provisioning_mode, ok: false, message: gate.reason };
    try {
      if (s.provisioning_mode === 'sccm') {
        const r = await this.sccmFetch(council, s, 'GET', `/AdminService/wmi/SMS_Site`);
        return { mode: 'sccm', ok: r.status < 300, message: r.status < 300 ? `Configuration Manager answered: site ${r.json?.value?.[0]?.SiteCode || 'found'}` : `Configuration Manager answered ${r.status}` };
      }
      const r = await this.email!.graphFetch(council, 'GET', `/deviceAppManagement/mobileApps?$top=1`);
      return { mode: 'intune', ok: r.status < 300, message: r.status < 300 ? 'Microsoft Graph answered and Intune apps can be read' : `Microsoft Graph answered ${r.status}: the app registration needs DeviceManagementApps.Read.All and GroupMember.ReadWrite.All` };
    } catch (e: any) {
      return { mode: s.provisioning_mode, ok: false, message: String(e?.response?.message || e?.message || e).slice(0, 300) };
    }
  }
}
