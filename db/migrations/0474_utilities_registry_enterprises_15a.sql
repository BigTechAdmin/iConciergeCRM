-- =============================================================================
-- 0474: Utilities, Registry & Enterprises (15 November 2026).
--
-- Gloria, 15 November: the module built in 14a (Council Services) repeated
-- services other modules already handle. This build narrows it to what no
-- other module does, renames each service by what it is, and keeps council
-- names off the menu.
--
-- 1. Services that are handled elsewhere, or that Gloria has asked to hold
--    back (everything first loaded from the Lockhart pack, and the Norfolk
--    fire permit, wastewater registration, stock and pasturage permit, public
--    reserve use permit and Justice of the Peace appointments), are retired:
--    inactive and not offered in the app. Nothing is deleted. A record already
--    lodged against one stays exactly as it is and can still be opened, renewed
--    or closed under All Records.
-- 2. The services that stay are renamed, and the two transport ones move into
--    Council enterprises, ONLY where the council has not changed them since the
--    pack was loaded (each update matches the old pack wording).
--
-- On a database where no pack was ever loaded this changes nothing.
-- =============================================================================

UPDATE property.csvc_type
   SET is_active = false, resident_online = false, updated_at = now()
 WHERE (pack = 'lockhart' OR code IN ('NIRC-STOCK', 'NIRC-JP', 'NIRC-WASTEWATER', 'NIRC-BURN', 'NIRC-RESERVE'))
   AND (is_active OR resident_online);

UPDATE property.csvc_type SET name = 'Aircraft Landing and Parking Charges', updated_at = now() WHERE code = 'NIRC-AIRPORT' AND name = 'Airport landing and parking';
UPDATE property.csvc_type SET category = 'Council enterprises', updated_at = now() WHERE code = 'NIRC-AIRPORT' AND category = 'Ports and transport';
UPDATE property.csvc_type SET description = 'Landing, and parking an aircraft overnight, at the council-run airport.', updated_at = now() WHERE code = 'NIRC-AIRPORT' AND description = 'Landing and aircraft parking at Norfolk Island Airport.';
UPDATE property.csvc_type SET name = 'Business Name Registration', updated_at = now() WHERE code = 'NIRC-BUSINESS' AND name = 'Business registration';
UPDATE property.csvc_type SET description = 'Registration of a business name or business with the council registry.', updated_at = now() WHERE code = 'NIRC-BUSINESS' AND description = 'Registration of a business name or business with Registry and Licencing.';
UPDATE property.csvc_type SET name = 'Driver Licence (issue or renewal)', updated_at = now() WHERE code = 'NIRC-DRIVER' AND name = 'Drivers licence';
UPDATE property.csvc_type SET description = 'A driver licence, issued or renewed at the council registry.', updated_at = now() WHERE code = 'NIRC-DRIVER' AND description = 'A drivers licence, issued or renewed at Registry and Licencing.';
UPDATE property.csvc_type SET name = 'Electricity Supply Account (metered)', updated_at = now() WHERE code = 'NIRC-ELEC' AND name = 'Electricity supply account';
UPDATE property.csvc_type SET description = 'Electricity supplied by the council to a premises: a supply charge each period and a charge for each kWh used, from meter readings.', updated_at = now() WHERE code = 'NIRC-ELEC' AND description = 'A Norfolk Island Electricity supply to a premises: a supply charge each period and a charge for each unit used, from meter readings.';
UPDATE property.csvc_type SET name = 'Land Title Dealing or Title Search', updated_at = now() WHERE code = 'NIRC-LANDTITLE' AND name = 'Land titles dealing or search';
UPDATE property.csvc_type SET description = 'Lodging a dealing (transfer, mortgage, discharge, lease) for registration, or a title search, with the land titles office.', updated_at = now() WHERE code = 'NIRC-LANDTITLE' AND description = 'Lodging a dealing for registration, or a title search, with the Land Titles Office.';
UPDATE property.csvc_type SET name = 'Ship-to-Shore Cargo Handling (Lighterage)', updated_at = now() WHERE code = 'NIRC-LIGHTER' AND name = 'Lighterage cargo';
UPDATE property.csvc_type SET category = 'Council enterprises', updated_at = now() WHERE code = 'NIRC-LIGHTER' AND category = 'Ports and transport';
UPDATE property.csvc_type SET description = 'Cargo landed or shipped by lighter between the ship and the wharf on a ship call, charged by the freight tonne.', updated_at = now() WHERE code = 'NIRC-LIGHTER' AND description = 'Cargo landed or shipped by the lighterage service on a ship call.';
UPDATE property.csvc_type SET name = 'Bonded Liquor Store Trade Account', updated_at = now() WHERE code = 'NIRC-LIQBOND' AND name = 'Liquor Bond trade account';
UPDATE property.csvc_type SET description = 'A trade account with the council-run bonded liquor store for a licensed business, settled each month.', updated_at = now() WHERE code = 'NIRC-LIQBOND' AND description = 'A trade account with the Liquor Bond for a licensed business, settled each month.';
UPDATE property.csvc_type SET name = 'Liquor Licence (sale or supply of liquor)', updated_at = now() WHERE code = 'NIRC-LIQLIC' AND name = 'Liquor licence';
UPDATE property.csvc_type SET description = 'A licence to sell or supply liquor from a premises, renewed each year.', updated_at = now() WHERE code = 'NIRC-LIQLIC' AND description = 'A licence to sell or supply liquor, renewed each year.';
UPDATE property.csvc_type SET name = 'Motor Vehicle Registration', updated_at = now() WHERE code = 'NIRC-MVREG' AND name = 'Motor vehicle registration';
UPDATE property.csvc_type SET description = 'Registration of a motor vehicle or trailer, renewed each year.', updated_at = now() WHERE code = 'NIRC-MVREG' AND description = 'Registration of a motor vehicle, renewed each year.';
UPDATE property.csvc_type SET name = 'Photo Identity Card', updated_at = now() WHERE code = 'NIRC-PHOTOID' AND name = 'Photo identification card';
UPDATE property.csvc_type SET description = 'A photo identity card issued by the council registry, for people who do not hold a driver licence.', updated_at = now() WHERE code = 'NIRC-PHOTOID' AND description = 'A Norfolk Island photo identification card.';
UPDATE property.csvc_type SET name = 'Community Radio Advertising', updated_at = now() WHERE code = 'NIRC-RADIO' AND name = 'Radio Norfolk advertisement';
UPDATE property.csvc_type SET description = 'An advertisement or announcement on the council-run community radio station, charged by the spot.', updated_at = now() WHERE code = 'NIRC-RADIO' AND description = 'An advertisement or announcement on Radio Norfolk.';
UPDATE property.csvc_type SET name = 'Treated Timber Order (Tanalith plant)', updated_at = now() WHERE code = 'NIRC-TANALITH' AND name = 'Tanalith treated timber order';
UPDATE property.csvc_type SET description = 'An order for pressure-treated timber from the council’s Tanalith treatment plant, priced by the cubic metre.', updated_at = now() WHERE code = 'NIRC-TANALITH' AND description = 'An order for treated timber from the council’s Tanalith plant.';
UPDATE property.csvc_type SET name = 'Telephone and Internet Service Account', updated_at = now() WHERE code = 'NIRC-TELECOM' AND name = 'Norfolk Telecom service';
UPDATE property.csvc_type SET description = 'A landline, mobile or internet service from the council-run telecommunications service, billed each month.', updated_at = now() WHERE code = 'NIRC-TELECOM' AND description = 'A landline, mobile or internet service from Norfolk Telecom, billed each month.';
UPDATE property.csvc_type SET name = 'Workers Compensation Employer Registration', updated_at = now() WHERE code = 'NIRC-WORKCOMP' AND name = 'Workers compensation scheme employer registration';
UPDATE property.csvc_type SET description = 'Registration of an employer in the council-run workers compensation scheme, with the yearly premium.', updated_at = now() WHERE code = 'NIRC-WORKCOMP' AND description = 'Registration of an employer in the Norfolk Island Workers Compensation Scheme, renewed each year.';
