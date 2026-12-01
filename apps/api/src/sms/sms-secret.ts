import { SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';

/* The SMS provider's key (migration 0352), sealed and reported like every other
   credential. Whoever holds it can send texts in the council's name and at its
   cost. */
const TABLE = 'property.messaging_settings';
const COLUMN = 'sms_api_key';
const SLOT_KEY = 'sms.providerKey';

export const SMS_PROVIDER_KEY = (council: string): SecretRef => ({ council, table: TABLE, column: COLUMN, rowKey: '1' });

if (!SECRET_SLOTS.some((s) => s.key === SLOT_KEY)) {
  SECRET_SLOTS.push({
    key: SLOT_KEY,
    label: 'SMS provider key',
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
