import { SECRET_SLOTS } from './secret-store';
import type { SecretRef } from './secret-vault';

/* The client secret of each additional OpenID Connect identity provider
   (build 45, NF08), one per row, sealed and reported like the original
   provider's. Whoever holds one can complete a sign-in as that provider's app. */
const TABLE = 'platform.identity_provider';
const COLUMN = 'client_secret';
const SLOT_KEY = 'idp.clientSecret';

export const IDP_CLIENT_SECRET = (council: string, id: string): SecretRef => ({ council, table: TABLE, column: COLUMN, rowKey: id });

if (!SECRET_SLOTS.some((s) => s.key === SLOT_KEY)) {
  SECRET_SLOTS.push({
    key: SLOT_KEY,
    label: 'Additional identity provider client secret',
    table: TABLE,
    column: COLUMN,
    async select(c) {
      const r = await c.query(`SELECT id::text AS "rowKey", ${COLUMN} AS value FROM ${TABLE} WHERE ${COLUMN} IS NOT NULL AND ${COLUMN} <> ''`);
      return r.rows;
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE ${TABLE} SET ${COLUMN} = $2 WHERE id = $1::uuid`, [rowKey, value]);
    },
  });
}
