import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * TITLE TYPES THE COUNCIL DEFINES (build 35, Changes for Claude version 5).
 *
 * A title type is the shape of a legal title: its fields (Lot, Section, Portion,
 * Sheet, Plan, Volume, Folio, Block, Hundred...) and the template that reads
 * them out as one line ("Lot: 144 Sec: 22 Por: 37o9 Sh: 61"). The readable line
 * is kept on every parcel (formatted_title) and on the property (title_display)
 * by the database itself, so it can never drift from the fields.
 *
 * A part of a template in square brackets is left out when a field in it is
 * empty. The common types for every state and territory, Norfolk Island, company
 * title and the historical identifiers (Auto Consol, Folio Identifier, Volume and
 * Folio) are provided ready to switch on; a council changes any of them, or adds
 * its own, under Properties, Title Types.
 * ===========================================================================*/
const CODE = /^[A-Z0-9][A-Z0-9_]{0,39}$/;
const FIELD = /^[a-z][a-z0-9_]{0,39}$/;
const KINDS = ['torrens', 'strata', 'company', 'part_strata', 'crown', 'community', 'leasehold', 'historic', 'other'];
export const KIND_LABEL: Record<string, string> = {
  torrens: 'Freehold (Torrens)', strata: 'Strata or units', company: 'Company title', part_strata: 'Part-strata',
  crown: 'Crown land', community: 'Community title', leasehold: 'Leasehold', historic: 'Historical identifier', other: 'Other',
};

/** The same reading-out the database does, for the preview on the screen. */
export function formatTitle(template: string | null | undefined, values: Record<string, any>): string {
  if (!template) return '';
  const filled = (k: string) => String(values?.[k] ?? '').trim();
  let out = String(template).replace(/\[([^\[\]]*)\]/g, (_m, inner: string) => {
    const tokens = [...inner.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((x) => x[1]);
    if (tokens.some((t) => !filled(t))) return '';
    return inner.replace(/\{([a-zA-Z0-9_]+)\}/g, (_x, t) => filled(t));
  });
  out = out.replace(/\{([a-zA-Z0-9_]+)\}/g, (_x, t) => filled(t));
  return out.replace(/\s+/g, ' ').trim();
}

@Injectable()
export class TitleTypesService {
  constructor(private readonly tenant: TenantService) {}

  async list(council: string, activeOnly = false) {
    const types = await this.tenant.query<any>(council,
      `SELECT t.id, t.code, t.name, t.jurisdiction, t.kind, t.format_template AS "template", t.example, t.description,
              t.is_active AS "isActive", t.is_strata AS "isStrata", t.type_number AS "typeNumber",
              (SELECT count(*)::int FROM property.parcel p WHERE p.title_type_id = t.id) AS "parcels"
         FROM property.title_type t ${activeOnly ? 'WHERE t.is_active' : ''}
        ORDER BY t.is_active DESC, t.jurisdiction, t.name`);
    const fields = await this.tenant.query<any>(council,
      `SELECT title_type_id AS "typeId", code, label, display_order AS "order", is_required AS "required"
         FROM property.title_type_field ORDER BY title_type_id, display_order, code`);
    return types.map((t) => ({ ...t, kindLabel: KIND_LABEL[t.kind] || t.kind, fields: fields.filter((f) => f.typeId === t.id).map(({ typeId, ...f }) => f) }));
  }

  preview(b: any) {
    return { title: formatTitle(b?.template, b?.values || {}) };
  }

  async save(council: string, user: string | null, b: any) {
    const code = String(b?.code || '').trim().toUpperCase();
    if (!CODE.test(code)) throw new BadRequestException('The code is capital letters, numbers and underscores, for example LOT_SEC_POR_SH.');
    const name = String(b?.name || '').trim().slice(0, 120);
    if (!name) throw new BadRequestException('Name the title type.');
    const kind = KINDS.includes(b?.kind) ? b.kind : 'other';
    const jurisdiction = String(b?.jurisdiction || 'NSW').trim().toUpperCase().slice(0, 10) || 'NSW';
    const template = String(b?.template || '').trim().slice(0, 300);
    if (!template) throw new BadRequestException('Enter the template that reads the title out, for example [Lot: {lot}] [Sec: {section}].');
    if ((template.match(/\[/g) || []).length !== (template.match(/\]/g) || []).length) throw new BadRequestException('Every [ in the template needs a matching ].');
    const fields: Array<{ code: string; label: string; required: boolean }> = Array.isArray(b?.fields) ? b.fields.map((f: any) => ({
      code: String(f?.code || '').trim().toLowerCase(), label: String(f?.label || '').trim().slice(0, 80), required: !!f?.required,
    })).filter((f: any) => f.code || f.label) : [];
    if (!fields.length) throw new BadRequestException('A title type needs at least one field, for example Lot.');
    const seen = new Set<string>();
    for (const f of fields) {
      if (!FIELD.test(f.code)) throw new BadRequestException(`"${f.code || f.label}" is not a field code. Use lower case letters, numbers and underscores, for example section.`);
      if (!f.label) throw new BadRequestException(`Give the field ${f.code} a label.`);
      if (seen.has(f.code)) throw new BadRequestException(`The field ${f.code} is listed twice.`);
      seen.add(f.code);
    }
    const unknown = [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((x) => x[1]).filter((t) => !seen.has(t));
    if (unknown.length) throw new BadRequestException(`The template uses ${unknown.map((u) => `{${u}}`).join(', ')}, which ${unknown.length === 1 ? 'is not one of the fields' : 'are not fields'}. Add ${unknown.length === 1 ? 'it' : 'them'} below or take ${unknown.length === 1 ? 'it' : 'them'} out of the template.`);
    const isActive = b?.isActive !== false;
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT id, format_template FROM property.title_type WHERE code=$1`, [code])).rows[0];
      if (b?.isNew && cur) throw new BadRequestException(`There is already a title type ${code}.`);
      let id: string;
      if (cur) {
        id = cur.id;
        await c.query(`UPDATE property.title_type SET name=$2, jurisdiction=$3, kind=$4, format_template=$5, example=$6, description=$7, is_active=$8,
                         is_strata=$9, strata_kind=CASE WHEN $9 THEN COALESCE(strata_kind,'S') ELSE NULL END, updated_at=now() WHERE id=$1`,
          [id, name, jurisdiction, kind, template, b?.example || null, b?.description || null, isActive, kind === 'strata' || kind === 'part_strata']);
      } else {
        id = (await c.query(`INSERT INTO property.title_type (code, name, jurisdiction, kind, format_template, example, description, is_active, is_strata, strata_kind)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $9 THEN 'S' END) RETURNING id`,
          [code, name, jurisdiction, kind, template, b?.example || null, b?.description || null, isActive, kind === 'strata' || kind === 'part_strata'])).rows[0].id;
      }
      await c.query(`DELETE FROM property.title_type_field WHERE title_type_id=$1 AND NOT (code = ANY($2::citext[]))`, [id, fields.map((f) => f.code)]);
      let order = 10;
      for (const f of fields) {
        await c.query(`INSERT INTO property.title_type_field (title_type_id, code, label, display_order, is_required, data_type_code, usage)
                       VALUES ($1,$2,$3,$4,$5,'string','Y')
                       ON CONFLICT (title_type_id, code) DO UPDATE SET label=EXCLUDED.label, display_order=EXCLUDED.display_order, is_required=EXCLUDED.is_required`,
          [id, f.code, f.label, order, f.required]);
        order += 10;
      }
      /* A changed template reads out every title of this type again, so each
         parcel and each property shows the new wording straight away. */
      let refreshed = 0;
      if (cur && cur.format_template !== template) {
        refreshed = (await c.query(`UPDATE property.parcel SET title_fields = title_fields WHERE title_type_id=$1`, [id])).rowCount || 0;
      }
      return { id, code, refreshed };
    });
  }

  /** The fields a parcel of this type has, checked: the required ones present, and nothing that is not a field. */
  async checkFields(c: any, typeId: string, values: Record<string, any>) {
    const fields = (await c.query(`SELECT code, label, is_required FROM property.title_type_field WHERE title_type_id=$1 ORDER BY display_order`, [typeId])).rows;
    const out: Record<string, string> = {};
    for (const f of fields) {
      const v = String(values?.[f.code] ?? '').trim();
      if (v) out[f.code] = v.slice(0, 60);
      else if (f.is_required) throw new BadRequestException(`Enter the ${f.label}.`);
    }
    return out;
  }

  async get(council: string, code: string) {
    const all = await this.list(council);
    const t = all.find((x) => x.code === String(code || '').toUpperCase());
    if (!t) throw new NotFoundException('There is no such title type.');
    return t;
  }
}
