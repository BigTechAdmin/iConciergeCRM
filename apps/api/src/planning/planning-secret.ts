import { SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';

/* =============================================================================
 * The SIXTH stored secret: the NSW Planning Portal API key.
 *
 * WHAT WAS WRONG
 * -----------------------------------------------------------------------------
 * `property.planning_portal_config.api_key` is the credential a council uses to
 * talk to the NSW Planning Portal on its own behalf. It was written to a `text`
 * column in clear text and left there.
 *
 * Five other credentials were sealed at rest in migration 0195 — the OIDC client
 * secret, every staff TOTP seed, the SMTP password and Graph client secret, the
 * AI provider key and the VAPID private key — for a threat model this key sits
 * squarely inside: `Backup.bat` writes an unencrypted `pg_dump` into `.\backups`
 * fourteen times over, so "somebody with a database dump" is in practice
 * "somebody who can read a folder, copy a USB stick, or open a backup that was
 * emailed to a consultant". A planning-portal key in that dump is a credential
 * that can lodge and amend development applications in the council's name.
 *
 * It also closes a second, quieter exposure. The low-code query runtime
 * enumerates the `property` schema and can publish a list over any table in it,
 * which is why migration 0195 put the password-history tables in `platform`
 * rather than beside the accounts they belong to. `planning_portal_config` is in
 * `property` and cannot be moved without breaking the planning module, so the
 * next best thing is that anything such a query returns from that column is an
 * `lgs1.` envelope: useless to anybody without the keyring, which is not in the
 * database at all. (See "still open" in the handover: the table's LOCATION is
 * unchanged, and that remains worth revisiting.)
 *
 * WHY THE SLOT IS DECLARED HERE AND NOT IN secret-store.ts's LIST
 * -----------------------------------------------------------------------------
 * `SECRET_SLOTS` is the single list that the one-time conversion, the key
 * rotation and the `GET /api/admin/secrets` health report all iterate, so a
 * secret is protected by all three the moment it appears in it — and that
 * property is the whole reason the list exists. Registering from here rather
 * than editing the literal keeps exactly that property (this module is loaded by
 * Nest at bootstrap, long before any request can reach a secret) while keeping
 * the DEFINITION of a planning credential inside the planning module: the table,
 * the column, the label and the code that uses the key are then one thing that
 * moves, or is deleted, together. A slot for a module that no longer exists is
 * the other failure mode of a hand-kept central list.
 *
 * The registration is idempotent on `key`, because a module can legitimately be
 * imported more than once (tests, a Nest reload) and a duplicated slot would
 * seal the same row twice in one sweep — sealing an envelope inside an envelope,
 * which decrypts to a string that starts with `lgs1.` and is not a key.
 *
 * THE AAD, WHICH IS THE PART THAT IS EASY TO GET SUBTLY WRONG
 * -----------------------------------------------------------------------------
 * Every envelope is bound to its row by
 *
 *      lgs1|<COUNCIL>|<table>|<column>|<row key>
 *
 * which is recomputed at read time from where the value was found and is never
 * stored. Move a ciphertext to another row, another column or another council
 * and the tag stops verifying. That is what stops somebody with UPDATE on this
 * table pasting a key from a council they control into one they do not.
 *
 * Because the AAD is recomputed rather than stored, TABLE and COLUMN here are a
 * STABLE IDENTITY and not merely the current names of things: renaming either
 * would make every existing value permanently unreadable. So both the slot below
 * and the call sites take them from the same two constants, and there is no
 * second place to typo them.
 * ===========================================================================*/

/** The row this credential lives in. Part of the AAD — see above; changing
 *  either string is a re-sealing exercise, not a rename. */
const TABLE = 'property.planning_portal_config';
const COLUMN = 'api_key';
/** `planning_portal_config` is a singleton guarded by `CHECK (id = 1)`. */
const ROW_KEY = '1';

/** The slot's stable identity in the health report and the rotation log. */
const SLOT_KEY = 'planning.portalApiKey';

/**
 * Where the planning-portal key lives, for `secrets.read` / `secrets.seal`.
 *
 * Shaped like the entries in `SECRET` in secret-store.ts, and used the same way:
 * the call site names the secret, never the table and column, so a typo cannot
 * silently produce an AAD that will never verify again.
 */
export const PLANNING_PORTAL_API_KEY = (council: string): SecretRef => ({
  council, table: TABLE, column: COLUMN, rowKey: ROW_KEY,
});

if (!SECRET_SLOTS.some((s) => s.key === SLOT_KEY)) {
  SECRET_SLOTS.push({
    key: SLOT_KEY,
    label: 'NSW Planning Portal API key',
    table: TABLE,
    column: COLUMN,
    async select(c) {
      const r = await c.query(`SELECT id::text AS "rowKey", ${COLUMN} AS value FROM ${TABLE} WHERE id = 1`);
      // Only rows that actually hold one. A council that has never enabled the
      // portal integration writes nothing, files no audit rows, and reports
      // "not stored" rather than "unreadable" on the secrets health screen.
      return r.rows.filter((x: any) => x.value != null && x.value !== '');
    },
    async update(c, rowKey, value) {
      await c.query(`UPDATE ${TABLE} SET ${COLUMN} = $2 WHERE id = $1::int`, [Number(rowKey), value]);
    },
  });
}
