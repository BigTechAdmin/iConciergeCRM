import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/**
 * The property action menu's half of companion animals: "Add a dangerous dog"
 * and "View dangerous dog", reached from a property file and gated on the
 * property module, which is where an officer looking at a house expects to find
 * it.
 *
 * ---- IT WRITES THE REAL REGISTER NOW -------------------------------------
 * It used to own a table. From migration 0319 the declaration register is the
 * companion animals module's, and a declaration is about an ANIMAL on that
 * register rather than about a name typed at an address. So a declaration added
 * here finds or creates the animal (by microchip number where there is one) and
 * points the declaration at it, which is what stops this screen and the module
 * giving two different answers to "is there a dangerous dog at this address".
 *
 * What it deliberately does NOT do is the statutory process. A notice of
 * intention, the objection period, the control requirements and the appeal live
 * in CompanionAnimalsService, under `animals.declare`, because each of them is
 * a decision somebody is delegated to make. This screen records that a
 * declaration exists at an address, which is the question a property file asks.
 */
@Injectable()
export class AnimalsService {
  constructor(private readonly tenant: TenantService) {}

  listDogs(council: string, propertyId: string) {
    return this.tenant.query(council,
      `SELECT d.id, d.animal_id AS "animalId", d.property_id AS "propertyId", d.is_dangerous AS "isDangerous", d.dog_name AS "dogName",
              d.breed, d.colour, d.microchip_number AS "microchipNumber", d.registration_tag AS "registrationTag",
              d.declaration_type AS "declarationType", d.stage, d.declared_date::text AS "declaredDate", d.photo_ref AS "photoRef",
              d.notes, d.status, p.formatted_address AS "propertyAddress"
         FROM property.dangerous_dog d LEFT JOIN property.property p ON p.id=d.property_id
        WHERE d.property_id=$1 ORDER BY d.created_at DESC`, [propertyId]);
  }
  async getDog(council: string, id: string) {
    const d = (await this.tenant.query<any>(council,
      `SELECT d.*, d.property_id AS "propertyId", d.is_dangerous AS "isDangerous", d.dog_name AS "dogName",
              d.microchip_number AS "microchipNumber", d.registration_tag AS "registrationTag",
              d.declaration_type AS "declarationType", d.declared_date::text AS "declaredDate", d.photo_ref AS "photoRef",
              p.formatted_address AS "propertyAddress"
         FROM property.dangerous_dog d LEFT JOIN property.property p ON p.id=d.property_id WHERE d.id=$1`, [id]))[0];
    if (!d) throw new NotFoundException('Dog record not found');
    return d;
  }
  /** Count of DECLARED dangerous dogs at a property — for the property 360
   *  at-a-glance.
   *
   *  `stage = 'declared'` and not merely `status = 'active'`, which is the one
   *  thing this count had to learn when the declaration became a process. A
   *  notice of INTENTION to declare is an active row with `is_dangerous` true,
   *  and counting it here would put a warning on a property file about a dog
   *  that has not been declared and may never be, while the owner still has
   *  days left to object. */
  async countForProperty(council: string, propertyId: string) {
    return (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.dangerous_dog
        WHERE property_id=$1 AND stage='declared' AND status='active' AND is_dangerous`, [propertyId]))[0].n;
  }
  async saveDog(council: string, user: string | null, dto: any) {
    if (!dto.propertyId) throw new BadRequestException('A dog record must be linked to a property.');
    const decl = ['dangerous', 'menacing', 'restricted'].includes(dto.declarationType) ? dto.declarationType : 'dangerous';
    return this.tenant.withUser(council, user, async (c) => {
      const prop = (await c.query(`SELECT 1 FROM property.property WHERE id=$1`, [dto.propertyId])).rowCount;
      if (!prop) throw new NotFoundException('Property not found');
      if (dto.id) {
        await c.query(
          `UPDATE property.dangerous_dog SET is_dangerous=$2, dog_name=$3, breed=$4, colour=$5, microchip_number=$6,
                  registration_tag=$7, declaration_type=$8, declared_date=COALESCE($9, declared_date), photo_ref=$10, notes=$11, status=$12 WHERE id=$1`,
          [dto.id, dto.isDangerous !== false, dto.dogName || null, dto.breed || null, dto.colour || null, dto.microchipNumber || null,
           dto.registrationTag || null, decl, dto.declaredDate || null, dto.photoRef || null, dto.notes || null,
           dto.status === 'revoked' ? 'revoked' : 'active']);
        return { id: dto.id };
      }
      /* ---- FIND OR CREATE THE ANIMAL ---------------------------------------
         A microchip number identifies one animal in the world, so a declaration
         typed here against a chip that is already on the register belongs to
         THAT animal: creating a second one would be the duplicate the unique
         index exists to refuse. With no chip there is nothing to match on, so a
         new animal is created and an officer can merge it later if the same dog
         turns up with its number. */
      const chip = String(dto.microchipNumber ?? '').replace(/[^0-9A-Za-z]/g, '') || null;
      let animalId: string | null = null;
      if (chip) {
        animalId = (await c.query(`SELECT id FROM property.animal WHERE microchip_number=$1`, [chip])).rows[0]?.id || null;
      }
      if (!animalId) {
        const num = (await c.query(`SELECT meta.next_sequence_value('ANIMAL_NUMBER') AS v`)).rows[0].v;
        animalId = (await c.query(
          `INSERT INTO property.animal (animal_number, species, name, breed, colour, microchip_number, property_id, notes)
           VALUES ($1,'dog',$2,$3,$4,$5,$6,$7) RETURNING id`,
          [num, dto.dogName || null, dto.breed || null, dto.colour || null, chip, dto.propertyId,
           'Added from a property file when a declaration was recorded against it.'])).rows[0].id;
        await c.query(
          `INSERT INTO property.animal_event (animal_id, kind, detail)
           VALUES ($1,'created','Added to the register from a property file, with a declaration recorded against it.')`,
          [animalId]);
      }
      const r = await c.query(
        `INSERT INTO property.dangerous_dog (property_id, animal_id, is_dangerous, dog_name, breed, colour, microchip_number, registration_tag, declaration_type, stage, declared_date, photo_ref, notes)
         VALUES ($1,$12,$2,$3,$4,$5,$6,$7,$8,'declared',COALESCE($9,current_date),$10,$11) RETURNING id`,
        [dto.propertyId, dto.isDangerous !== false, dto.dogName || null, dto.breed || null, dto.colour || null, chip,
         dto.registrationTag || null, decl, dto.declaredDate || null, dto.photoRef || null, dto.notes || null, animalId]);
      await c.query(
        `INSERT INTO property.animal_event (animal_id, kind, detail)
         VALUES ($1,'declared',$2)`,
        [animalId, `Declared ${decl}, recorded from the property file.`]);
      return { id: r.rows[0].id, animalId };
    });
  }
  deleteDog(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.dangerous_dog WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Dog record not found');
      return { removed: true };
    });
  }
}
