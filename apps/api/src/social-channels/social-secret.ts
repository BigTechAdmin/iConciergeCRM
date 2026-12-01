import { SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';

/* =============================================================================
 * A SOCIAL CHANNEL'S CREDENTIALS, SEALED LIKE EVERY OTHER (migration 0495)
 *
 * The page access token, the app secret Meta signs its webhooks with, the
 * verify token Meta sends when the webhook is set up, and the signing secret a
 * generic platform signs its messages with. Each is keyed by the channel's code,
 * never sent to a browser, and registered with the secrets health report and
 * the key rotation, as the ArcGIS layer token is.
 * ========================================================================== */
const TABLE = 'property.social_channel';
export type SocialSecretColumn = 'access_token' | 'app_secret' | 'verify_token' | 'signing_secret';
const LABELS: Record<SocialSecretColumn, string> = {
  access_token: 'Social channel access token', app_secret: 'Social channel app secret',
  verify_token: 'Social channel verify token', signing_secret: 'Social channel signing secret',
};

export const SOCIAL_SECRET = (council: string, code: string, column: SocialSecretColumn): SecretRef => ({
  council, table: TABLE, column, rowKey: String(code || '').toLowerCase(),
});

for (const column of Object.keys(LABELS) as SocialSecretColumn[]) {
  const key = `social.${column}`;
  if (SECRET_SLOTS.some((s) => s.key === key)) continue;
  SECRET_SLOTS.push({
    key, label: LABELS[column], table: TABLE, column,
    async select(c) {
      const r = await c.query(`SELECT code AS "rowKey", ${column} AS value FROM ${TABLE} WHERE ${column} IS NOT NULL AND ${column} <> ''`);
      return r.rows;
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE ${TABLE} SET ${column} = $2 WHERE code = $1`, [rowKey, value]);
    },
  });
}
