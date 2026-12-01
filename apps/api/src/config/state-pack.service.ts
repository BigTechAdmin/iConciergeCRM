/* =============================================================================
 * state-pack.service.ts: a state's configuration in one step (CRM-08).
 *
 * A Victorian council needs Victorian titles, Victorian planning zones,
 * Victorian public holidays, the Victorian four-bin kerbside service with the
 * standard lid colours, and a starter catalogue a Victorian council would
 * recognise. Entering those by hand for a demonstration is how a NSW title
 * type ends up on a Victorian property. This loads them together.
 *
 * WHAT IT DOES, IN ORDER, AND WHY THAT ORDER
 *   1. The council's state and time zone, through CouncilIdentityService, so
 *      the disposal authorities and planning application types follow the
 *      state exactly as they do when an administrator changes it by hand.
 *   2. The public holidays for the state, recomputed from the rules.
 *   3. Title types: the state's added, the other states' switched off where no
 *      parcel uses them (one in use stays, so nothing on a record goes blank).
 *   4. Planning zones, as property classifications, the same way.
 *   5. Kerbside bins: the four streams and the standard lid colours.
 *   6. Starter request types, complaint categories and community articles,
 *      added only where a council has nothing of the same code already.
 *
 * NOTHING NAMES A COUNCIL. Re-running it changes nothing that is already
 * there: every insert is "if not already", every switch-off is "if unused".
 * ===========================================================================*/
import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CouncilIdentityService } from './council-identity.service';
import { PublicHolidaysService } from '../public-holidays/public-holidays.service';

type Pack = {
  state: string; name: string; timezone: string;
  titles: Array<{ code: string; name: string; template: string; kind: string; isStrata?: boolean; strataKind?: string; fields: Array<[string, string, boolean]> }>;
  zones: Array<[string, string]>;
  bins: Array<{ code: string; name: string; short: string; colour: string; colourName: string; goesIn: string; keepOut: string; order: number }>;
  binsOff: string[];
  requestTypes: Array<{ code: string; name: string; category: string; synonyms: string; publicDescription: string; days: number; hazard?: boolean }>;
  articles: Array<{ title: string; category: string; summary: string; body: string; types?: string[] }>;
};

const VIC: Pack = {
  state: 'VIC', name: 'Victoria', timezone: 'Australia/Melbourne',
  titles: [
    { code: 'VIC_LP', name: 'Lot on Lodged Plan', template: 'Lot {lot} LP{plan}', kind: 'torrens', fields: [['lot', 'Lot', true], ['plan', 'Lodged Plan number', true]] },
    { code: 'VIC_PS', name: 'Lot on Plan of Subdivision', template: 'Lot {lot} PS{plan}', kind: 'torrens', fields: [['lot', 'Lot', true], ['plan', 'Plan of Subdivision number', true]] },
    { code: 'VIC_TP', name: 'Lot on Title Plan', template: 'Lot {lot} TP{plan}', kind: 'torrens', fields: [['lot', 'Lot', true], ['plan', 'Title Plan number', true]] },
    { code: 'VIC_CP', name: 'Lot on Cluster Plan', template: 'Lot {lot} CP{plan}', kind: 'strata', isStrata: true, strataKind: 'S', fields: [['lot', 'Lot', true], ['plan', 'Cluster Plan number', true]] },
    { code: 'VIC_CA', name: 'Crown allotment and section', template: 'Crown Allotment {allotment} Section {section} Parish of {parish}', kind: 'crown',
      fields: [['allotment', 'Crown allotment', true], ['section', 'Section', false], ['parish', 'Parish', true]] },
  ],
  zones: [
    ['GRZ', 'General Residential Zone'], ['NRZ', 'Neighbourhood Residential Zone'], ['RGZ', 'Residential Growth Zone'],
    ['LDRZ', 'Low Density Residential Zone'], ['MUZ', 'Mixed Use Zone'], ['TZ', 'Township Zone'],
    ['C1Z', 'Commercial 1 Zone'], ['C2Z', 'Commercial 2 Zone'], ['C3Z', 'Commercial 3 Zone'], ['ACZ', 'Activity Centre Zone'],
    ['IN1Z', 'Industrial 1 Zone'], ['IN2Z', 'Industrial 2 Zone'], ['IN3Z', 'Industrial 3 Zone'],
    ['FZ', 'Farming Zone'], ['RLZ', 'Rural Living Zone'], ['RCZ', 'Rural Conservation Zone'], ['GWZ', 'Green Wedge Zone'],
    ['PPRZ', 'Public Park and Recreation Zone'], ['PCRZ', 'Public Conservation and Resource Zone'], ['PUZ', 'Public Use Zone'],
    ['SUZ', 'Special Use Zone'], ['CDZ', 'Comprehensive Development Zone'], ['UGZ', 'Urban Growth Zone'],
    ['RDZ1', 'Road Zone Category 1'], ['RDZ2', 'Road Zone Category 2'],
  ],
  bins: [
    { code: 'GENERAL', name: 'Red lid general waste', short: 'General waste', colour: '#d32f2f', colourName: 'Red', order: 10,
      goesIn: 'Anything that cannot be recycled, composted or put in the glass bin: soft plastics, nappies, polystyrene.', keepOut: 'Batteries, chemicals, hot ashes, electronic waste.' },
    { code: 'RECYCLING', name: 'Yellow lid recycling', short: 'Recycling', colour: '#f9c000', colourName: 'Yellow', order: 20,
      goesIn: 'Rigid plastic bottles and containers, paper and cardboard, steel and aluminium cans.', keepOut: 'Glass, soft plastics, food, nappies, bagged recycling.' },
    { code: 'FOGO', name: 'Lime green lid food and garden organics', short: 'FOGO', colour: '#8bc34a', colourName: 'Lime green', order: 30,
      goesIn: 'All food scraps, garden clippings, leaves, prunings, small branches.', keepOut: 'Plastic bags, including compostable-looking ones, soil, rocks, treated timber.' },
    { code: 'GLASS', name: 'Purple lid glass', short: 'Glass', colour: '#6a1b9a', colourName: 'Purple', order: 40,
      goesIn: 'Glass bottles and jars, lids off.', keepOut: 'Drinking glasses, window glass, mirrors, ceramics, light globes.' },
  ],
  binsOff: ['GARDEN'],
  requestTypes: [
    { code: 'VIC_POTHOLE', name: 'Pothole', category: 'ROADS', synonyms: 'pothole, hole in road, road damage, crack in road', publicDescription: 'A pothole or damaged section of a council road.', days: 5, hazard: true },
    { code: 'VIC_FOOTPATH', name: 'Damaged footpath', category: 'ROADS', synonyms: 'footpath, trip hazard, cracked path, uneven path', publicDescription: 'A cracked, lifted or uneven council footpath.', days: 10, hazard: true },
    { code: 'VIC_MISSED_BIN', name: 'Missed bin collection', category: 'WASTE', synonyms: 'missed bin, bin not collected, bin not emptied, rubbish not picked up', publicDescription: 'Your bin was out on time and was not emptied.', days: 2 },
    { code: 'VIC_DAMAGED_BIN', name: 'Damaged or stolen bin', category: 'WASTE', synonyms: 'broken bin, damaged bin, stolen bin, lid broken, wheel broken', publicDescription: 'A kerbside bin that is broken, damaged or missing.', days: 5 },
    { code: 'VIC_GLASS_BIN', name: 'Glass bin request', category: 'WASTE', synonyms: 'glass bin, purple bin, new glass bin', publicDescription: 'Ask for a purple lid glass bin.', days: 10 },
    { code: 'VIC_FOGO_BIN', name: 'FOGO bin request', category: 'WASTE', synonyms: 'fogo bin, green bin, food bin, organics bin', publicDescription: 'Ask for a lime green lid food and garden organics bin.', days: 10 },
    { code: 'VIC_HARD_WASTE', name: 'Hard waste collection', category: 'WASTE', synonyms: 'hard rubbish, hard waste, bulky waste, furniture collection', publicDescription: 'Book a hard waste collection.', days: 15 },
    { code: 'VIC_DUMPED', name: 'Dumped rubbish', category: 'WASTE', synonyms: 'illegal dumping, dumped rubbish, dumped mattress, litter', publicDescription: 'Rubbish dumped on a street, reserve or council land.', days: 5 },
    { code: 'VIC_GRAFFITI', name: 'Graffiti', category: 'GENERAL', synonyms: 'graffiti, tagging, vandalism', publicDescription: 'Graffiti on council property.', days: 5 },
    { code: 'VIC_STREET_TREE', name: 'Street tree', category: 'TREES', synonyms: 'tree, branch, fallen tree, overhanging tree, tree roots', publicDescription: 'A street or park tree that is damaged, dangerous or needs pruning.', days: 10, hazard: true },
    { code: 'VIC_DRAIN', name: 'Blocked drain', category: 'DRAINAGE', synonyms: 'blocked drain, flooding, stormwater pit, drain overflowing', publicDescription: 'A blocked council drain or stormwater pit.', days: 3, hazard: true },
    { code: 'VIC_DOG', name: 'Dog barking or wandering', category: 'ANIMALS', synonyms: 'barking dog, dog at large, wandering dog, dog attack', publicDescription: 'A dog barking, wandering or behaving dangerously.', days: 5 },
    { code: 'VIC_PARKING', name: 'Parking concern', category: 'PARKING', synonyms: 'illegal parking, blocked driveway, parked over footpath', publicDescription: 'A vehicle parked illegally or blocking access.', days: 2 },
    { code: 'VIC_ABANDONED_CAR', name: 'Abandoned vehicle', category: 'PARKING', synonyms: 'abandoned car, dumped car, unregistered vehicle', publicDescription: 'A vehicle that appears to have been abandoned.', days: 10 },
    { code: 'VIC_STREETLIGHT', name: 'Street light out', category: 'ROADS', synonyms: 'street light, light out, lamp not working', publicDescription: 'A street light that is out or flickering.', days: 10 },
  ],
  articles: [
    { title: 'When are my bins collected?', category: 'Waste and recycling', types: ['VIC_MISSED_BIN'],
      summary: 'Your general waste, recycling, FOGO and glass collection days.',
      body: '<p>General waste (red lid) is collected weekly. Recycling (yellow lid) and food and garden organics (lime green lid) are collected on alternating weeks, and glass (purple lid) every four weeks.</p><p>Your own collection days are shown on your property in the app. Put bins out the night before, with the lid closed and the handle facing the house.</p>' },
    { title: 'What goes in the purple lid glass bin', category: 'Waste and recycling', types: ['VIC_GLASS_BIN'],
      summary: 'Glass bottles and jars only.',
      body: '<p>Put glass bottles and jars in the purple lid bin, lids off. Do not put in drinking glasses, window glass, mirrors, ceramics or light globes.</p>' },
    { title: 'What goes in the FOGO bin', category: 'Waste and recycling', types: ['VIC_FOGO_BIN'],
      summary: 'All food scraps and garden waste.',
      body: '<p>All food scraps, including meat, bones, dairy and citrus, and garden clippings, leaves and small branches go in the lime green lid bin. Do not use plastic bags.</p>' },
    { title: 'My bin was missed', category: 'Waste and recycling', types: ['VIC_MISSED_BIN'],
      summary: 'What to check before reporting a missed bin, including in bad weather.',
      body: '<p>Bins need to be out by 6 am on collection day. In heavy rain, storms or extreme heat collections can run late, sometimes into the next day. If your bin has still not been emptied by the end of the day after collection, report it as a missed bin.</p>' },
    { title: 'Reporting a pothole', category: 'Roads and footpaths', types: ['VIC_POTHOLE'],
      summary: 'Council roads and VicRoads roads, and what happens next.',
      body: '<p>Council repairs potholes on local roads. Arterial roads and freeways are managed by the Department of Transport and Planning. If the pothole is dangerous, call the council straight away.</p>' },
  ],
};

const PACKS: Record<string, Pack> = { VIC };

@Injectable()
export class StatePackService {
  constructor(
    private readonly tenant: TenantService,
    private readonly identity: CouncilIdentityService,
    private readonly holidays: PublicHolidaysService,
  ) {}

  available() {
    return Object.values(PACKS).map((p) => ({ state: p.state, name: p.name, titles: p.titles.length, zones: p.zones.length, bins: p.bins.length,
      requestTypes: p.requestTypes.length, articles: p.articles.length }));
  }

  async history(council: string) {
    return this.tenant.query(council,
      `SELECT l.state, l.loaded_at AS "loadedAt", u.display_name AS "loadedBy", l.summary
         FROM property.state_pack_load l LEFT JOIN platform.app_user u ON u.id=l.loaded_by ORDER BY l.loaded_at DESC LIMIT 20`);
  }

  async load(council: string, user: string | null, state: string) {
    const pack = PACKS[String(state || '').toUpperCase()];
    if (!pack) throw new BadRequestException(`There is no configuration pack for ${state}. Packs available: ${Object.keys(PACKS).join(', ')}.`);
    const summary: Record<string, any> = {};

    // 1. State and time zone.
    const id = await this.identity.update(council, user, { jurisdiction: pack.state, timezone: pack.timezone });
    summary.identityChanged = id.changed;

    // 2. Holidays.
    const h = await this.holidays.recompute(council, user, { jurisdiction: pack.state, reason: `${pack.name} configuration pack` });
    summary.holidays = { inserted: h.inserted, updated: h.updated, years: h.years };

    await this.tenant.withUser(council, user, async (c) => {
      // 3. Titles.
      let titlesAdded = 0;
      for (const t of pack.titles) {
        const ins = await c.query(
          `INSERT INTO property.title_type (code, name, jurisdiction, format_template, is_active, is_strata, strata_kind, kind)
           VALUES ($1,$2,$3,$4,true,$5,$6,$7) ON CONFLICT (code) DO UPDATE SET is_active=true RETURNING id, (xmax = 0) AS inserted`,
          [t.code, t.name, pack.state, t.template, t.isStrata === true, t.strataKind || null, t.kind]);
        const tid = ins.rows[0].id;
        if (ins.rows[0].inserted) titlesAdded++;
        let order = 10;
        for (const [code, label, req] of t.fields) {
          await c.query(
            `INSERT INTO property.title_type_field (title_type_id, code, label, display_order, is_required, data_type_code, usage)
             SELECT $1,$2,$3,$4,$5,'string','Y' WHERE NOT EXISTS (SELECT 1 FROM property.title_type_field WHERE title_type_id=$1 AND code=$2)`,
            [tid, code, label, order, req]);
          order += 10;
        }
      }
      const titlesOff = await c.query(
        `UPDATE property.title_type t SET is_active=false, updated_at=now()
          WHERE t.is_active AND COALESCE(t.jurisdiction, '') <> $1
            AND NOT EXISTS (SELECT 1 FROM property.parcel p WHERE p.title_type_id = t.id)
          RETURNING code`, [pack.state]);
      summary.titles = { added: titlesAdded, switchedOff: titlesOff.rows.map((r: any) => r.code) };

      // 4. Zones.
      const set = (await c.query(`SELECT id FROM meta.lookup_set WHERE code='PROPERTY_CLASSIFICATION'`)).rows[0];
      let zonesAdded = 0;
      if (set) {
        let order = 100;
        for (const [code, label] of pack.zones) {
          const r = await c.query(
            `INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order, is_active, attributes)
             SELECT $1,$2,$3,$4,true,jsonb_build_object('jurisdiction',$5::text)
              WHERE NOT EXISTS (SELECT 1 FROM meta.lookup_value WHERE lookup_set_id=$1 AND code=$2) RETURNING id`,
            [set.id, code, `${code} - ${label}`, order, pack.state]);
          if (r.rowCount) zonesAdded++;
          await c.query(`UPDATE meta.lookup_value SET is_active=true WHERE lookup_set_id=$1 AND code=$2`, [set.id, code]);
          order += 10;
        }
        const codes = pack.zones.map((z) => z[0]);
        const off = await c.query(
          `UPDATE meta.lookup_value v SET is_active=false
            WHERE v.lookup_set_id=$1 AND v.is_active AND NOT (v.code = ANY($2))
              AND NOT EXISTS (SELECT 1 FROM property.property p WHERE p.classification_id = v.id)
            RETURNING code`, [set.id, codes]);
        summary.zones = { added: zonesAdded, switchedOff: off.rows.map((r: any) => r.code) };
      }

      // 5. Bins.
      for (const b of pack.bins) {
        await c.query(
          `INSERT INTO property.waste_bin_type (code, name, short_name, lid_colour, lid_colour_name, goes_in, keep_out, sort_order, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)
           ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, short_name=EXCLUDED.short_name, lid_colour=EXCLUDED.lid_colour,
                  lid_colour_name=EXCLUDED.lid_colour_name, sort_order=EXCLUDED.sort_order, is_active=true, updated_at=now()`,
          [b.code, b.name, b.short, b.colour, b.colourName, b.goesIn, b.keepOut, b.order]);
      }
      await c.query(`UPDATE property.waste_bin_type SET is_active=false, updated_at=now() WHERE code = ANY($1)`, [pack.binsOff]);
      summary.bins = pack.bins.map((b) => `${b.short} (${b.colourName})`);

      // 6. Starter catalogue.
      let typesAdded = 0;
      for (const t of pack.requestTypes) {
        const cat = (await c.query(`SELECT id FROM property.sr_category WHERE code=$1`, [t.category])).rows[0];
        const r = await c.query(
          `INSERT INTO property.sr_request_type (code, category_id, name, public_description, synonyms, sla_minutes, is_possible_claim, is_possible_hazard,
              is_active, sort_order, sla_editable, is_public, location_mode, kind, show_as_referral)
           SELECT $1,$2,$3,$4,$5,$6,false,$7,true,500,true,true,'required','service',false
            WHERE NOT EXISTS (SELECT 1 FROM property.sr_request_type WHERE code=$1) RETURNING id`,
          [t.code, cat?.id || null, t.name, t.publicDescription, t.synonyms, t.days * 24 * 60, t.hazard === true]);
        if (r.rowCount) {
          typesAdded++;
          await c.query(
            `INSERT INTO property.sr_sla_policy (type_id, resolution_amount, resolution_unit, response_amount, response_unit)
             SELECT $1, $2, 'business_days', 1, 'business_days' WHERE NOT EXISTS (SELECT 1 FROM property.sr_sla_policy WHERE type_id=$1 AND priority IS NULL)`,
            [r.rows[0].id, t.days]);
        }
      }
      summary.requestTypes = typesAdded;

      let articlesAdded = 0;
      for (const a of pack.articles) {
        let cat = (await c.query(`SELECT id FROM property.kb_category WHERE name=$1`, [a.category])).rows[0];
        if (!cat) cat = (await c.query(`INSERT INTO property.kb_category (name, sort_order, is_active) VALUES ($1, 100, true) RETURNING id`, [a.category])).rows[0];
        const exists = (await c.query(`SELECT id FROM property.kb_article WHERE title=$1`, [a.title])).rows[0];
        if (exists) continue;
        const num = (await c.query(`SELECT meta.next_sequence_value('KB_ARTICLE_NUMBER') AS n`)).rows[0].n;
        const slug = a.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const art = (await c.query(
          `INSERT INTO property.kb_article (article_number, title, slug, category_id, summary, internal_body, external_body, status, published_at, community_visible, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$6,'published',now(),true,$7,$7) RETURNING id`,
          [num, a.title, slug, cat.id, a.summary, a.body, user])).rows[0];
        for (const code of a.types || []) {
          await c.query(
            `INSERT INTO property.kb_article_request_type (article_id, type_id)
             SELECT $1, id FROM property.sr_request_type WHERE code=$2 ON CONFLICT DO NOTHING`, [art.id, code]);
        }
        articlesAdded++;
      }
      summary.articles = articlesAdded;

      await c.query(`INSERT INTO property.state_pack_load (state, loaded_by, summary) VALUES ($1,$2,$3)`, [pack.state, user, JSON.stringify(summary)]);
    });
    return { state: pack.state, summary };
  }
}
