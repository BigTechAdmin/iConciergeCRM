import { SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';

/* The key or token the fleet module uses to reach the council's electronic key
   cabinet service (build 43), sealed and reported like every other credential.
   Whoever holds it can authorise a key for a driver. */
const TABLE = 'property.fleet_settings';
const COLUMN = 'key_secret';
const SLOT_KEY = 'fleet.keySecret';

export const FLEET_KEY_SECRET = (council: string): SecretRef => ({ council, table: TABLE, column: COLUMN, rowKey: '1' });

if (!SECRET_SLOTS.some((s) => s.key === SLOT_KEY)) {
  SECRET_SLOTS.push({
    key: SLOT_KEY,
    label: 'Electronic key cabinet service key',
    table: TABLE,
    column: COLUMN,
    async select(c) {
      const r = await c.query(`SELECT id::text AS "rowKey", ${COLUMN} AS value FROM ${TABLE} WHERE id = 1`);
      return r.rows.filter((x: any) => x.value != null && x.value !== '');
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE ${TABLE} SET ${COLUMN} = $2 WHERE id = $1::int`, [Number(rowKey), value]);
    },
  });
}
