import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';

/** Street & Suburb registers — create/edit + dropdown lists. Referenced by the
 *  Property module and (in future) other modules. */
@Injectable()
export class RegistersService {
  constructor(private readonly tenant: TenantService) {}

  /* ===========================================================================
   * A STREET OR SUBURB RENAME HAS TO REACH THE ADDRESSES ON IT.
   *
   * `property.formatted_address` is composed by a BEFORE trigger (migration
   * 0021) out of the house number and the street's own `full_name`, which in
   * turn carries the suburb. Renaming a suburb refreshed the STREETS — the
   * register already re-stamped those — and stopped there, so every property on
   * them kept the old text. The register then disagreed with itself: the street
   * read "Beardy St, Correctedville" and all three hundred addresses on it still
   * read "Beardy St, Oldname", and that stale string is what goes on the rate
   * notice, into the certificate snapshot, into every flat-file extract and into
   * the service-request search index.
   *
   * It matters most exactly when a council is newest to the product: the first
   * thing anybody does after a migration is correct the suburb somebody spelled
   * wrong in 1998, and until now that correction visibly did nothing.
   *
   * Done in the request rather than in a job, because it is quick enough to be:
   * measured at 4.3 seconds for 20,000 properties on one street, against a
   * default 30-second statement timeout. The local timeout is lifted anyway so
   * that a very large suburb cannot half-finish, and the count comes back so the
   * screen can say how many addresses moved rather than leaving an officer to
   * wonder whether anything did.
   * ======================================================================== */
  private async recomposeAddresses(c: PoolClient, streetIds: string[]): Promise<number> {
    if (!streetIds.length) return 0;
    await c.query(`SET LOCAL statement_timeout = '5min'`);
    const r = await c.query(
      `UPDATE property.property SET updated_at=now() WHERE street_id = ANY($1::uuid[])`, [streetIds]);
    return r.rowCount || 0;
  }

  streetTypes(council: string) {
    return this.tenant.query(council, `SELECT id, code, name, abbreviation FROM property.street_type WHERE is_active ORDER BY name`);
  }
  levelTypes(council: string) {
    return this.tenant.query(council, `SELECT id, code, name, abbreviation FROM property.level_type WHERE is_active ORDER BY name`);
  }
  unitTypes(council: string) {
    return this.tenant.query(council, `SELECT id, code, name, abbreviation FROM property.unit_type WHERE is_active ORDER BY name`);
  }
  suburbs(council: string) {
    return this.tenant.query(council, `SELECT id, name, postcode, state FROM property.suburb WHERE is_active ORDER BY name, postcode`);
  }

  getStreet(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT id, name, street_type_id AS "streetTypeId", suburb_id AS "suburbId", full_name AS "fullName" FROM property.street WHERE id=$1`, [id]).then((r) => r[0]);
  }
  getSuburb(council: string, id: string) {
    return this.tenant.query(council, `SELECT id, name, postcode, state FROM property.suburb WHERE id=$1`, [id]).then((r) => r[0]);
  }

  createStreet(council: string, userId: string | null, dto: any) {
    if (!dto.name || !dto.suburbId) throw new BadRequestException('Street name and suburb are required');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`INSERT INTO property.street (name, street_type_id, suburb_id) VALUES ($1,$2,$3) RETURNING id`,
        [dto.name, dto.streetTypeId || null, dto.suburbId]);
      return r.rows[0];
    });
  }
  updateStreet(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const before = (await c.query(`SELECT full_name FROM property.street WHERE id=$1`, [id])).rows[0];
      if (!before) throw new NotFoundException('Street not found');
      const r = await c.query(
        `UPDATE property.street SET name=COALESCE($2,name), street_type_id=COALESCE($3,street_type_id), suburb_id=COALESCE($4,suburb_id) WHERE id=$1 RETURNING id, full_name`,
        [id, dto.name ?? null, dto.streetTypeId ?? null, dto.suburbId ?? null]);
      // Same rule as the suburb above, read off the one column that decides it:
      // if the composed street name moved, every address on it has moved too.
      const addressesUpdated = r.rows[0].full_name !== before.full_name
        ? await this.recomposeAddresses(c, [id]) : 0;
      return { id: r.rows[0].id, fullName: r.rows[0].full_name, addressesUpdated };
    });
  }

  /** Delete a street. Blocked while any property sits on it — reassign those
   *  properties (or retire the street) first, so addresses never dangle. */
  deleteStreet(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const street = (await c.query(`SELECT name FROM property.street WHERE id=$1`, [id])).rows[0];
      if (!street) throw new BadRequestException('Street not found');
      const used = (await c.query(`SELECT count(*)::int n FROM property.property WHERE street_id=$1`, [id])).rows[0].n;
      if (used > 0) throw new BadRequestException(`${used} propert${used === 1 ? 'y is' : 'ies are'} on this street — reassign them before deleting it.`);
      await c.query(`DELETE FROM property.street WHERE id=$1`, [id]);
      return { deleted: true, name: street.name };
    });
  }

  createSuburb(council: string, userId: string | null, dto: any) {
    if (!dto.name || !dto.postcode) throw new BadRequestException('Suburb name and post code are required');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`INSERT INTO property.suburb (name, postcode, state) VALUES ($1,$2,COALESCE($3,'NSW')) RETURNING id`,
        [dto.name, dto.postcode, dto.state ?? null]);
      return r.rows[0];
    });
  }
  updateSuburb(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const before = (await c.query(`SELECT name, postcode FROM property.suburb WHERE id=$1`, [id])).rows[0];
      if (!before) throw new NotFoundException('Suburb not found');
      const r = await c.query(`UPDATE property.suburb SET name=COALESCE($2,name), postcode=COALESCE($3,postcode), state=COALESCE($4,state) WHERE id=$1 RETURNING id, name, postcode`,
        [id, dto.name ?? null, dto.postcode ?? null, dto.state ?? null]);
      // keep street display columns in sync with the suburb rename/postcode change
      const streets = await c.query(`UPDATE property.street SET updated_at=now() WHERE suburb_id=$1 RETURNING id`, [id]);
      // …and the addresses on those streets, which carry the suburb name in
      // their composed text. Only when the name or postcode actually moved: a
      // save that changed the state alone must not rewrite a register.
      const renamed = r.rows[0].name !== before.name || r.rows[0].postcode !== before.postcode;
      const addressesUpdated = renamed
        ? await this.recomposeAddresses(c, streets.rows.map((s: any) => s.id)) : 0;
      return { id: r.rows[0].id, streetsUpdated: streets.rowCount || 0, addressesUpdated };
    });
  }
}
