import { SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';

/* The access token for a certified signing service, DocuSign or Adobe Acrobat
   Sign (build 45), sealed and reported like every other credential. Whoever
   holds it can send documents for signature in the council's name. */
const TABLE = 'property.sign_settings';
const COLUMN = 'access_token';
const SLOT_KEY = 'signing.accessToken';

export const SIGNING_TOKEN = (council: string): SecretRef => ({ council, table: TABLE, column: COLUMN, rowKey: '1' });

if (!SECRET_SLOTS.some((s) => s.key === SLOT_KEY)) {
  SECRET_SLOTS.push({
    key: SLOT_KEY,
    label: 'Signing service (DocuSign or Adobe Acrobat Sign) access token',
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
