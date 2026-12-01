import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { DcInsightService } from './dc-insight.service';
import { round2, todayYmd, addDays, addMonths, fyBounds, fyLabel, fyRange } from './dc-common';

/* =============================================================================
 * THE DEMONSTRATION DATA SET (BTC-SPEC-DC-01: DC-18).
 *
 * Three contribution plans (two s7.11 catchments and a s7.12 levy), twenty
 * developments at different stages, two planning agreements with mixed
 * obligations and a bank guarantee, eight infrastructure projects with mixed
 * funding, three years of receipts and expenditure, and a forecast, so every
 * screen in the specification has something meaningful on it.
 *
 * WHO MAY LOAD IT, AND WHERE. Only on the demonstration council (code DEMO), or
 * where the server is started with LGERP_DEMO_DATA=allow, and only by someone
 * with planning.config, and only once. A real council's register is never
 * touched by this: twenty invented development applications in a live DA
 * register would be twenty records somebody has to explain.
 *
 * Every invented record is named so it reads as demonstration data (application
 * numbers DA-DEMO-0001 onwards, plan codes beginning DEMO), and nothing is
 * posted to the general ledger: past receipts are recorded as paid on their
 * dates without journals, which is what a council migrating its history in has
 * too. Branding and localities are the council's own, from its settings.
 * ===========================================================================*/

@Injectable()
export class DcDemoService {
  constructor(private readonly tenant: TenantService, private readonly insight: DcInsightService) {}

  async status(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT demo_loaded_at AS "loadedAt" FROM property.contribution_settings WHERE id=1`);
    return { loadedAt: s?.loadedAt || null, allowed: this.allowed(council) };
  }
  private allowed(council: string) {
    return String(council).toUpperCase() === 'DEMO' || String(process.env.LGERP_DEMO_DATA || '').toLowerCase() === 'allow';
  }

  async load(council: string, user: string | null, officerName: string | null) {
    if (!this.allowed(council)) throw new ForbiddenException('The demonstration data set loads only on the demonstration council. A real council\'s registers are never filled with invented records.');
    const st = await this.status(council);
    if (st.loadedAt) throw new BadRequestException(`The demonstration data set was loaded on ${new Date(st.loadedAt).toISOString().slice(0, 10)} and is not loaded twice.`);
    const today = todayYmd();
    const fy = fyBounds();
    const y0 = fy.startYear;
    const result = await this.tenant.withUser(council, user, async (c) => {
      const one = async (sql: string, p: any[] = []) => (await c.query(sql, p)).rows[0];
      const all = async (sql: string, p: any[] = []) => (await c.query(sql, p)).rows;
      const seq = async (code: string) => (await one(`SELECT meta.next_sequence_value($1) AS v`, [code])).v as string;

      /* The index series: three and a half years of quarters, so indexation has
         something to work on. Only quarters the council has not entered. */
      for (let i = 15; i >= 0; i--) {
        const d = new Date(Date.UTC(y0 - 3, 0, 1)); d.setUTCMonth(d.getUTCMonth() + (15 - i) * 3);
        const pd = d.toISOString().slice(0, 10);
        if (pd > today) break;
        await c.query(`INSERT INTO property.contribution_index (period_date, label, index_value) VALUES ($1,$2,$3) ON CONFLICT (period_date) DO NOTHING`,
          [pd, `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`, round2(120 + (15 - i) * 1.05)]);
      }

      // ---- plans ----------------------------------------------------------
      const plan = async (code: string, name: string, type: string, catchment: string | null, reserve: string) =>
        (await one(`INSERT INTO property.contribution_plan (code, name, plan_type, adopted_date, description, income_account_code, catchment, reserve_account_code,
                       expenditure_account_code, expected_spend_years, created_by, updated_by)
                    VALUES ($1,$2,$3,$4,$5,'4500',$6,$7,'5900',5,$8,$8) RETURNING id`,
          [code, name, type, `${y0 - 6}-07-01`, `Demonstration plan. ${name}.`, catchment, reserve, user])).id as string;
      const pN = await plan('DEMO-N11', 'Northern Catchment Local Infrastructure Contributions Plan', 's7.11', 'Northern', '3911');
      const pS = await plan('DEMO-S11', 'Southern Catchment Local Infrastructure Contributions Plan', 's7.11', 'Southern', '3912');
      const p12 = await plan('DEMO-712', 'Section 7.12 Fixed Development Consent Levy Plan', 's7.12', null, '3913');
      const rate = async (planId: string, code: string, desc: string, basis: string, amount: number, order: number) =>
        (await one(`INSERT INTO property.contribution_rate (plan_id, code, description, basis, amount, unit_label, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [planId, code, desc, basis, amount, basis === 'per_lot' ? 'per lot' : basis === 'per_dwelling' ? 'per dwelling' : basis === 'percent_cost' ? '% of cost' : null, order])).id as string;
      const rNos = await rate(pN, 'OS', 'Open space and recreation', 'per_dwelling', 12500, 10);
      const rNrd = await rate(pN, 'RD', 'Local roads and traffic', 'per_lot', 8400, 20);
      await rate(pN, 'COM', 'Community facilities', 'per_dwelling', 3200, 30);
      const rSos = await rate(pS, 'OS', 'Open space and recreation', 'per_dwelling', 10800, 10);
      const rSdr = await rate(pS, 'DR', 'Stormwater and drainage', 'per_lot', 6500, 20);
      const r12 = await rate(p12, 'LEVY', 'Fixed development consent levy', 'percent_cost', 1, 10);
      await c.query(`INSERT INTO property.contribution_condition_rule (match_text, rate_id, quantity_from) VALUES ('open space and recreation contribution', $1, 'dwellings')`, [rNos]);

      // ---- projects -------------------------------------------------------
      const proj = async (code: string, name: string, cls: string, loc: string, cost: number, ps: string, pc: string, status: string, t1: string) =>
        (await one(`INSERT INTO property.infrastructure_project (code, t1_project_number, name, asset_class, location, estimated_cost, estimate_date, indexation_basis,
                       planned_start, planned_completion, status, responsible_officer_id, created_by, updated_by)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,'cpi',$8,$9,$10,$11,$11,$11) RETURNING id`,
          [code, t1, name, cls, loc, cost, `${y0 - 1}-03-01`, ps, pc, status, user])).id as string;
      const P1 = await proj('DEMO-IP01', 'Northern Sports Fields', 'Open space', 'Northern growth area', 4200000, `${y0}-02-01`, `${y0 + 2}-06-30`, 'design', 'J7101');
      const P2 = await proj('DEMO-IP02', 'Ridge Road and Valley Drive Roundabout', 'Roads', 'Ridge Road', 1850000, `${y0 - 1}-10-01`, `${y0}-03-31`, 'construction', 'J7102');
      const P3 = await proj('DEMO-IP03', 'Southern Basin Stormwater Detention', 'Stormwater', 'Southern catchment', 2600000, `${y0 + 1}-01-01`, `${y0 + 2}-12-31`, 'planned', 'J7103');
      const P4 = await proj('DEMO-IP04', 'Riverside Shared Path Stage 2', 'Transport', 'Riverside', 980000, `${y0 - 2}-07-01`, `${y0 - 1}-06-30`, 'construction', 'J7104');
      const P5 = await proj('DEMO-IP05', 'Hilltop Community Centre Extension', 'Community facilities', 'Hilltop', 3100000, `${y0 + 2}-07-01`, `${y0 + 4}-06-30`, 'proposed', 'J7105');
      const P6 = await proj('DEMO-IP06', 'Northern Playground Renewal', 'Open space', 'Northern', 200000, `${y0 - 3}-07-01`, `${y0 - 2}-06-30`, 'completed', 'J7106');
      const P7 = await proj('DEMO-IP07', 'Southern Collector Road Upgrade', 'Roads', 'Southern', 2250000, `${y0 + 1}-07-01`, `${y0 + 3}-06-30`, 'planned', 'J7107');
      const P8 = await proj('DEMO-IP08', 'Town Centre Public Domain Works', 'Public domain', 'Town centre', 1500000, `${y0}-09-01`, `${y0 + 1}-12-31`, 'design', 'J7108');
      await c.query(`UPDATE property.infrastructure_project SET actual_start=planned_start, actual_completion=planned_completion WHERE id=$1`, [P6]);

      // ---- works schedules, tied to projects --------------------------------
      const work = async (planId: string, ref: string, desc: string, cat: string, cost: number, funded: number, year: string, status: string, project: string | null, revised?: string) =>
        (await one(`INSERT INTO property.contribution_work (plan_id, work_ref, description, category, estimated_cost, contribution_funded, other_funding, programme_year,
                       revised_year, revised_reason, revised_by_name, revised_at, status, project_id, commenced_on, completed_on, created_by)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
          [planId, ref, desc, cat, cost, funded, round2(cost - funded), year, revised || null, revised ? 'Land acquisition took longer than planned' : null,
           revised ? (officerName || 'Demonstration officer') : null, revised ? new Date() : null, status, project,
           status === 'commenced' || status === 'completed' ? `${year.slice(0, 4)}-09-01` : null,
           status === 'completed' ? `${Number(year.slice(0, 4)) + 1}-05-30` : null, user])).id as string;
      const yr = (d: number) => fyLabel(y0 + d);
      const wN1 = await work(pN, 'N-OS-01', 'Northern Sports Fields: playing surfaces and lighting', 'open_space', 4200000, 2520000, yr(1), 'planned', P1);
      const wN2 = await work(pN, 'N-RD-01', 'Ridge Road and Valley Drive roundabout', 'roads', 1850000, 1295000, yr(-1), 'commenced', P2);
      const wN3 = await work(pN, 'N-OS-02', 'Northern playground renewal', 'open_space', 200000, 200000, yr(-3), 'completed', P6);
      await work(pN, 'N-COM-01', 'Northern library and community hub fit-out', 'community_facilities', 1600000, 1600000, yr(4), 'planned', null);
      await work(pN, 'N-RD-02', 'Ridge Road footpath links', 'roads', 300000, 300000, yr(-2), 'planned', null, yr(0));
      const wS1 = await work(pS, 'S-DR-01', 'Southern basin stormwater detention', 'drainage', 2600000, 1820000, yr(2), 'planned', P3);
      const wS2 = await work(pS, 'S-RD-01', 'Southern collector road upgrade', 'roads', 2250000, 1350000, yr(2), 'planned', P7);
      const wS3 = await work(pS, 'S-OS-01', 'Riverside shared path stage 2', 'open_space', 980000, 686000, yr(-2), 'commenced', P4);
      await work(pS, 'S-OS-02', 'Southern district park embellishment', 'open_space', 5400000, 5400000, yr(3), 'planned', null);
      const w12 = await work(p12, 'L-PD-01', 'Town centre public domain works', 'other', 1500000, 900000, yr(1), 'planned', P8);
      await work(p12, 'L-COM-01', 'Hilltop community centre extension', 'community_facilities', 3100000, 1550000, yr(3), 'planned', P5);

      // ---- planning agreements --------------------------------------------
      const cust = await all(`SELECT id, full_name FROM property.customer ORDER BY created_at LIMIT 4`);
      const props = await all(`SELECT p.id, (SELECT parcel_id FROM property.property_parcel x WHERE x.property_id=p.id LIMIT 1) AS parcel_id
                                 FROM property.property p WHERE p.status='active' ORDER BY p.property_number LIMIT 20`);
      const A1 = (await one(`INSERT INTO property.planning_agreement (reference, title, agreement_type, status, exhibition_start, exhibition_end, resolution_date, resolution_ref,
                               executed_date, registered_date, registration_dealing, total_value, description, public_summary, responsible_officer_id, created_by, updated_by)
                             VALUES ($1,'Riverside Estate Voluntary Planning Agreement','vpa','registered',$2,$3,$4,'Item 9.2',$5,$6,'AT123456',$7,$8,$9,$10,$10,$10) RETURNING id`,
        [await seq('PLANNING_AGREEMENT_NUMBER'), `${y0 - 2}-08-01`, `${y0 - 2}-08-29`, `${y0 - 2}-10-14`, `${y0 - 2}-11-20`, `${y0 - 1}-01-15`, 2150000,
         'Demonstration agreement. The developer pays a monetary contribution, dedicates the riverside open space and builds the Ridge Road roundabout.',
         'A monetary contribution of $850,000, dedication of 2.4 ha of riverside open space and construction of the Ridge Road roundabout.', user])).id as string;
      const A2 = (await one(`INSERT INTO property.planning_agreement (reference, title, agreement_type, status, exhibition_start, exhibition_end, resolution_date,
                               executed_date, total_value, description, responsible_officer_id, created_by, updated_by)
                             VALUES ($1,'Hilltop Town Centre Works Agreement','works_agreement','executed',$2,$3,$4,$5,$6,$7,$8,$8,$8) RETURNING id`,
        [await seq('PLANNING_AGREEMENT_NUMBER'), `${y0 - 1}-09-01`, `${y0 - 1}-09-29`, `${y0 - 1}-11-10`, `${y0 - 1}-12-05`, 1300000,
         'Demonstration agreement. Public domain works in the town centre and a monetary contribution to the community centre extension.', user])).id as string;
      for (const [a, ref] of [[A1, 'Riverside'], [A2, 'Hilltop']] as Array<[string, string]>) {
        const ev = await all(`SELECT status, executed_date, registered_date FROM property.planning_agreement WHERE id=$1`, [a]);
        await c.query(`INSERT INTO property.planning_agreement_event (agreement_id, from_status, to_status, event_date, detail, officer_id, officer_name)
                       VALUES ($1,NULL,'draft',$2,'Agreement recorded',$3,$4), ($1,'draft','executed',$2,$5,$3,$4)`,
          [a, ev[0].executed_date, user, officerName, `${ref} agreement executed`]);
        if (ev[0].registered_date) await c.query(`INSERT INTO property.planning_agreement_event (agreement_id, from_status, to_status, event_date, detail, officer_id, officer_name)
                                                  VALUES ($1,'executed','registered',$2,'Registered on title AT123456',$3,$4)`, [a, ev[0].registered_date, user, officerName]);
      }
      await c.query(`INSERT INTO property.planning_agreement_party (agreement_id, role, customer_id, party_name, abn) VALUES
                       ($1,'developer',NULL,'Riverside Estates Pty Ltd','51824753556'), ($1,'council',NULL,'The Council',NULL),
                       ($1,'public_authority',NULL,'Transport for NSW',NULL), ($2,'developer',$3,COALESCE($4,'Hilltop Developments Pty Ltd'),NULL), ($2,'council',NULL,'The Council',NULL)`,
        [A1, A2, cust[0]?.id || null, cust[0]?.full_name || null]);
      await c.query(`INSERT INTO property.planning_agreement_plan (agreement_id, plan_id, treatment, notes) VALUES
                       ($1,$2,'offset','The roundabout offsets the roads rate.'), ($3,$4,'additional',NULL), ($3,$5,'excluded','The s7.12 levy does not apply to the agreement land.')`,
        [A1, pN, A2, pS, p12]);

      // ---- twenty developments ------------------------------------------------
      const st = async (code: string) => (await one(`SELECT id FROM property.da_status WHERE code=$1`, [code]))?.id || null;
      const S = { approved: await st('approved'), lodged: await st('lodged'), assess: await st('under_assessment'), notif: await st('on_notification') };
      const devNames = ['Riverside Estates Pty Ltd', 'Hilltop Developments Pty Ltd', 'Valley Homes Pty Ltd', 'Northgate Living', 'Southbank Projects', 'Greenfield Partners'];
      const apps: any[] = [];
      for (let i = 1; i <= 20; i++) {
        const stage = i <= 14 ? 'approved' : i <= 16 ? 'notif' : i <= 18 ? 'assess' : 'lodged';
        const detYearsAgo = i <= 14 ? Math.floor((i - 1) / 5) : null;
        const det = detYearsAgo == null ? null : addDays(`${y0 - detYearsAgo}-08-15`, (i * 23) % 200);
        const dw = [12, 6, 24, 3, 40, 8, 2, 16, 5, 30, 10, 4, 20, 14, 18, 9, 7, 26, 11, 3][i - 1];
        const lots = i % 3 === 0 ? dw : 0;
        const cost = dw * 420000;
        const pr = props.length ? props[(i - 1) % props.length] : null;
        const app = (await one(`INSERT INTO property.da_application (application_number, category, source, property_id, applicant_name, description, estimated_cost,
                                  number_of_dwellings, number_of_lots, status_id, lodged_date, determination, determination_date, consent_date, created_by, updated_by)
                                VALUES ($1,'development','portal',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,$12) RETURNING id`,
          [`DA-DEMO-${String(i).padStart(4, '0')}`, pr?.id || null, devNames[i % devNames.length],
           `${dw} dwelling${lots ? ` subdivision into ${lots} lots` : ' residential development'} (demonstration)`, cost, dw, lots || null,
           S[stage as keyof typeof S], det ? addDays(det, -95) : addDays(today, -20 - i), stage === 'approved' ? 'approved' : null, det, user])).id;
        if (pr?.id) await c.query(`INSERT INTO property.da_application_property (application_id, property_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [app, pr.id]);
        apps.push({ id: app, i, det, dw, lots, cost, propertyId: pr?.id || null, parcelId: pr?.parcel_id || null, approved: stage === 'approved' });
      }
      await c.query(`INSERT INTO property.planning_agreement_application (agreement_id, application_id) VALUES ($1,$2), ($1,$3), ($4,$5)`, [A1, apps[0].id, apps[5].id, A2, apps[1].id]);
      for (const a of [apps[0], apps[5]]) if (a.propertyId) await c.query(`INSERT INTO property.planning_agreement_land (agreement_id, property_id, parcel_id) VALUES ($1,$2,$3)`, [A1, a.propertyId, a.parcelId]);
      if (apps[1].propertyId) await c.query(`INSERT INTO property.planning_agreement_land (agreement_id, property_id, parcel_id) VALUES ($1,$2,$3)`, [A2, apps[1].propertyId, apps[1].parcelId]);

      // ---- obligations and a bank guarantee ---------------------------------
      const obl = async (a: string, seqN: number, ref: string, type: string, desc: string, value: number, trig: string, status: string, extra: any = {}) =>
        (await one(`INSERT INTO property.planning_agreement_obligation (agreement_id, seq, reference, obligation_type, description, value, indexation_basis, index_base_date,
                       trigger_type, due_date, expected_date, status, triggered_date, plan_id, project_id, application_id, pay_reference, received_amount, received_date,
                       delivered_date, inspected_date, accepted_date, accepted_value, accepted_by_name, handover_date, created_by, updated_by)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$26) RETURNING id`,
          [a, seqN, ref, type, desc, value, type === 'monetary' ? 'cpi' : 'none', extra.base || null, trig, extra.due || null, extra.expected || null, status,
           extra.triggered || null, extra.plan || null, extra.project || null, extra.app || null, type === 'monetary' ? ref : null, extra.received || 0,
           extra.receivedDate || null, extra.delivered || null, extra.inspected || null, extra.accepted || null, extra.acceptedValue ?? null,
           extra.accepted ? officerName || 'Demonstration officer' : null, extra.accepted || null, user])).id as string;
      const a1ref = (await one(`SELECT reference FROM property.planning_agreement WHERE id=$1`, [A1])).reference;
      const a2ref = (await one(`SELECT reference FROM property.planning_agreement WHERE id=$1`, [A2])).reference;
      const o11 = await obl(A1, 1, `${a1ref}-01`, 'monetary', 'Monetary contribution towards the Northern Sports Fields', 850000, 'construction_certificate', 'due',
        { base: `${y0 - 2}-11-20`, due: addDays(today, 40), triggered: addDays(today, -20), plan: pN, project: P1, app: apps[0].id });
      await obl(A1, 2, `${a1ref}-02`, 'land', 'Dedication of 2.4 ha of riverside open space', 600000, 'subdivision_certificate', 'accepted',
        { delivered: `${y0 - 1}-05-10`, inspected: `${y0 - 1}-05-20`, accepted: `${y0}-08-04`, acceptedValue: 600000 });
      const o13 = await obl(A1, 3, `${a1ref}-03`, 'works', 'Construction of the Ridge Road and Valley Drive roundabout', 700000, 'occupation_certificate', 'not_triggered', { project: P2, app: apps[5].id });
      await obl(A2, 1, `${a2ref}-01`, 'works', 'Town centre public domain works (paving, trees and lighting)', 900000, 'by_date', 'due', { due: addDays(today, 75), project: P8 });
      await obl(A2, 2, `${a2ref}-02`, 'monetary', 'Contribution to the Hilltop community centre extension', 400000, 'by_date', 'paid',
        { base: `${y0 - 1}-12-05`, due: `${y0}-09-30`, triggered: `${y0}-09-30`, plan: p12, project: P5, received: 400000, receivedDate: `${y0}-09-12` });
      await c.query(`UPDATE property.planning_agreement SET status='partly_delivered' WHERE id=$1`, [A1]);
      await c.query(`INSERT INTO property.planning_agreement_event (agreement_id, from_status, to_status, event_date, detail, officer_id, officer_name)
                     VALUES ($1,'registered','partly_delivered',$2,'Riverside open space accepted',$3,$4)`, [A1, `${y0}-08-04`, user, officerName]);
      const sec1 = (await one(`INSERT INTO property.contribution_security (security_number, security_type, issuer, issuer_reference, original_amount, held_amount, received_date,
                                  expiry_date, held_location, status, agreement_id, obligation_id, purpose, created_by, updated_by)
                                VALUES ($1,'bank_guarantee','Commonwealth Bank of Australia','BG-4471029',400000,400000,$2,$3,'Finance safe, drawer 2','held',$4,$5,$6,$7,$7) RETURNING id`,
        [await seq('CONTRIB_SECURITY_NUMBER'), `${y0 - 2}-11-25`, addDays(today, 45), A1, o13, 'Security for the roundabout works until practical completion', user])).id;
      const sec2 = (await one(`INSERT INTO property.contribution_security (security_number, security_type, issuer, original_amount, held_amount, received_date, expiry_date,
                                  held_location, status, agreement_id, purpose, created_by, updated_by)
                                VALUES ($1,'cash',NULL,150000,90000,$2,NULL,'Trust account','partly_released',$3,'Cash bond for the public domain works defects period',$4,$4) RETURNING id`,
        [await seq('CONTRIB_SECURITY_NUMBER'), `${y0 - 1}-12-10`, A2, user])).id;
      await c.query(`INSERT INTO property.contribution_security_event (security_id, kind, amount, event_date, held_after, approver_id, approver_name, reason) VALUES
                       ($1,'lodged',400000,$3,400000,$5,$6,'Security received'),
                       ($2,'lodged',150000,$4,150000,$5,$6,'Security received'),
                       ($2,'partial_release',60000,$7,90000,$5,$6,'Stage 1 paving accepted')`,
        [sec1, sec2, `${y0 - 2}-11-25`, `${y0 - 1}-12-10`, user, officerName || 'Demonstration officer', `${y0}-08-20`]);

      // ---- levies over three years ------------------------------------------
      let levied = 0; let paidCount = 0;
      const lev = async (a: any, planId: string, rateId: string, desc: string, basis: string, qty: number, unit: number, amount: number, status: string, paid?: string, due?: string, trig = 'construction_certificate') => {
        const n = await seq('CONTRIB_LEVY_NUMBER');
        levied++; if (status === 'paid') paidCount++;
        return (await one(`INSERT INTO property.contribution_levy (application_id, plan_id, rate_id, description, basis, quantity, unit_amount, amount, status, levied_date, paid_date,
                              index_factor, paid_amount, levy_number, pay_reference, property_id, parcel_id, due_trigger, due_date, created_by, updated_by)
                            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$15,$16,$17,$18,$19,$19) RETURNING id`,
          [a.id, planId, rateId, desc, basis, qty, unit, amount, status, a.det, paid || null, paid ? 1.035 : null, paid ? round2(amount * 1.035) : null,
           n, a.propertyId, a.parcelId, trig, due || (paid ? paid : null), user])).id as string;
      };
      const outstandingIds: string[] = [];
      for (const a of apps.filter((x) => x.approved)) {
        const north = a.i % 2 === 1;
        const planId = north ? pN : pS;
        const osRate = north ? rNos : rSos; const osAmt = north ? 12500 : 10800;
        const lotRate = north ? rNrd : rSdr; const lotAmt = north ? 8400 : 6500;
        const ageYears = Math.floor((a.i - 1) / 5);
        const paid = ageYears >= 1 || a.i % 5 === 1;
        const paidDate = paid ? addDays(a.det, 120 + (a.i % 4) * 30) : undefined;
        const realPaid = paidDate && paidDate <= today ? paidDate : undefined;
        if (a.i === 2) continue; // the excluded-plan agreement application: no s7.12 levy
        const id1 = await lev(a, planId, osRate, `Open space and recreation (${a.dw} dwellings)`, 'per_dwelling', a.dw, osAmt, round2(a.dw * osAmt), realPaid ? 'paid' : 'outstanding', realPaid,
          realPaid ? undefined : a.i % 4 === 0 ? addDays(today, -95) : a.i % 4 === 1 ? addDays(today, -40) : a.i % 4 === 2 ? addDays(today, 60) : undefined);
        if (!realPaid) outstandingIds.push(id1);
        if (a.lots) {
          const id2 = await lev(a, planId, lotRate, `${north ? 'Local roads' : 'Drainage'} (${a.lots} lots)`, 'per_lot', a.lots, lotAmt, round2(a.lots * lotAmt), realPaid ? 'paid' : 'outstanding', realPaid,
            realPaid ? undefined : addDays(today, -65), 'subdivision_certificate');
          if (!realPaid) outstandingIds.push(id2);
        }
        if (a.i % 3 === 1) await lev(a, p12, r12, 'Section 7.12 levy (1% of cost)', 'percent_cost', 1, 1, round2(a.cost * 0.01), realPaid ? 'paid' : 'outstanding', realPaid);
      }
      /* One levy deferred, one on instalments. */
      if (outstandingIds[0]) await c.query(`INSERT INTO property.contribution_levy_arrangement (levy_id, kind, deferred_until, approved_by_name, reason, created_by)
                                            VALUES ($1,'deferred',$2,$3,'Deferred to the subdivision certificate under the council''s deferral policy',$4)`,
        [outstandingIds[0], addDays(today, 120), officerName || 'Demonstration officer', user]);
      if (outstandingIds[1]) await c.query(`INSERT INTO property.contribution_levy_arrangement (levy_id, kind, instalments, first_due, interval_months, approved_by_name, reason, created_by)
                                            VALUES ($1,'instalments',4,$2,3,$3,'Four quarterly instalments agreed',$4)`, [outstandingIds[1], addDays(today, -30), officerName || 'Demonstration officer', user]);

      /* Certificates on four consents, and two levies proposed from a consent. */
      for (const a of apps.filter((x) => x.approved).slice(0, 4)) {
        await c.query(`INSERT INTO property.contribution_trigger_event (application_id, event_type, event_date, certificate_number, source) VALUES ($1,'construction_certificate',$2,$3,'t1') ON CONFLICT DO NOTHING`,
          [a.id, addDays(a.det, 60), `CC-DEMO-${a.i}`]);
      }
      const pend = apps.find((x) => x.i === 15);
      if (pend) {
        await c.query(`UPDATE property.da_application SET determination='approved', determination_date=$2, consent_date=$2, status_id=$3 WHERE id=$1`, [pend.id, addDays(today, -12), S.approved]);
        const cond = (await one(`INSERT INTO property.da_condition (application_id, seq, condition_number, category, title, text)
                                 VALUES ($1,1,'C41','contributions','Section 7.11 contributions','Prior to the issue of a construction certificate, pay the open space and recreation contribution under the Northern Catchment plan.') RETURNING id`, [pend.id])).id;
        await c.query(`INSERT INTO property.contribution_levy_proposal (application_id, condition_id, plan_id, rate_id, quantity, base_amount, indexed_amount, index_factor, source)
                       VALUES ($1,$2,$3,$4,$5,$6,$6,1,'t1')`, [pend.id, cond, pN, rNos, pend.dw, round2(pend.dw * 12500)]);
        const cond2 = (await one(`INSERT INTO property.da_condition (application_id, seq, condition_number, category, title, text)
                                  VALUES ($1,2,'C42','contributions','Section 7.11 contributions','Pay the local roads contribution per lot.') RETURNING id`, [pend.id])).id;
        await c.query(`INSERT INTO property.contribution_levy_proposal (application_id, condition_id, plan_id, rate_id, quantity, base_amount, indexed_amount, index_factor, source)
                       VALUES ($1,$2,$3,$4,$5,$6,$6,1,'t1')`, [pend.id, cond2, pN, rNrd, Math.max(1, pend.lots || 4), round2(Math.max(1, pend.lots || 4) * 8400)]);
      }

      /* A subdivision: the first development's parcel becomes three lots, and its
         levies follow the land onto each of them. */
      const parent = apps[2];
      let childLots = 0;
      if (parent.parcelId) {
        const tt = (await one(`SELECT id FROM property.title_type WHERE code='DP'`))?.id || null;
        for (let k = 1; k <= 3; k++) {
          const num = await seq('PARCEL_NUMBER');
          const child = (await one(`INSERT INTO property.parcel (parcel_number, title_type_id, title_fields, jurisdiction, status, created_by, updated_by)
                                    VALUES ($1,$2,$3,'NSW','active',$4,$4) RETURNING id`, [num, tt, JSON.stringify({ lot: String(100 + k), plan: '1290001' }), user])).id;
          await c.query(`INSERT INTO property.contribution_parcel_lineage (parent_parcel_id, child_parcel_id, registered_on, plan_number, source) VALUES ($1,$2,$3,'DP1290001','manual')`,
            [parent.parcelId, child, addDays(today, -60)]);
          childLots++;
        }
      }

      // ---- three years of expenditure, interest and project spending ----------
      const exp = async (planId: string, desc: string, amount: number, date: string, workId: string | null, project: string | null, ref: string) =>
        c.query(`INSERT INTO property.contribution_expenditure (plan_id, description, amount, spent_date, reference, work_id, project_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [planId, desc, amount, date, ref, workId, project, user]);
      await exp(pN, 'Northern playground renewal: construction', 180000, `${y0 - 3}-11-20`, wN3, P6, 'INV-30411');
      await exp(pN, 'Northern playground renewal: practical completion', 20000, `${y0 - 2}-03-14`, wN3, P6, 'INV-30988');
      await exp(pN, 'Ridge Road roundabout: design and approvals', 65000, `${y0 - 1}-11-02`, wN2, P2, 'INV-31702');
      await exp(pN, 'Ridge Road roundabout: civil works claim 1', 120000, addDays(today, -50), wN2, P2, 'INV-32250');
      await exp(pS, 'Riverside shared path stage 2: construction', 320000, `${y0 - 1}-04-18`, wS3, P4, 'INV-31120');
      await exp(pS, 'Southern basin: concept design', 68000, `${y0 - 1}-09-05`, wS1, P3, 'INV-31540');
      await exp(p12, 'Town centre public domain: detailed design', 96000, `${y0}-08-28`, w12, P8, 'INV-32011');
      for (const [planId, base] of [[pN, 41000], [pS, 27000], [p12, 9500]] as Array<[string, number]>) {
        for (let d = 3; d >= 1; d--) {
          await c.query(`INSERT INTO property.contribution_interest (plan_id, financial_year, amount, earned_date, created_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (plan_id, financial_year) DO NOTHING`,
            [planId, fyLabel(y0 - d), round2(base * (1 + (3 - d) * 0.12)), `${y0 - d + 1}-06-30`, user]);
        }
      }
      // project funding: P1 is 60 / 20 / 20
      const fund = async (p: string, src: string, fy: string, amount: number, planId: string | null, agreementId: string | null, ref?: string) =>
        c.query(`INSERT INTO property.infrastructure_project_funding (project_id, source_type, plan_id, agreement_id, source_reference, financial_year, amount, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [p, src, planId, agreementId, ref || null, fy, amount, user]);
      await fund(P1, 's7_11', yr(1), 1512000, pN, null); await fund(P1, 's7_11', yr(2), 1008000, pN, null);
      await fund(P1, 'planning_agreement', yr(1), 840000, null, A1); await fund(P1, 'grant', yr(1), 840000, null, null, 'NSW Office of Sport grant');
      await fund(P2, 's7_11', yr(0), 1295000, pN, null); await fund(P2, 'planning_agreement', yr(0), 555000, null, A1);
      await fund(P3, 's7_11', yr(2), 1820000, pS, null); await fund(P3, 'grant', yr(2), 780000, null, null, 'Floodplain management grant');
      await fund(P4, 's7_11', yr(-1), 686000, pS, null); await fund(P4, 'grant', yr(-1), 294000, null, null, 'Active transport grant');
      await fund(P5, 's7_12', yr(3), 1550000, p12, null); await fund(P5, 'planning_agreement', yr(3), 400000, null, A2); await fund(P5, 'loan', yr(3), 1150000, null, null, 'TCorp loan');
      await fund(P6, 's7_11', yr(-3), 200000, pN, null);
      await fund(P7, 's7_11', yr(2), 1350000, pS, null); await fund(P7, 'general_revenue', yr(2), 900000, null, null, 'Roads capital program');
      await fund(P8, 's7_12', yr(1), 900000, p12, null); await fund(P8, 'works_in_kind', yr(1), 600000, null, null, 'Hilltop works agreement');

      // ---- TechnologyOne: receipts, ledger lines, a balance ---------------------
      const paidRecent = await all(`SELECT l.id, l.levy_number, l.paid_date, l.paid_amount, l.plan_id FROM property.contribution_levy l
                                     WHERE l.plan_id = ANY($1) AND l.status='paid' ORDER BY l.paid_date DESC LIMIT 6`, [[pN, pS, p12]]);
      let r = 0;
      for (const l of paidRecent.slice(0, 3)) {
        r++;
        await c.query(`UPDATE property.contribution_levy SET t1_receipt_number=$2 WHERE id=$1`, [l.id, `R-DEMO-${8800 + r}`]);
        await c.query(`INSERT INTO property.contribution_t1_receipt (receipt_number, receipt_date, amount, pay_reference, channel, status, levy_id, matched_at)
                       VALUES ($1,$2,$3,$4,'cashier','matched',$5,now())`, [`R-DEMO-${8800 + r}`, l.paid_date, l.paid_amount, l.levy_number, l.id]);
      }
      await c.query(`INSERT INTO property.contribution_t1_receipt (receipt_number, receipt_date, amount, pay_reference, channel, status, note)
                     VALUES ('R-DEMO-8899',$1,1250,'CL999999','bpay','exception','No levy or obligation carries the reference CL999999.')`, [addDays(today, -3)]);
      const reserve: Record<string, string> = { [pN]: '3911', [pS]: '3912', [p12]: '3913' };
      for (const l of paidRecent) {
        await c.query(`INSERT INTO property.contribution_t1_ledger_line (account_code, txn_date, amount, reference, t1_journal, description) VALUES ($1,$2,$3,$4,$5,'Contribution receipt')
                       ON CONFLICT DO NOTHING`, [reserve[l.plan_id], l.paid_date, l.paid_amount, l.levy_number, `JNL-DEMO-${String(l.levy_number).slice(2)}`]);
      }
      await c.query(`INSERT INTO property.contribution_t1_ledger_line (account_code, txn_date, amount, reference, t1_journal, description)
                     VALUES ('3911',$1,1250,'UNKNOWN-1','JNL-DEMO-9001','Receipt with no contributions reference') ON CONFLICT DO NOTHING`, [addDays(today, -3)]);

      // ---- the forecast: base, low and high, and last year's saved forecast ----
      const base = (await one(`SELECT id FROM property.contribution_forecast_scenario WHERE kind='base' ORDER BY created_at LIMIT 1`))?.id
        || (await one(`INSERT INTO property.contribution_forecast_scenario (name, kind, index_pct, created_by) VALUES ('Base','base',3.0,$1) RETURNING id`, [user])).id;
      for (const [planId, dw, lots] of [[pN, 140, 60], [pS, 95, 40], [p12, 60, 0]] as Array<[string, number, number]>) {
        for (const [k, y] of fyRange(10).entries()) {
          const g = 1 + Math.sin(k / 2) * 0.15;
          await c.query(`INSERT INTO property.contribution_growth_assumption (scenario_id, plan_id, financial_year, dwellings, lots, notes, created_by, updated_by)
                         VALUES ($1,$2,$3,$4,$5,'Demonstration growth from the council''s housing strategy',$6,$6) ON CONFLICT DO NOTHING`,
            [base, planId, y, Math.round(dw * g), Math.round(lots * g), user]);
        }
      }
      for (const [name, kind, f, pct] of [['Low growth', 'low', 0.7, 2.5], ['High growth', 'high', 1.3, 3.5]] as Array<[string, string, number, number]>) {
        const id = (await one(`INSERT INTO property.contribution_forecast_scenario (name, kind, index_pct, notes, created_by) VALUES ($1,$2,$3,'Demonstration scenario',$4)
                               ON CONFLICT (name) DO UPDATE SET kind=EXCLUDED.kind RETURNING id`, [name, kind, pct, user])).id;
        await c.query(`INSERT INTO property.contribution_growth_assumption (scenario_id, plan_id, financial_year, dwellings, lots, notes, created_by, updated_by)
                       SELECT $1, plan_id, financial_year, round(dwellings*$3), round(lots*$3), notes, $4, $4 FROM property.contribution_growth_assumption
                        WHERE scenario_id=$2 AND plan_id = ANY($5) ON CONFLICT DO NOTHING`, [id, base, f, user, [pN, pS, p12]]);
      }
      await c.query(`UPDATE property.contribution_settings SET demo_loaded_at=now() WHERE id=1`);
      return { plans: 3, applications: apps.length, levies: levied, paid: paidCount, agreements: 2, obligations: 5, securities: 2, projects: 8, childLots, base, pN, pS, p12 };
    });
    /* Last year's forecast, saved as it would have been in June: the actual
       receipts of the year now gone, at the margin a forecast usually misses by,
       and the years ahead as they stand today. */
    const f = await this.insight.forecast(council, { scenarioId: result.base });
    const prev = fyLabel(y0 - 1);
    const lines: any[] = [];
    for (const p of f.plans.filter((x: any) => x.id)) {
      const b = fyBounds(prev);
      const actual = await this.insight.receiptsIn(council, b.start, b.end, { planId: p.id });
      lines.push({ planId: p.id, planCode: p.code, financialYear: prev, source: 'total', amount: round2(actual * 1.12) });
      for (const y of f.years) lines.push({ planId: p.id, planCode: p.code, financialYear: y, source: 'total', amount: round2(Number(p.total[y]) * 0.92) });
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.contribution_forecast_snapshot (scenario_id, scenario_name, label, saved_on, lines, saved_by, saved_by_name)
       VALUES ($1,'Base',$2,$3,$4,$5,$6)`, [result.base, `Base forecast June ${y0}`, `${y0}-06-20`, JSON.stringify(lines), user, officerName]));
    return { loaded: true, ...result, lastYearsForecast: `Base forecast June ${y0}` };
  }

  /** The period an officer would reconcile on the demonstration data. */
  reconcilePeriod() {
    const t = todayYmd();
    return { from: addMonths(t, -36), to: t };
  }
}
