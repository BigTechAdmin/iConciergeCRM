import { SECRET_SLOTS } from './secret-store';
import type { SecretRef } from './secret-vault';

/* =============================================================================
 * CREDENTIALS ADDED IN BUILD 34, SEALED LIKE EVERY OTHER.
 *
 *   property.sftp_destination.private_key   the key an SFTP push signs in with
 *   platform.siem_destination.client_secret the Sentinel app registration secret
 *   property.agency_channel.inbound_secret  what a field service system signs
 *                                           its status updates with
 * Each is keyed by the row's code, never sent to a browser, and registered with
 * the secrets health report and key rotation (identity/secret-store.ts), the
 * same way the social channel credentials are.
 * ========================================================================== */
type Slot = { key: string; label: string; table: string; column: string };
const SLOTS: Slot[] = [
  { key: 'sftp.private_key', label: 'SFTP private key', table: 'property.sftp_destination', column: 'private_key' },
  { key: 'siem.client_secret', label: 'SIEM client secret', table: 'platform.siem_destination', column: 'client_secret' },
  { key: 'exchange.inbound_secret', label: 'Field service signing secret', table: 'property.agency_channel', column: 'inbound_secret' },
];
for (const s of SLOTS) {
  if (SECRET_SLOTS.some((x) => x.key === s.key)) continue;
  SECRET_SLOTS.push({
    key: s.key, label: s.label, table: s.table, column: s.column,
    async select(c) {
      const r = await c.query(`SELECT code AS "rowKey", ${s.column} AS value FROM ${s.table} WHERE ${s.column} IS NOT NULL AND ${s.column} <> ''`);
      return r.rows;
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE ${s.table} SET ${s.column} = $2 WHERE code = $1`, [rowKey, value]);
    },
  });
}

export const SFTP_KEY = (council: string, code: string): SecretRef => ({ council, table: 'property.sftp_destination', column: 'private_key', rowKey: code });
export const SIEM_SECRET = (council: string, code: string): SecretRef => ({ council, table: 'platform.siem_destination', column: 'client_secret', rowKey: code });
export const INBOUND_SECRET = (council: string, code: string): SecretRef => ({ council, table: 'property.agency_channel', column: 'inbound_secret', rowKey: code });
