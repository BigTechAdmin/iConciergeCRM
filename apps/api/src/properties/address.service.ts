import { Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/**
 * Writes the structured (G-NAF style) address components onto a property.
 * A DB trigger composes `formatted_address` from the parts, so the grid and
 * search stay in sync. Reference ids (unit type, level type, street) come from
 * the registers, which are populated from the council GIS.
 */
@Injectable()
export class AddressService {
  constructor(private readonly tenant: TenantService) {}

  async save(council: string, userId: string | null, propertyId: string, a: any) {
    const map: Record<string, any> = {
      building_name: a.buildingName,
      unit_type_id: a.unitTypeId || null, unit_prefix: a.unitPrefix, unit_number: a.unitNumber, unit_suffix: a.unitSuffix,
      unit_end_prefix: a.unitEndPrefix, unit_end_number: a.unitEndNumber, unit_end_suffix: a.unitEndSuffix,
      level_type_id: a.levelTypeId || null, level_number: a.levelNumber,
      house_prefix: a.housePrefix, house_number_from: a.houseNumberFrom, house_number_suffix: a.houseSuffix,
      house_end_prefix: a.houseEndPrefix, house_number_to: a.houseNumberTo, house_end_suffix: a.houseEndSuffix,
      street_id: a.streetId || null, block_number: a.blockNumber,
    };
    return this.tenant.withUser(council, userId, async (c) => {
      const sets: string[] = []; const vals: any[] = [];
      for (const [col, v] of Object.entries(map)) { vals.push(v === '' ? null : (v ?? null)); sets.push(`"${col}"=$${vals.length}`); }
      if (userId) { vals.push(userId); sets.push(`updated_by=$${vals.length}`); }
      vals.push(propertyId);
      await c.query(`UPDATE property.property SET ${sets.join(', ')} WHERE id=$${vals.length}`, vals);
    });
  }
}
