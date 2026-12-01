import { SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';

/* The password or token IT Service Management uses to reach Microsoft
   Configuration Manager's AdminService (build 41), sealed and reported like every
   other credential. Whoever holds it can add devices to software collections. */
const TABLE = 'property.itsm_settings';
const COLUMN = 'sccm_secret';
const SLOT_KEY = 'itsm.sccmSecret';

export const ITSM_SCCM_SECRET = (council: string): SecretRef => ({ council, table: TABLE, column: COLUMN, rowKey: '1' });

if (!SECRET_SLOTS.some((s) => s.key === SLOT_KEY)) {
  SECRET_SLOTS.push({
    key: SLOT_KEY,
    label: 'Configuration Manager (SCCM) AdminService password or token',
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
