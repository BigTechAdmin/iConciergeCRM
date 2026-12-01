import { SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';

/* The SIP2 password or REST key used to check library members (build 43), sealed
   and reported like every other credential. */

const TABLE = 'property.library_settings';
const COLUMN = 'secret';
const SLOT_KEY = 'library.secret';

export const LIBRARY_SECRET = (council: string): SecretRef => ({ council, table: TABLE, column: COLUMN, rowKey: '1' });

if (!SECRET_SLOTS.some((s) => s.key === SLOT_KEY)) {
  SECRET_SLOTS.push({
    key: SLOT_KEY,
    label: 'Library management system SIP2 password or REST key',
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
