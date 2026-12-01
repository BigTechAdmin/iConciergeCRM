import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * STREET, LEVEL AND UNIT TYPES THE COUNCIL DEFINES (build 31, 21 November 2026).
 *
 * One editable reference list, three lists: street types, level types and unit
 * types. Each council keeps its own (each council is its own database), seeded
 * with the defaults by migration 0493, and adds its own here.
 *
 *   - A type has a unique code, a name, an abbreviation and other spellings
 *     residents type ("av" for Avenue).
 *   - A type is never deleted. It is deactivated: it stops being offered on
 *     forms, but every street and property that has it keeps it, and address
 *     matching still reads it.
 *   - Only administrators change the lists (admin.config, on the controller).
 *     Every change is made as the officer (withUser), so the audit trigger the
 *     migration added records who changed what.
 *   - Address matching (property.address_key) reads the street type list, so
 *     a change to street types rebuilds the address index and tells the
 *     resident request matcher to read the list again.
 * ===========================================================================*/
export type AddressTypeList = 'street' | 'level' | 'unit';
const TABLE: Record<AddressTypeList, string> = { street: 'property.street_type', level: 'property.level_type', unit: 'property.unit_type' };
const COLUMN: Record<AddressTypeList, string> = { street: 'street_type_id', level: 'level_type_id', unit: 'unit_type_id' };
export const LIST_LABEL: Record<AddressTypeList, string> = { street: 'street type', level: 'level type', unit: 'unit type' };

/** Listeners told when the street type list changes (the resident request matcher). */
const streetTypeListeners: Array<(council: string) => void> = [];
export function onStreetTypesChanged(fn: (council: string) => void) { streetTypeListeners.push(fn); }

@Injectable()
export class AddressTypesService {
  constructor(private readonly tenant: TenantService) {}

  static list(raw: string): AddressTypeList {
    const k = String(raw || '').toLowerCase().replace(/-types?$/, '');
    if (k === 'street' || k === 'level' || k === 'unit') return k;
    throw new NotFoundException('That list is not one of street types, level types or unit types.');
  }

  /** Every type in the list, active or not, with how many properties (and, for
   *  street types, streets) use each, so staff see what is there before adding. */
  async list(council: string, listRaw: string) {
    const list = AddressTypesService.list(listRaw);
    const usage = list === 'street'
      ? `(SELECT count(*)::int FROM property.street s WHERE s.street_type_id = t.id) AS "streets",
         (SELECT count(*)::int FROM property.property p JOIN property.street s ON s.id = p.street_id WHERE s.street_type_id = t.id) AS "properties"`
      : `NULL::int AS "streets", (SELECT count(*)::int FROM property.property p WHERE p.${COLUMN[list]} = t.id) AS "properties"`;
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.code::text AS code, t.name, t.abbreviation, t.aliases, t.is_active AS "isActive", t.updated_at AS "updatedAt",
              ${usage}
         FROM ${TABLE[list]} t ORDER BY t.is_active DESC, t.name`);
    return rows.map((r: any) => ({ ...r, aliases: r.aliases || [] }));
  }

  private static clean(dto: any, list: AddressTypeList) {
    const code = String(dto?.code ?? '').trim().toUpperCase();
    const name = String(dto?.name ?? '').trim().replace(/\s+/g, ' ');
    const abbreviation = String(dto?.abbreviation ?? '').trim();
    if (!code) throw new BadRequestException('Give the type a code, such as DR.');
    if (!/^[A-Z0-9]{1,10}$/.test(code)) throw new BadRequestException('The code is letters and numbers only, up to 10, such as DR or ESP.');
    if (!name) throw new BadRequestException('Give the type a name, such as Drive.');
    if (name.length > 60) throw new BadRequestException('The name is 60 characters at most.');
    if (!abbreviation) throw new BadRequestException('Give the type an abbreviation, such as Dr. It can be the same as the name.');
    if (!/^[A-Za-z0-9]{1,12}$/.test(abbreviation)) throw new BadRequestException('The abbreviation is letters and numbers only, up to 12, such as Dr.');
    const rawAliases = Array.isArray(dto?.aliases) ? dto.aliases : String(dto?.aliases ?? '').split(/[,\s]+/);
    const aliases = Array.from(new Set(rawAliases.map((a: any) => String(a).trim().toLowerCase()).filter(Boolean)));
    for (const a of aliases as string[]) if (!/^[a-z0-9]{1,12}$/.test(a)) throw new BadRequestException(`"${a}" is not an abbreviation residents could type: letters and numbers only.`);
    if ((aliases as string[]).length > 10) throw new BadRequestException('Up to 10 other spellings.');
    void list;
    return { code, name, abbreviation, aliases: aliases as string[] };
  }

  /** A word another street type already spells out, so two types can never fight
   *  over what "Dr" means in address matching. */
  private async assertNoClash(c: any, list: AddressTypeList, id: string | null, v: { code: string; abbreviation: string; aliases: string[] }) {
    if (list !== 'street') return;
    const words = Array.from(new Set([v.code.toLowerCase(), v.abbreviation.toLowerCase(), ...v.aliases]));
    const hit = (await c.query(
      `SELECT name, w FROM (
         SELECT id, name, lower(abbreviation) AS w FROM property.street_type
         UNION ALL SELECT id, name, lower(code::text) FROM property.street_type
         UNION ALL SELECT id, name, lower(a) FROM property.street_type, unnest(aliases) a) x
        WHERE ($1::uuid IS NULL OR id <> $1::uuid) AND w = ANY($2::text[]) LIMIT 1`, [id, words])).rows[0];
    if (hit) throw new BadRequestException(`"${hit.w}" already stands for ${hit.name}. Each abbreviation, code and other spelling can mean one street type only, or addresses would be matched to the wrong one.`);
  }

  async create(council: string, user: string | null, listRaw: string, dto: any) {
    const list = AddressTypesService.list(listRaw);
    const v = AddressTypesService.clean(dto, list);
    const out = await this.tenant.withUser(council, user, async (c) => {
      const dup = (await c.query(`SELECT name FROM ${TABLE[list]} WHERE code = $1::citext`, [v.code])).rows[0];
      if (dup) throw new BadRequestException(`The code ${v.code} is already used by ${dup.name}. Each ${LIST_LABEL[list]} has its own code.`);
      await this.assertNoClash(c, list, null, v);
      const r = await c.query(
        `INSERT INTO ${TABLE[list]} (code, name, abbreviation, aliases, is_active, created_by, updated_by) VALUES ($1,$2,$3,$4,true,$5,$5) RETURNING id`,
        [v.code, v.name, v.abbreviation, v.aliases, user]);
      return { id: r.rows[0].id, code: v.code };
    });
    await this.afterChange(council, list);
    return out;
  }

  /** Change the name, abbreviation, other spellings or whether it is offered.
   *  The code does not change once a type exists: imports and other systems
   *  find a type by its code. */
  async update(council: string, user: string | null, listRaw: string, id: string, dto: any) {
    const list = AddressTypesService.list(listRaw);
    const out = await this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT id, code::text AS code, name, abbreviation, aliases, is_active FROM ${TABLE[list]} WHERE id = $1`, [id])).rows[0];
      if (!cur) throw new NotFoundException(`That ${LIST_LABEL[list]} is not there.`);
      if (dto?.code != null && String(dto.code).trim().toUpperCase() !== String(cur.code).toUpperCase())
        throw new BadRequestException('The code of a type cannot be changed once it exists, because imports and other systems find it by its code. Add a new type and deactivate this one instead.');
      const v = AddressTypesService.clean({ code: cur.code, name: dto?.name ?? cur.name, abbreviation: dto?.abbreviation ?? cur.abbreviation, aliases: dto?.aliases ?? cur.aliases }, list);
      await this.assertNoClash(c, list, id, v);
      const isActive = dto?.isActive == null ? cur.is_active : !!dto.isActive;
      await c.query(`UPDATE ${TABLE[list]} SET name=$2, abbreviation=$3, aliases=$4, is_active=$5, updated_by=$6, updated_at=now() WHERE id=$1`,
        [id, v.name, v.abbreviation, v.aliases, isActive, user]);
      /* A street shows its type's abbreviation in its name ("Beardy St,
         Armidale"), kept by a trigger on the street. When the abbreviation
         changes, the streets with this type are refreshed so they show it. */
      if (list === 'street' && v.abbreviation !== cur.abbreviation) await c.query(`UPDATE property.street SET updated_at = now() WHERE street_type_id = $1`, [id]);
      return { id, isActive };
    });
    await this.afterChange(council, list);
    return out;
  }

  /** Deactivate: no longer offered, never removed. Records that have it keep it. */
  setActive(council: string, user: string | null, listRaw: string, id: string, active: boolean) {
    return this.update(council, user, listRaw, id, { isActive: active });
  }

  /** Street types feed address matching: rebuild the index and tell the matcher. */
  private async afterChange(council: string, list: AddressTypeList) {
    if (list !== 'street') return;
    await this.tenant.query(council, `REINDEX INDEX property.idx_property_address_key`).catch(() => undefined);
    for (const fn of streetTypeListeners) { try { fn(council); } catch { /* a listener never stops the save */ } }
  }

  /** Every word that names a street type (name, abbreviation, code, other
   *  spellings), for the resident request matcher's address pattern. */
  async streetWords(council: string): Promise<string[]> {
    const rows = await this.tenant.query<any>(council,
      `SELECT lower(name) AS w FROM property.street_type UNION SELECT lower(abbreviation) FROM property.street_type
        UNION SELECT lower(code::text) FROM property.street_type UNION SELECT lower(a) FROM property.street_type, unnest(aliases) a`);
    return rows.map((r: any) => String(r.w || '')).filter((w: string) => /^[a-z0-9 ]{1,60}$/.test(w));
  }
}
