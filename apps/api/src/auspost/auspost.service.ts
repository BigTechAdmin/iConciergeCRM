import { Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { encodeCustomerBarcode } from './barcode';
import { assertConfiguredUrl } from '../common/http-client';

export type AuspostConfig = { enabled: boolean; provider: string; apiUrl: string; apiKey: string };
const DEFAULT_CFG: AuspostConfig = { enabled: false, provider: 'none', apiUrl: '', apiKey: '' };

export type ValidationResult = {
  status: 'valid' | 'invalid' | 'unconfigured';
  provider: string;
  dpid?: string;
  canonical?: string;      // the address as Australia Post matched it
  barcode?: string;        // 4-state bar string
  fcc?: string;
  error?: string;
  note?: string;
};

/**
 * Australia Post address validation for customer postal addresses.
 *
 * Built "ready to connect": the AMAS-certified data source (Australia Post's own
 * API, or a certified provider such as DataTools / Melissa) is configured per
 * council in settings.auspost. With nothing configured we return "unconfigured"
 * rather than inventing a DPID — real DPIDs only come from a certified match
 * against Australia Post's Postal Address File (PAF).
 *
 * When a provider IS configured we POST the address to its apiUrl and expect a
 * JSON body carrying a `dpid` (and optionally a canonical `address`). The DPID is
 * then turned into a 4-State Customer Barcode locally (barcode.ts).
 */
@Injectable()
export class AuspostService {
  constructor(private readonly tenant: TenantService) {}

  async getConfig(council: string): Promise<AuspostConfig> {
    const rows = await this.tenant.query(council, `SELECT settings->'auspost' AS a FROM platform.council LIMIT 1`);
    return { ...DEFAULT_CFG, ...(rows[0]?.a || {}) };
  }

  async updateConfig(council: string, body: Partial<AuspostConfig>): Promise<AuspostConfig> {
    const patch: any = {};
    if (body.enabled !== undefined) patch.enabled = !!body.enabled;
    if (body.provider !== undefined) patch.provider = String(body.provider || 'none');
    if (body.apiUrl !== undefined) {
      patch.apiUrl = String(body.apiUrl || '').trim();
      /* The council's AusPost key is sent to this address in two headers, and
         `property.edit` was all it took to set it. https only. */
      if (patch.apiUrl) await assertConfiguredUrl(patch.apiUrl, 'address validation service', { requireHttps: true, when: 'saving' });
    }
    if (body.apiKey !== undefined) patch.apiKey = String(body.apiKey || '').trim();
    await this.tenant.query(council,
      `UPDATE platform.council
          SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{auspost}',
                COALESCE(settings->'auspost','{}'::jsonb) || $1::jsonb, true)`,
      [JSON.stringify(patch)]);
    return this.getConfig(council);
  }

  /** Validate a free-text postal address against the configured provider. */
  async validateAddress(council: string, address: string): Promise<ValidationResult> {
    const cfg = await this.getConfig(council);
    if (!cfg.enabled || cfg.provider === 'none' || !cfg.apiUrl) {
      return { status: 'unconfigured', provider: 'none', note: 'Australia Post validation isn’t connected yet. Add a certified provider under Administration → Integrations → Maps, GIS, SMS & Microsoft 365 → Australia Post.' };
    }
    if (!address.trim()) return { status: 'invalid', provider: cfg.provider, error: 'No postal address to validate.' };
    try {
      const matched = await this.callProvider(cfg, address);
      if (!matched?.dpid) return { status: 'invalid', provider: cfg.provider, canonical: matched?.address, error: 'No delivery point matched this address.' };
      const dpid = String(matched.dpid).replace(/\D/g, '');
      const { bars, fcc } = encodeCustomerBarcode(dpid);
      return { status: 'valid', provider: cfg.provider, dpid, canonical: matched.address || address, barcode: bars, fcc };
    } catch (e: any) {
      return { status: 'invalid', provider: cfg.provider, error: String(e?.message || e) };
    }
  }

  /** Validate a customer's stored postal address and persist the result. */
  async validateCustomerPostal(council: string, userId: string | null, customerId: string): Promise<ValidationResult> {
    const rows = await this.tenant.query(council,
      `SELECT postal_line1, postal_line2, postal_suburb, postal_state, postal_postcode
         FROM property.customer WHERE id=$1`, [customerId]);
    if (!rows.length) throw new NotFoundException('Customer not found');
    const p = rows[0];
    const address = [p.postal_line1, p.postal_line2, p.postal_suburb, p.postal_state, p.postal_postcode].filter(Boolean).join(', ');
    if (!address) return { status: 'invalid', provider: 'none', error: 'This customer has no postal address to validate.' };

    const result = await this.validateAddress(council, address);
    // Persist only definitive outcomes (valid/invalid); leave "unconfigured" as-is.
    if (result.status === 'valid' || result.status === 'invalid') {
      await this.tenant.withUser(council, userId, async (c) => {
        await c.query(
          `UPDATE property.customer
              SET postal_dpid=$2, postal_address_status=$3, postal_validated_at=now(),
                  postal_barcode=$4, postal_barcode_fcc=$5, updated_by=$6
            WHERE id=$1`,
          [customerId, result.dpid || null, result.status, result.barcode || null, result.fcc || null, userId]);
      });
    }
    return result;
  }

  /** POST the address to the configured provider and normalise the response. */
  private async callProvider(cfg: AuspostConfig, address: string): Promise<{ dpid?: string; address?: string }> {
    // Beside the key, for the same reason as every other one of these four.
    await assertConfiguredUrl(cfg.apiUrl, 'address validation service', { requireHttps: true });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(cfg.apiUrl, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}`, 'AUTH-KEY': cfg.apiKey } : {}) },
        body: JSON.stringify({ address }),
      });
      if (!res.ok) throw new Error(`Provider responded ${res.status}`);
      const j: any = await res.json();
      // Accept a few common shapes: {dpid,address} | {result:{dpid}} | {matches:[{dpid,address}]}
      const m = j?.matches?.[0] || j?.result || j;
      return { dpid: m?.dpid ?? m?.DPID ?? m?.deliveryPointId, address: m?.address ?? m?.formattedAddress ?? m?.canonical };
    } finally { clearTimeout(timer); }
  }
}
