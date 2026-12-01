import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { hasPermission } from '../auth/auth.decorators';
import { parseCsv } from '../contributions/dc-common';
import { Actor, UUID, text, uuidOrNull } from './itsm.shared';

/* =============================================================================
 * IT SERVICE MANAGEMENT: configuration items and IT assets (build 41; ITSM-04)
 *
 * One register of hardware, software, licences, services, network gear and
 * cloud resources, each with a class and the class's own fields, a lifecycle
 * (on order, in stock, deployed, in repair, retired, disposed), an owner, the
 * person using it, and the links that matter to finance: the purchase order and
 * supplier invoice it came from, the supplier and contract, and, when it is
 * capitalised, the fixed asset in the asset register. The fixed asset register
 * stays the one place depreciation is worked out; the configuration item only
 * points at it.
 *
 * Relationships (runs on, depends on, connected to, used by, installed on) give
 * the dependency map and the impact of something failing.
 *
 * Import: a CSV in the council's own layout, or an export from Microsoft
 * Configuration Manager (SCCM) or Microsoft Intune, matched on serial number so
 * running it again updates rather than duplicates.
 * ===========================================================================*/

const STATUSES = ['on_order', 'in_stock', 'deployed', 'in_repair', 'retired', 'disposed'];
const STATUS_LABEL: Record<string, string> = { on_order: 'On order', in_stock: 'In stock', deployed: 'Deployed', in_repair: 'In repair', retired: 'Retired', disposed: 'Disposed' };
const MOVES: Record<string, string[]> = {
  on_order: ['in_stock', 'deployed', 'disposed'], in_stock: ['deployed', 'in_repair', 'retired', 'disposed'], deployed: ['in_stock', 'in_repair', 'retired'],
  in_repair: ['in_stock', 'deployed', 'retired', 'disposed'], retired: ['disposed', 'in_stock'], disposed: [],
};
const KINDS: Record<string, { label: string; reverse: string }> = {
  runs_on: { label: 'Runs on', reverse: 'Hosts' }, depends_on: { label: 'Depends on', reverse: 'Needed by' },
  connected_to: { label: 'Connected to', reverse: 'Connected to' }, used_by: { label: 'Used by', reverse: 'Uses' }, installed_on: { label: 'Installed on', reverse: 'Has installed' },
};
/** Column names other systems use for the same thing, after parseCsv folds them to lower_snake. */
const COLS: Record<string, string[]> = {
  name: ['name', 'device_name', 'computer_name', 'devicename', 'netbios_name', 'asset_name'],
  serial: ['serial_number', 'serial', 'serialnumber', 'serial_no'],
  manufacturer: ['manufacturer', 'make', 'vendor'],
  model: ['model', 'model_name', 'product'],
  tag: ['asset_tag', 'tag', 'asset_number'],
  user: ['primary_user_upn', 'user_principal_name', 'primary_user_s', 'primary_user', 'last_logon_user', 'assigned_to', 'user_email', 'email'],
  entra: ['azure_ad_device_id', 'entra_device_id', 'aad_device_id', 'microsoft_entra_device_id'],
  location: ['location', 'site', 'office'],
  cls: ['class', 'class_code', 'type', 'device_type', 'chassis_type'],
  status: ['status', 'lifecycle', 'state'],
  cost: ['cost', 'purchase_price', 'price'],
  purchased: ['purchase_date', 'purchased', 'enrolled_date', 'enrollment_date'],
  warranty: ['warranty_expires', 'warranty_end', 'warranty_expiry', 'warranty'],
  os: ['os', 'operating_system', 'os_version'],
};

@Injectable()
export class ItsmCmdbService {
  constructor(private readonly tenant: TenantService) {}

  private can(a: Actor, p: string) { return hasPermission(a?.permissions || [], p); }
  private needAssets(a: Actor) { if (!this.can(a, 'itsm.assets')) throw new ForbiddenException('Changing IT assets needs the IT asset manager permission.'); }

  async list(council: string, q: any = {}) {
    const w: string[] = ['true']; const p: any[] = [];
    const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('$?', `$${p.length}`)); };
    if (q.classId) add('x.class_id = $?', uuidOrNull(q.classId, 'The class'));
    if (q.kind) add('k.kind = $?', String(q.kind));
    if (q.status) add('x.status = $?', String(q.status));
    if (q.assignedUserId) add('x.assigned_user_id = $?', uuidOrNull(q.assignedUserId, 'The person'));
    if (q.warrantyDays) add('x.warranty_expires BETWEEN current_date AND current_date + $?::int', Number(q.warrantyDays));
    if (q.search) { p.push(`%${String(q.search).slice(0, 100)}%`); w.push(`(x.ci_number ILIKE $${p.length} OR x.name ILIKE $${p.length} OR x.serial_number ILIKE $${p.length} OR x.asset_tag ILIKE $${p.length} OR x.device_name ILIKE $${p.length})`); }
    p.push(Math.min(Math.max(Number(q.limit) || 1000, 1), 10000));
    return this.tenant.query(council,
      `SELECT x.id, x.ci_number AS "ciNumber", x.name, x.class_id AS "classId", k.name AS class, k.kind, x.status, x.serial_number AS "serialNumber", x.asset_tag AS "assetTag",
              x.manufacturer, x.model, x.location, x.criticality, x.warranty_expires AS "warrantyExpires", x.cost,
              x.owner_user_id AS "ownerUserId", ou.display_name AS owner, x.assigned_user_id AS "assignedUserId", au.display_name AS "assignedTo",
              x.licence_entitlements AS "licenceEntitlements", x.fixed_asset_id AS "fixedAssetId", fa.asset_number AS "fixedAssetNumber",
              (SELECT count(*)::int FROM property.itsm_record_ci rc JOIN property.itsm_record r ON r.id=rc.record_id WHERE rc.ci_id=x.id AND r.closed_at IS NULL) AS "openRecords"
         FROM property.itsm_ci x JOIN property.itsm_ci_class k ON k.id=x.class_id
         LEFT JOIN platform.app_user ou ON ou.id=x.owner_user_id LEFT JOIN platform.app_user au ON au.id=x.assigned_user_id
         LEFT JOIN property.asset fa ON fa.id=x.fixed_asset_id
        WHERE ${w.join(' AND ')} ORDER BY x.name LIMIT $${p.length}`, p);
  }

  async get(council: string, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('There is no such configuration item.');
    const x = (await this.tenant.query<any>(council,
      `SELECT x.*, k.name AS class_name, k.kind, k.attributes AS class_attributes, ou.display_name AS owner, au.display_name AS assigned_to,
              fa.asset_number AS fixed_asset_number, fa.name AS fixed_asset_name, sup.name AS supplier_name, pc.contract_number, pc.title AS contract_title,
              po.po_number, inv.invoice_number
         FROM property.itsm_ci x JOIN property.itsm_ci_class k ON k.id=x.class_id
         LEFT JOIN platform.app_user ou ON ou.id=x.owner_user_id LEFT JOIN platform.app_user au ON au.id=x.assigned_user_id
         LEFT JOIN property.asset fa ON fa.id=x.fixed_asset_id LEFT JOIN property.ap_creditor sup ON sup.id=x.supplier_id
         LEFT JOIN property.procurement_contract pc ON pc.id=x.contract_id
         LEFT JOIN LATERAL (SELECT po_number FROM property.purchase_order WHERE id=x.po_id) po ON true
         LEFT JOIN LATERAL (SELECT bill_number AS invoice_number FROM property.ap_invoice WHERE id=x.ap_invoice_id) inv ON true
        WHERE x.id=$1`, [id]))[0];
    if (!x) throw new NotFoundException('There is no such configuration item.');
    const relations = await this.tenant.query<any>(council,
      `SELECT r.id, r.kind, (r.from_ci_id=$1) AS outward, o.id AS "otherId", o.ci_number AS "otherNumber", o.name AS "otherName", o.status AS "otherStatus"
         FROM property.itsm_ci_relation r JOIN property.itsm_ci o ON o.id = CASE WHEN r.from_ci_id=$1 THEN r.to_ci_id ELSE r.from_ci_id END
        WHERE r.from_ci_id=$1 OR r.to_ci_id=$1 ORDER BY o.name`, [id]);
    const events = await this.tenant.query(council,
      `SELECT e.kind, e.from_status AS "from", e.to_status AS "to", e.note, e.created_at AS "at", u.display_name AS "by" FROM property.itsm_ci_event e
         LEFT JOIN platform.app_user u ON u.id=e.created_by WHERE e.ci_id=$1 ORDER BY e.created_at DESC LIMIT 200`, [id]);
    const records = await this.tenant.query(council,
      `SELECT r.id, r.reference, r.title, r.record_type AS "recordType", s.label AS status, r.created_at AS "createdAt" FROM property.itsm_record_ci rc
         JOIN property.itsm_record r ON r.id=rc.record_id LEFT JOIN property.itsm_status s ON s.record_type=r.record_type AND s.code=r.status_code
        WHERE rc.ci_id=$1 ORDER BY r.created_at DESC LIMIT 100`, [id]);
    const licence = x.kind === 'licence' ? await this.licenceUse(council, id) : null;
    return { ...x, statusLabel: STATUS_LABEL[x.status], allowedMoves: (MOVES[x.status] || []).map((s) => ({ code: s, label: STATUS_LABEL[s] })),
      relations: relations.map((r: any) => ({ ...r, label: r.outward ? KINDS[r.kind].label : KINDS[r.kind].reverse })), events, records, licence };
  }

  /** Licence entitlements against what is installed or being installed. */
  async licenceUse(council: string, licenceId: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT l.licence_entitlements AS entitlements,
              (SELECT count(*)::int FROM property.itsm_ci_relation x WHERE x.to_ci_id=l.id AND x.kind='installed_on')
            + (SELECT count(*)::int FROM property.itsm_provision p JOIN property.itsm_software s ON s.id=p.software_id WHERE s.licence_ci_id=l.id AND p.status IN ('queued','sent','installing','installed','manual')) AS used
         FROM property.itsm_ci l WHERE l.id=$1`, [licenceId]))[0];
    if (!r) return null;
    return { entitlements: r.entitlements, used: r.used, available: r.entitlements == null ? null : Number(r.entitlements) - Number(r.used), overAllocated: r.entitlements != null && r.used > r.entitlements };
  }

  private async event(c: PoolClient, ciId: string, kind: string, note: string | null, user: string | null, from?: string | null, to?: string | null) {
    await c.query(`INSERT INTO property.itsm_ci_event (ci_id, kind, from_status, to_status, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [ciId, kind, from || null, to || null, note, user]);
  }

  private async attrs(c: PoolClient, classId: string, given: any) {
    const k = (await c.query(`SELECT attributes FROM property.itsm_ci_class WHERE id=$1 AND is_active`, [classId])).rows[0];
    if (!k) throw new BadRequestException('Choose a class for the configuration item.');
    const defs: any[] = Array.isArray(k.attributes) ? k.attributes : [];
    const out: Record<string, any> = {};
    for (const d of defs) {
      const v = given?.[d.key];
      if (v === undefined || v === null || v === '') continue;
      if (d.type === 'number' && !Number.isFinite(Number(v))) throw new BadRequestException(`${d.label} must be a number.`);
      if (d.type === 'date' && !/^\d{4}-\d{2}-\d{2}/.test(String(v))) throw new BadRequestException(`${d.label} must be a date.`);
      if (d.type === 'choice' && Array.isArray(d.options) && !d.options.includes(v)) throw new BadRequestException(`Choose ${d.label} from the list.`);
      out[d.key] = d.type === 'number' ? Number(v) : d.type === 'yesno' ? v === true || v === 'true' : String(v).slice(0, 500);
    }
    return out;
  }

  async save(council: string, actor: Actor, dto: any) {
    this.needAssets(actor);
    const name = text(dto?.name, 200);
    if (!name) throw new BadRequestException('Give the configuration item a name.');
    const classId = uuidOrNull(dto?.classId, 'The class');
    if (!classId) throw new BadRequestException('Choose a class for the configuration item.');
    const id = await this.tenant.withUser(council, actor.id, async (c) => {
      const attributes = await this.attrs(c, classId, dto?.attributes || {});
      const vals = [name, classId, text(dto?.serialNumber, 120), text(dto?.assetTag, 60), text(dto?.manufacturer, 120), text(dto?.model, 120), text(dto?.location, 200),
        uuidOrNull(dto?.ownerUserId, 'The owner'), uuidOrNull(dto?.assignedUserId, 'The person using it'), JSON.stringify(attributes),
        dto?.cost === '' || dto?.cost == null ? null : Number(dto.cost), dto?.purchaseDate || null, uuidOrNull(dto?.poId, 'The purchase order'),
        uuidOrNull(dto?.apInvoiceId, 'The invoice'), uuidOrNull(dto?.fixedAssetId, 'The fixed asset'), uuidOrNull(dto?.supplierId, 'The supplier'),
        uuidOrNull(dto?.contractId, 'The contract'), dto?.warrantyExpires || null, dto?.licenceEntitlements === '' || dto?.licenceEntitlements == null ? null : Math.round(Number(dto.licenceEntitlements)),
        ['low', 'medium', 'high', 'critical'].includes(dto?.criticality) ? dto.criticality : 'medium', text(dto?.deviceName, 120), text(dto?.entraDeviceId, 80), text(dto?.notes, 4000)];
      try {
        if (dto?.id) {
          const cur = (await c.query(`SELECT * FROM property.itsm_ci WHERE id=$1 FOR UPDATE`, [dto.id])).rows[0];
          if (!cur) throw new NotFoundException('There is no such configuration item.');
          await c.query(`UPDATE property.itsm_ci SET name=$2, class_id=$3, serial_number=$4, asset_tag=$5, manufacturer=$6, model=$7, location=$8, owner_user_id=$9, assigned_user_id=$10,
                           attributes=$11::jsonb, cost=$12, purchase_date=$13, po_id=$14, ap_invoice_id=$15, fixed_asset_id=$16, supplier_id=$17, contract_id=$18, warranty_expires=$19,
                           licence_entitlements=$20, criticality=$21, device_name=$22, entra_device_id=$23, notes=$24, updated_at=now() WHERE id=$1`, [dto.id, ...vals]);
          if (cur.assigned_user_id !== vals[8]) await this.event(c, dto.id, 'assigned', vals[8] ? `Given to ${(await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [vals[8]])).rows[0]?.display_name}` : 'Taken back', actor.id);
          else await this.event(c, dto.id, 'updated', 'Details changed', actor.id);
          return dto.id;
        }
        const num = (await c.query(`SELECT meta.next_ref('seq_itsm_ci','CI-',5) AS r`)).rows[0].r;
        const status = STATUSES.includes(dto?.status) ? dto.status : 'in_stock';
        const r = await c.query(`INSERT INTO property.itsm_ci (ci_number, status, name, class_id, serial_number, asset_tag, manufacturer, model, location, owner_user_id, assigned_user_id,
                                   attributes, cost, purchase_date, po_id, ap_invoice_id, fixed_asset_id, supplier_id, contract_id, warranty_expires, licence_entitlements, criticality,
                                   device_name, entra_device_id, notes, created_by)
                                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26) RETURNING id`, [num, status, ...vals, actor.id]);
        await this.event(c, r.rows[0].id, 'created', `Added as ${STATUS_LABEL[status]}`, actor.id, null, status);
        return r.rows[0].id;
      } catch (e: any) {
        if (e?.code === '23505') throw new BadRequestException('Another configuration item already has that serial number.');
        throw e;
      }
    });
    return this.get(council, id);
  }

  /** Move through the lifecycle. Retiring or disposing of something others depend on needs saying so. */
  async setStatus(council: string, actor: Actor, id: string, dto: any) {
    this.needAssets(actor);
    const to = String(dto?.status || '');
    if (!STATUSES.includes(to)) throw new BadRequestException('Choose a lifecycle status.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      const x = (await c.query(`SELECT * FROM property.itsm_ci WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!x) throw new NotFoundException('There is no such configuration item.');
      if (x.status === to) return;
      if (!(MOVES[x.status] || []).includes(to)) throw new BadRequestException(`A ${STATUS_LABEL[x.status].toLowerCase()} item cannot move to ${STATUS_LABEL[to].toLowerCase()}. It can move to: ${(MOVES[x.status] || []).map((s) => STATUS_LABEL[s]).join(', ') || 'nothing'}.`);
      if (['retired', 'disposed'].includes(to)) {
        const deps = (await c.query(`SELECT count(*)::int AS n FROM property.itsm_ci_relation r JOIN property.itsm_ci o ON o.id=r.from_ci_id
                                      WHERE r.to_ci_id=$1 AND r.kind IN ('runs_on','depends_on','installed_on') AND o.status NOT IN ('retired','disposed')`, [id])).rows[0].n;
        if (deps && dto?.confirmDependants !== true) throw new BadRequestException(`${deps} item(s) still run on or depend on this. Confirm to retire it anyway.`);
        if (!text(dto?.note)) throw new BadRequestException(`Say why it is being ${to === 'retired' ? 'retired' : 'disposed of'}.`);
      }
      await c.query(`UPDATE property.itsm_ci SET status=$2, assigned_user_id=CASE WHEN $2 IN ('in_stock','retired','disposed') THEN NULL ELSE assigned_user_id END, updated_at=now() WHERE id=$1`, [id, to]);
      await this.event(c, id, 'status', text(dto?.note, 1000), actor.id, x.status, to);
    });
    return this.get(council, id);
  }

  async relate(council: string, actor: Actor, id: string, dto: any) {
    this.needAssets(actor);
    const other = uuidOrNull(dto?.otherId, 'The other item');
    const kind = String(dto?.kind || '');
    if (!KINDS[kind]) throw new BadRequestException('Choose how the items are related.');
    if (!other || other === id) throw new BadRequestException('Choose a different item to relate to.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      const [from, to] = dto?.reverse === true ? [other, id] : [id, other];
      // A dependency must not loop back on itself.
      if (kind !== 'connected_to') {
        const loop = (await c.query(`WITH RECURSIVE up(id) AS (SELECT $1::uuid UNION SELECT r.to_ci_id FROM property.itsm_ci_relation r JOIN up ON r.from_ci_id=up.id WHERE r.kind <> 'connected_to')
                                      SELECT 1 FROM up WHERE id=$2 LIMIT 1`, [to, from])).rowCount;
        if (loop) throw new BadRequestException('That would make a loop: the other item already depends on this one.');
      }
      await c.query(`INSERT INTO property.itsm_ci_relation (from_ci_id, to_ci_id, kind, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [from, to, kind, actor.id]);
      const names = (await c.query(`SELECT (SELECT ci_number FROM property.itsm_ci WHERE id=$1) AS a, (SELECT ci_number FROM property.itsm_ci WHERE id=$2) AS b`, [from, to])).rows[0];
      await this.event(c, from, 'relation', `${KINDS[kind].label} ${names.b}`, actor.id);
      await this.event(c, to, 'relation', `${KINDS[kind].reverse} ${names.a}`, actor.id);
      if (kind === 'installed_on') {
        const lic = (await c.query(`SELECT k.kind, x.licence_entitlements FROM property.itsm_ci x JOIN property.itsm_ci_class k ON k.id=x.class_id WHERE x.id=$1`, [to])).rows[0];
        void lic;
      }
    });
    return this.get(council, id);
  }

  async unrelate(council: string, actor: Actor, id: string, relationId: string) {
    this.needAssets(actor);
    await this.tenant.withUser(council, actor.id, async (c) => {
      const r = (await c.query(`SELECT * FROM property.itsm_ci_relation WHERE id=$1 AND (from_ci_id=$2 OR to_ci_id=$2)`, [relationId, id])).rows[0];
      if (!r) throw new NotFoundException('That relationship was not found.');
      await c.query(`DELETE FROM property.itsm_ci_relation WHERE id=$1`, [relationId]);
      await this.event(c, r.from_ci_id, 'relation', `Relationship removed (${KINDS[r.kind].label.toLowerCase()})`, actor.id);
      await this.event(c, r.to_ci_id, 'relation', `Relationship removed (${KINDS[r.kind].reverse.toLowerCase()})`, actor.id);
    });
    return this.get(council, id);
  }

  /**
   * The dependency map around one item (two steps each way), and its impact: every
   * item that runs on, depends on or is installed on it, however far up, the
   * catalogue services built on those, and the open records against any of them.
   */
  async graph(council: string, id: string, depth = 2) {
    if (!UUID.test(String(id))) throw new NotFoundException('There is no such configuration item.');
    const d = Math.min(Math.max(Number(depth) || 2, 1), 4);
    const edges = await this.tenant.query<any>(council,
      `WITH RECURSIVE near(id, lvl) AS (
          SELECT $1::uuid, 0
          UNION SELECT CASE WHEN r.from_ci_id=near.id THEN r.to_ci_id ELSE r.from_ci_id END, near.lvl + 1
            FROM property.itsm_ci_relation r JOIN near ON (r.from_ci_id=near.id OR r.to_ci_id=near.id) WHERE near.lvl < $2)
       SELECT DISTINCT r.id, r.from_ci_id AS "from", r.to_ci_id AS "to", r.kind FROM property.itsm_ci_relation r
        WHERE r.from_ci_id IN (SELECT id FROM near) AND r.to_ci_id IN (SELECT id FROM near)`, [id, d]);
    const ids = [...new Set([id, ...edges.flatMap((e: any) => [e.from, e.to])])];
    const nodes = await this.tenant.query<any>(council,
      `SELECT x.id, x.ci_number AS "ciNumber", x.name, k.kind, k.name AS class, x.status, x.criticality,
              (SELECT count(*)::int FROM property.itsm_record_ci rc JOIN property.itsm_record r ON r.id=rc.record_id WHERE rc.ci_id=x.id AND r.closed_at IS NULL) AS "openRecords"
         FROM property.itsm_ci x JOIN property.itsm_ci_class k ON k.id=x.class_id WHERE x.id = ANY($1::uuid[])`, [ids]);
    return { centre: id, nodes, edges: edges.map((e: any) => ({ ...e, label: KINDS[e.kind]?.label })), impact: await this.impact(council, id) };
  }

  async impact(council: string, id: string) {
    const affected = await this.tenant.query<any>(council,
      `WITH RECURSIVE up(id, lvl) AS (
          SELECT $1::uuid, 0
          UNION SELECT r.from_ci_id, up.lvl + 1 FROM property.itsm_ci_relation r JOIN up ON r.to_ci_id = up.id
           WHERE r.kind IN ('runs_on','depends_on','installed_on') AND up.lvl < 10)
       SELECT x.id, x.ci_number AS "ciNumber", x.name, k.name AS class, x.criticality, min(up.lvl)::int AS distance
         FROM up JOIN property.itsm_ci x ON x.id=up.id JOIN property.itsm_ci_class k ON k.id=x.class_id
        WHERE up.id <> $1 AND x.status NOT IN ('retired','disposed') GROUP BY x.id, x.ci_number, x.name, k.name, x.criticality ORDER BY distance, x.name`, [id]);
    const all = [id, ...affected.map((a: any) => a.id)];
    const services = await this.tenant.query(council, `SELECT id, code, name FROM property.itsm_catalogue_service WHERE ci_id = ANY($1::uuid[]) AND is_active ORDER BY name`, [all]);
    const users = (await this.tenant.query<any>(council, `SELECT count(DISTINCT assigned_user_id)::int AS n FROM property.itsm_ci WHERE id = ANY($1::uuid[]) AND assigned_user_id IS NOT NULL`, [all]))[0].n;
    const open = await this.tenant.query(council,
      `SELECT DISTINCT r.id, r.reference, r.title, r.record_type AS "recordType" FROM property.itsm_record_ci rc JOIN property.itsm_record r ON r.id=rc.record_id
        WHERE rc.ci_id = ANY($1::uuid[]) AND r.closed_at IS NULL ORDER BY r.reference LIMIT 100`, [all]);
    return { affected, services, users, openRecords: open };
  }

  /** Make a configuration item from a fixed asset in the asset register, keeping the link. */
  async fromFixedAsset(council: string, actor: Actor, dto: any) {
    this.needAssets(actor);
    const assetId = uuidOrNull(dto?.fixedAssetId, 'The fixed asset');
    const a = (await this.tenant.query<any>(council, `SELECT id, asset_number, name, acquisition_cost, acquisition_date, location, source_po_id, source_ap_invoice_id FROM property.asset WHERE id=$1`, [assetId]))[0];
    if (!a) throw new NotFoundException('That fixed asset was not found.');
    const dup = (await this.tenant.query<any>(council, `SELECT ci_number FROM property.itsm_ci WHERE fixed_asset_id=$1`, [a.id]))[0];
    if (dup) throw new BadRequestException(`Fixed asset ${a.asset_number} is already configuration item ${dup.ci_number}.`);
    return this.save(council, actor, { name: dto?.name || a.name, classId: dto?.classId, cost: a.acquisition_cost, purchaseDate: a.acquisition_date ? String(a.acquisition_date).slice(0, 10) : null,
      location: a.location, fixedAssetId: a.id, poId: a.source_po_id, apInvoiceId: a.source_ap_invoice_id, serialNumber: dto?.serialNumber, status: 'deployed' });
  }

  // ---------------------------------------------------------------------------
  //  Import
  // ---------------------------------------------------------------------------
  /**
   * Import a CSV: the council's own, or an export from SCCM or Intune. Rows are
   * matched on serial number (then Entra device ID, then name for items with no
   * serial); a match is updated, anything else is added. People are matched on
   * email or user principal name. dryRun reports what would happen and changes
   * nothing. Nothing is deleted: an item missing from the file stays as it is.
   */
  async importCsv(council: string, actor: Actor, dto: any) {
    this.needAssets(actor);
    const csv = String(dto?.csv || '');
    if (!csv.trim()) throw new BadRequestException('Attach the CSV file to import.');
    if (csv.length > 20_000_000) throw new BadRequestException('The file is too large. Split it into files of under 20 MB.');
    const rows = parseCsv(csv);
    if (!rows.length) throw new BadRequestException('The file has no rows under its heading row.');
    if (rows.length > 20000) throw new BadRequestException('Import up to 20,000 rows at a time.');
    const source = ['sccm', 'intune', 'csv'].includes(dto?.source) ? dto.source : 'csv';
    const dryRun = dto?.dryRun !== false;
    const pick = (r: Record<string, string>, k: string) => { for (const c of COLS[k]) if (r[c]) return r[c]; return ''; };
    const result = { source, dryRun, rows: rows.length, added: 0, updated: 0, skipped: 0, errors: [] as { row: number; message: string }[], unmatchedUsers: [] as string[] };
    const run = async (c: PoolClient) => {
      const classes = (await c.query(`SELECT id, code, name FROM property.itsm_ci_class WHERE is_active`)).rows;
      const defaultClass = classes.find((k: any) => k.id === dto?.classId) || classes.find((k: any) => k.code === (source === 'csv' ? 'LAPTOP' : 'LAPTOP'));
      const users = new Map<string, string>();
      for (const u of (await c.query(`SELECT id, lower(email) AS email, lower(COALESCE(username, '')) AS username FROM platform.app_user`)).rows) {
        if (u.email) users.set(u.email, u.id); if (u.username) users.set(u.username, u.id);
      }
      const unmatched = new Set<string>();
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]; const line = i + 2;
        const name = pick(r, 'name'); const serial = pick(r, 'serial'); const entra = pick(r, 'entra');
        if (!name && !serial) { result.skipped++; result.errors.push({ row: line, message: 'No name and no serial number.' }); continue; }
        const clsText = pick(r, 'cls').toLowerCase();
        const cls = classes.find((k: any) => k.code.toLowerCase() === clsText || k.name.toLowerCase() === clsText)
          || (/(laptop|notebook|portable)/.test(clsText) ? classes.find((k: any) => k.code === 'LAPTOP')
          : /(desktop|tower|workstation)/.test(clsText) ? classes.find((k: any) => k.code === 'DESKTOP')
          : /(phone|mobile|ios|android|tablet|ipad)/.test(clsText + ' ' + pick(r, 'os').toLowerCase()) ? classes.find((k: any) => k.code === 'MOBILE')
          : /server/.test(clsText) ? classes.find((k: any) => k.code === 'SERVER') : null) || defaultClass;
        if (!cls) { result.skipped++; result.errors.push({ row: line, message: 'No class could be chosen. Choose a default class for the import.' }); continue; }
        const who = pick(r, 'user').toLowerCase().replace(/^.*\\/, '');
        let userId: string | null = null;
        if (who) { userId = users.get(who) || users.get(who.split('@')[0]) || null; if (!userId) unmatched.add(who); }
        const status = STATUSES.includes(pick(r, 'status').toLowerCase().replace(/\s+/g, '_')) ? pick(r, 'status').toLowerCase().replace(/\s+/g, '_') : (userId ? 'deployed' : 'in_stock');
        const cost = pick(r, 'cost') ? Number(pick(r, 'cost').replace(/[$,]/g, '')) : null;
        const date = (v: string) => { if (!v) return null; const m = v.match(/^(\d{4})-(\d{2})-(\d{2})/) || v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (!m) return null; return m[0].includes('/') ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : m[0]; };
        const match = (serial ? (await c.query(`SELECT id, status, assigned_user_id FROM property.itsm_ci WHERE lower(serial_number)=lower($1)`, [serial])).rows[0] : null)
          || (entra ? (await c.query(`SELECT id, status, assigned_user_id FROM property.itsm_ci WHERE lower(entra_device_id)=lower($1)`, [entra])).rows[0] : null)
          || (!serial && name ? (await c.query(`SELECT id, status, assigned_user_id FROM property.itsm_ci WHERE serial_number IS NULL AND (lower(device_name)=lower($1) OR lower(name)=lower($1)) LIMIT 1`, [name])).rows[0] : null);
        try {
          await c.query('SAVEPOINT row_import');
          if (match) {
            await c.query(`UPDATE property.itsm_ci SET name=COALESCE(NULLIF($2,''), name), manufacturer=COALESCE(NULLIF($3,''), manufacturer), model=COALESCE(NULLIF($4,''), model),
                             asset_tag=COALESCE(NULLIF($5,''), asset_tag), assigned_user_id=COALESCE($6, assigned_user_id), entra_device_id=COALESCE(NULLIF($7,''), entra_device_id),
                             location=COALESCE(NULLIF($8,''), location), device_name=COALESCE(NULLIF($9,''), device_name), warranty_expires=COALESCE($10, warranty_expires),
                             serial_number=COALESCE(serial_number, NULLIF($11,'')), updated_at=now() WHERE id=$1`,
              [match.id, name, pick(r, 'manufacturer'), pick(r, 'model'), pick(r, 'tag'), userId, entra, pick(r, 'location'), name, date(pick(r, 'warranty')), serial]);
            await this.event(c, match.id, 'import', `Updated from ${source === 'sccm' ? 'an SCCM export' : source === 'intune' ? 'an Intune export' : 'a CSV import'}`, actor.id);
            result.updated++;
          } else {
            const num = (await c.query(`SELECT meta.next_ref('seq_itsm_ci','CI-',5) AS r`)).rows[0].r;
            const ins = await c.query(`INSERT INTO property.itsm_ci (ci_number, name, class_id, status, serial_number, asset_tag, manufacturer, model, assigned_user_id, location,
                                         cost, purchase_date, warranty_expires, device_name, entra_device_id, attributes, created_by)
                                       VALUES ($1,$2,$3,$4,NULLIF($5,''),NULLIF($6,''),NULLIF($7,''),NULLIF($8,''),$9,NULLIF($10,''),$11,$12,$13,NULLIF($14,''),NULLIF($15,''),$16::jsonb,$17) RETURNING id`,
              [num, name || serial, cls.id, status, serial, pick(r, 'tag'), pick(r, 'manufacturer'), pick(r, 'model'), userId, pick(r, 'location'),
                Number.isFinite(cost as number) ? cost : null, date(pick(r, 'purchased')), date(pick(r, 'warranty')), name, entra,
                JSON.stringify(pick(r, 'os') ? { os: pick(r, 'os') } : {}), actor.id]);
            await this.event(c, ins.rows[0].id, 'import', `Added from ${source === 'sccm' ? 'an SCCM export' : source === 'intune' ? 'an Intune export' : 'a CSV import'}`, actor.id, null, status);
            result.added++;
          }
          await c.query('RELEASE SAVEPOINT row_import');
        } catch (e: any) {
          await c.query('ROLLBACK TO SAVEPOINT row_import');
          result.skipped++;
          result.errors.push({ row: line, message: e?.code === '23505' ? 'The serial number appears twice.' : String(e?.message || e).slice(0, 200) });
        }
      }
      result.unmatchedUsers = [...unmatched].slice(0, 200);
      if (dryRun) throw new DryRunDone();
    };
    try { await this.tenant.withUser(council, actor.id, run); } catch (e) { if (!(e instanceof DryRunDone)) throw e; }
    result.errors = result.errors.slice(0, 500);
    return result;
  }

  async exportCsv(council: string) {
    const rows = await this.list(council, { limit: 10000 });
    const head = ['CI number', 'Name', 'Class', 'Status', 'Serial number', 'Asset tag', 'Manufacturer', 'Model', 'Location', 'Owner', 'Assigned to', 'Warranty expires', 'Cost', 'Fixed asset'];
    const cell = (v: any) => { const s = v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return [head.join(','), ...rows.map((r: any) => [r.ciNumber, r.name, r.class, STATUS_LABEL[r.status], r.serialNumber, r.assetTag, r.manufacturer, r.model, r.location, r.owner, r.assignedTo, r.warrantyExpires, r.cost, r.fixedAssetNumber].map(cell).join(','))].join('\r\n') + '\r\n';
  }

  /** Fixed assets not yet linked, for "make from a fixed asset". */
  async unlinkedFixedAssets(council: string, search?: string) {
    return this.tenant.query(council,
      `SELECT a.id, a.asset_number AS "assetNumber", a.name, a.acquisition_cost AS cost FROM property.asset a
        WHERE NOT EXISTS (SELECT 1 FROM property.itsm_ci x WHERE x.fixed_asset_id=a.id) AND a.disposed_date IS NULL
          AND ($1::text IS NULL OR a.asset_number ILIKE '%'||$1||'%' OR a.name ILIKE '%'||$1||'%') ORDER BY a.asset_number LIMIT 50`, [text(search, 60)]);
  }
}

class DryRunDone extends Error {}
export { STATUSES as CI_STATUSES, STATUS_LABEL as CI_STATUS_LABEL, KINDS as CI_RELATION_KINDS };
