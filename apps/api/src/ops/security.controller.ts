import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { TenantService } from '../database/tenant.service';
import { SecuritySettingsService } from '../storage/security-settings.service';
import { MalwareScanService } from '../storage/malware-scan.service';

/* =============================================================================
 * Administration, Security settings (build 34, CRM compliance pack items 24,
 * 25, 26 and 27): the classification label and colour (council wide and by
 * module), malware scanning of uploads, and the row limit for exports without
 * approval. The band itself is read by every signed-in officer's screen.
 * ===========================================================================*/
@Controller('api/security')
export class SecurityController {
  constructor(private readonly settings: SecuritySettingsService, private readonly tenant: TenantService) {}

  /** What the band on every staff screen shows. Signed in; no module permission. */
  @Get('classification') classification(@Council() c: string) { return this.settings.band(c); }

  @RequirePermission('admin.config') @Get('settings')
  async get(@Council() c: string) {
    const s = await this.settings.get(c);
    const events = await this.tenant.query(c,
      `SELECT e.id, e.kind, e.file_name AS "fileName", e.signature, e.source, e.detail, e.at, u.display_name AS "userName"
         FROM platform.malware_event e LEFT JOIN platform.app_user u ON u.id=e.user_id ORDER BY e.at DESC LIMIT 50`).catch(() => []);
    return { settings: s, events };
  }

  @RequirePermission('admin.config') @Post('settings') @HttpCode(200)
  save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.settings.save(c, u || null, b || {}); }

  /** Is the scanner answering, and does it find the standard test file? */
  @RequirePermission('admin.config') @Post('scanner/test') @HttpCode(200)
  async testScanner(@Council() c: string, @Body() b: any) {
    const s = await this.settings.get(c);
    const host = String(b?.scanHost || s.scanHost || '').trim();
    const port = Number(b?.scanPort || s.scanPort || 3310);
    if (!host) return { ok: false, message: 'Enter the scanner host first.' };
    const alive = await MalwareScanService.ping(host, port);
    if (!alive) return { ok: false, message: `The scanner at ${host}:${port} did not answer.` };
    /* The EICAR test string: harmless, and every scanner reports it. */
    const eicar = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'latin1');
    try {
      const v = await MalwareScanService.scanBuffer(host, port, eicar);
      return v.clean
        ? { ok: false, message: 'The scanner answered but did not recognise the standard test file. Check that its signatures are up to date.' }
        : { ok: true, message: `The scanner is answering and found the standard test file (${v.signature}).` };
    } catch (e: any) { return { ok: false, message: String(e?.message || e) }; }
  }
}
