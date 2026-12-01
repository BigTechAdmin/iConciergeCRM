/* =============================================================================
 * "Wheels" stops being a bin word.
 *
 * Idempotent, and reference data rather than demonstration data: it corrects a
 * synonym every council inherits from the shipped catalogue.
 *
 * ============================== WHAT IT FIXES ================================
 *
 * A resident reported: "A white Toyota HiAce van rego ABC123 has been abandoned
 * at 9 Poplar Avenue for more than two weeks, wheels missing". The AI intake
 * classified it as "Bin - Repair or Replace", in the Waste & Bins category, and
 * said it was CONFIDENT. Remove the two words "wheels missing" and the same
 * sentence resolves correctly to Abandoned Vehicles.
 *
 * The cause is seed 0093, which gave BIN_REPAIR the synonym "Wheels" so that
 * "the wheels have come off my bin" would match. It is a reasonable word for a
 * wheelie bin and a disastrous one on a catalogue that also contains vehicles,
 * because "wheels" is the most ordinary noun in the English language for the
 * round things on a car. A synonym is a STRONG hit in the on-device matcher, so
 * one generic word outvoted every specific vehicle word in the sentence.
 *
 * This is the same failure 0093 itself was written to fix. That file took
 * "Broken", "Missing" and "Repair" off BIN_REPAIR with the note that "the thing
 * itself is what identifies it", and then left "Wheels" on, which is not the
 * thing itself either: the thing is the BIN. So the compound words stay, where
 * "bin" is present and doing the identifying, and the bare word goes.
 *
 * Abandoned Vehicles also gains the vehicle words it lacked, so the sentence
 * has something specific to win on rather than merely having lost its wrong
 * answer.
 * ===========================================================================*/

UPDATE property.sr_request_type
   SET synonyms = 'Bin, Wheelie bin, Rubbish bin, Recycling bin, Green bin, Red lid, Yellow lid, '
                  || 'Bin damaged, Bin cracked, Bin stolen, Replacement bin, New lid, '
                  || 'Bin wheel, Bin wheels, Wheelie bin wheel, Bin lid'
 WHERE code = 'BIN_REPAIR'
   AND synonyms LIKE '%Wheels%'
   AND synonyms NOT LIKE '%Bin wheel%';

/* The vehicle words. Guarded so a council that has edited its own synonyms
 * keeps them: this only fills a type that still carries what we shipped. */
UPDATE property.sr_request_type
   SET synonyms = coalesce(nullif(trim(synonyms), ''), '')
                  || CASE WHEN coalesce(trim(synonyms), '') = '' THEN '' ELSE ', ' END
                  || 'Car, Vehicle, Van, Truck, Ute, Motorbike, Motorcycle, Trailer, Caravan, Boat trailer, '
                  || 'Number plate, Rego, Registration, Unregistered, Derelict vehicle, Dumped car, Wreck'
 WHERE code IN ('ABANDONED_VEH', 'CR_ABANDONED_VEHICLE')
   AND coalesce(synonyms, '') NOT LIKE '%Unregistered%';
