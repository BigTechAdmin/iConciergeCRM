import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import type { Marking } from '../common/marking';

/* =============================================================================
 * SECURITY SETTINGS (build 34, CRM compliance pack items 24, 25, 26 and 27).
 *
 * One row per council, edited in Administration, Security settings:
 *   - the classification label and colour shown as a band on every staff
 *     screen and printed on every export, with an optional label per module;
 *   - whether uploads are scanned for malware, and where the scanner listens;
 *   - the number of rows above which an export needs approval, and whether an
 *     export of a whole register always does.
 * Every change goes through tenant.withUser, so the audit trigger on
 * platform.security_settings records who changed it and when.
 * ===========================================================================*/
export type SecuritySettings = {
  classificationLabel: string | null;
  classificationColour: string | null;
  classificationModules: Record<string, { label: string; colour: string | null }>;
  scanEnabled: boolean;
  scanHost: string | null;
  scanPort: number;
  exportThreshold: number | null;
  exportFullRegister: boolean;
  updatedAt: string | null;
};
const EMPTY: SecuritySettings = {
  classificationLabel: null, classificationColour: null, classificationModules: {}, scanEnabled: false, scanHost: null, scanPort: 3310,
  exportThreshold: null, exportFullRegister: true, updatedAt: null,
};
const COLOUR = /^#[0-9A-Fa-f]{6}$/;
const MODULE = /^[a-z][a-z0-9_-]{0,39}$/;
const TTL_MS = 15_000;

@Injectable()
export class SecuritySettingsService {
  private readonly cache = new Map<string, { at: number; v: SecuritySettings }>();
  constructor(private readonly tenant: TenantService) {}

  async get(council: string): Promise<SecuritySettings> {
    const hit = this.cache.get(council);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.v;
    const rows = await this.tenant.query<any>(council,
      `SELECT classification_label, classification_colour, classification_modules, scan_enabled, scan_host, scan_port,
              export_threshold, export_full_register, updated_at FROM platform.security_settings WHERE id=1`).catch(() => [] as any[]);
    const r = rows[0];
    const v: SecuritySettings = r ? {
      classificationLabel: r.classification_label || null,
      classificationColour: r.classification_colour || null,
      classificationModules: r.classification_modules && typeof r.classification_modules === 'object' ? r.classification_modules : {},
      scanEnabled: !!r.scan_enabled, scanHost: r.scan_host || null, scanPort: Number(r.scan_port) || 3310,
      exportThreshold: r.export_threshold == null ? null : Number(r.export_threshold),
      exportFullRegister: r.export_full_register !== false,
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
    } : { ...EMPTY };
    this.cache.set(council, { at: Date.now(), v });
    return v;
  }

  forget(council: string) { this.cache.delete(council); }

  /** The marking printed on exports: the council-wide label. */
  async marking(council: string): Promise<Marking | null> {
    const s = await this.get(council);
    return s.classificationLabel ? { label: s.classificationLabel, colour: s.classificationColour } : null;
  }

  /** What every signed-in officer's screen needs to draw the band. */
  async band(council: string) {
    const s = await this.get(council);
    return { label: s.classificationLabel, colour: s.classificationColour, modules: s.classificationModules };
  }

  async save(council: string, user: string | null, b: any): Promise<SecuritySettings> {
    const cur = await this.get(council);
    const has = (k: string) => b && Object.prototype.hasOwnProperty.call(b, k);
    const text = (v: any, max: number) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
    const label = has('classificationLabel') ? text(b.classificationLabel, 80) : cur.classificationLabel;
    let colour = has('classificationColour') ? text(b.classificationColour, 7) : cur.classificationColour;
    if (colour && !COLOUR.test(colour)) throw new BadRequestException('The colour is a six digit colour code, for example #A4262C.');
    if (!label) colour = colour || null;
    let modules = cur.classificationModules;
    if (has('classificationModules')) {
      modules = {};
      const src = b.classificationModules && typeof b.classificationModules === 'object' ? b.classificationModules : {};
      for (const [k, v] of Object.entries<any>(src)) {
        if (!MODULE.test(k)) throw new BadRequestException(`"${k}" is not a module.`);
        const l = text(v?.label, 80);
        if (!l) continue;
        const c = text(v?.colour, 7);
        if (c && !COLOUR.test(c)) throw new BadRequestException(`The colour for ${k} is a six digit colour code.`);
        modules[k] = { label: l, colour: c };
      }
    }
    const scanEnabled = has('scanEnabled') ? !!b.scanEnabled : cur.scanEnabled;
    const scanHost = has('scanHost') ? text(b.scanHost, 200) : cur.scanHost;
    if (scanHost && !/^[A-Za-z0-9.-]+$/.test(scanHost)) throw new BadRequestException('The scanner host is a server name or address, for example localhost.');
    const scanPort = has('scanPort') ? Math.round(Number(b.scanPort)) : cur.scanPort;
    if (!Number.isFinite(scanPort) || scanPort < 1 || scanPort > 65535) throw new BadRequestException('The scanner port is a number between 1 and 65535.');
    if (scanEnabled && !scanHost) throw new BadRequestException('Enter the scanner host before switching scanning on.');
    let threshold = has('exportThreshold') ? (b.exportThreshold === '' || b.exportThreshold == null ? null : Math.round(Number(b.exportThreshold))) : cur.exportThreshold;
    if (threshold != null && (!Number.isFinite(threshold) || threshold < 1)) throw new BadRequestException('The row limit is a whole number of one or more, or blank for no approval.');
    const fullRegister = has('exportFullRegister') ? !!b.exportFullRegister : cur.exportFullRegister;
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO platform.security_settings (id, classification_label, classification_colour, classification_modules, scan_enabled, scan_host, scan_port, export_threshold, export_full_register, updated_by, updated_at)
       VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8,$9,now())
       ON CONFLICT (id) DO UPDATE SET classification_label=$1, classification_colour=$2, classification_modules=$3, scan_enabled=$4, scan_host=$5, scan_port=$6,
         export_threshold=$7, export_full_register=$8, updated_by=$9, updated_at=now()`,
      [label, label ? colour : null, JSON.stringify(modules), scanEnabled, scanHost, scanPort, threshold, fullRegister, user]));
    this.forget(council);
    return this.get(council);
  }
}
