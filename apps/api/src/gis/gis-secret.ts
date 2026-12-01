import { SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';

/* =============================================================================
 * AN ARCGIS LAYER'S TOKEN, SEALED LIKE EVERY OTHER CREDENTIAL (migration 0344)
 *
 * A token that can read the council's parcel layer can usually edit it too, so
 * it is held the way the payment gateway's key is: sealed, never sent to a
 * browser, keyed by the layer so a token moved to another layer's row fails to
 * open rather than quietly working. Registered with the secrets health report
 * and the key rotation, as the planning portal key is.
 * ========================================================================== */
const TABLE = 'property.gis_layer';
const COLUMN = 'token';
const SLOT_KEY = 'gis.layerToken';

export const GIS_LAYER_TOKEN = (council: string, layerKey: string): SecretRef => ({
  council, table: TABLE, column: COLUMN, rowKey: String(layerKey || '').toLowerCase(),
});

if (!SECRET_SLOTS.some((s) => s.key === SLOT_KEY)) {
  SECRET_SLOTS.push({
    key: SLOT_KEY,
    label: 'ArcGIS layer token',
    table: TABLE,
    column: COLUMN,
    async select(c) {
      const r = await c.query(`SELECT key AS "rowKey", ${COLUMN} AS value FROM ${TABLE} WHERE ${COLUMN} IS NOT NULL AND ${COLUMN} <> ''`);
      return r.rows;
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE ${TABLE} SET ${COLUMN} = $2 WHERE key = $1`, [rowKey, value]);
    },
  });
}
