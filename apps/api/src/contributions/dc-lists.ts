/* =============================================================================
 * THE CONTRIBUTIONS LISTS IN THE QUERY BUILDER (BTC-SPEC-DC-01: DC-16).
 *
 * Nine curated sources, one per standard report, so each report can be filtered
 * and saved in the Query Builder and sent by Scheduled Reports. Each is written
 * against the same tables and the same arithmetic as the report screen, and
 * migration 0462 publishes a list of the same name over each one.
 *
 * Read with planning.view, the permission the Developer Contributions screens
 * ask for (see dataPermissionForSource in lowcode.query.ts).
 * ===========================================================================*/
import type { Resolved } from '../lowcode/lowcode.query';

const m = (key: string, label: string, expr: string, type = 'number') => ({ key, label, expr, type });
const t = (key: string, label: string, expr: string) => ({ key, label, expr });
const d = (key: string, label: string, expr: string) => ({ key, label, expr, type: 'date' });

export const DC_CURATED: Record<string, Resolved> = {
  dc_received: {
    code: 'dc_received', label: 'Contributions: received by plan and period',
    from: `property.contribution_levy l JOIN property.contribution_plan pl ON pl.id = l.plan_id
           LEFT JOIN property.da_application a ON a.id = l.application_id`,
    columns: {
      plan: t('plan', 'Plan', 'pl.code'), levy: t('levy', 'Levy', 'l.levy_number'), application: t('application', 'Application', 'a.application_number'),
      description: t('description', 'Contribution', 'l.description'), paid: d('paid', 'Paid', 'l.paid_date'),
      levied: m('levied', 'Levied', 'l.amount'), received: m('received', 'Received', 'COALESCE(l.paid_amount, l.amount)'),
      t1_receipt: t('t1_receipt', 'TechnologyOne receipt', 'l.t1_receipt_number'), status: t('status', 'Status', 'l.status'),
    },
  },
  dc_outstanding_by_development: {
    code: 'dc_outstanding_by_development', label: 'Contributions: outstanding by development',
    from: `property.contribution_levy l JOIN property.contribution_plan pl ON pl.id = l.plan_id
           LEFT JOIN property.da_application a ON a.id = l.application_id
           LEFT JOIN property.property pp ON pp.id = COALESCE(l.property_id, a.property_id)`,
    columns: {
      application: t('application', 'Application', 'a.application_number'), developer: t('developer', 'Developer', 'a.applicant_name'),
      property: t('property', 'Property', 'pp.formatted_address'), plan: t('plan', 'Plan', 'pl.code'), levy: t('levy', 'Levy', 'l.levy_number'),
      status: t('status', 'Status', 'l.status'), due: d('due', 'Due', 'l.due_date'), outstanding: m('outstanding', 'Outstanding', 'l.amount'),
      days_past_due: m('days_past_due', 'Days past due', 'GREATEST(current_date - l.due_date, 0)'),
    },
  },
  dc_restricted_balances: {
    code: 'dc_restricted_balances', label: 'Contributions: restricted balances by plan',
    from: `property.contribution_plan pl CROSS JOIN LATERAL property.contribution_plan_position(pl.id) pos`,
    columns: {
      plan: t('plan', 'Plan', 'pl.code'), name: t('name', 'Name', 'pl.name'), catchment: t('catchment', 'Catchment', 'pl.catchment'),
      received: m('received', 'Received', 'pos.received'), interest: m('interest', 'Interest', 'pos.interest'), spent: m('spent', 'Spent', 'pos.spent'),
      held: m('held', 'Held (restricted)', 'pos.held'), committed: m('committed', 'Committed to works', 'pos.committed'),
      outstanding: m('outstanding', 'Outstanding', 'pos.outstanding'),
    },
  },
  dc_expenditure_by_project: {
    code: 'dc_expenditure_by_project', label: 'Contributions: expenditure by infrastructure project',
    from: `property.contribution_expenditure e JOIN property.contribution_plan pl ON pl.id = e.plan_id
           LEFT JOIN property.infrastructure_project pr ON pr.id = e.project_id`,
    columns: {
      project: t('project', 'Project', 'pr.code'), project_name: t('project_name', 'Project name', 'pr.name'),
      t1_project: t('t1_project', 'TechnologyOne project', 'pr.t1_project_number'), plan: t('plan', 'Plan drawn', 'pl.code'),
      spent_on: d('spent_on', 'Spent', 'e.spent_date'), description: t('description', 'Description', 'e.description'),
      reference: t('reference', 'Reference', 'e.reference'), amount: m('amount', 'Amount', 'e.amount'),
    },
  },
  dc_works_delivery: {
    code: 'dc_works_delivery', label: 'Contributions: works schedule and delivery status',
    from: `property.contribution_work w JOIN property.contribution_plan pl ON pl.id = w.plan_id
           LEFT JOIN property.infrastructure_project pr ON pr.id = w.project_id`,
    columns: {
      plan: t('plan', 'Plan', 'pl.code'), ref: t('ref', 'Ref', 'w.work_ref'), work: t('work', 'Work', 'w.description'),
      project: t('project', 'Project', 'pr.code'), programmed: t('programmed', 'Programmed', 'w.programme_year'),
      current_year: t('current_year', 'Current year', 'COALESCE(w.revised_year, w.programme_year)'), status: t('status', 'Status', 'w.status'),
      contribution_funded: m('contribution_funded', 'Contribution-funded', 'w.contribution_funded'),
    },
  },
  dc_obligations: {
    code: 'dc_obligations', label: 'Contributions: planning agreement obligations',
    from: `property.planning_agreement_obligation o JOIN property.planning_agreement ag ON ag.id = o.agreement_id`,
    columns: {
      agreement: t('agreement', 'Agreement', 'ag.reference'), obligation: t('obligation', 'Obligation', 'o.reference'),
      type: t('type', 'Type', 'o.obligation_type'), description: t('description', 'Description', 'o.description'),
      trigger: t('trigger', 'Trigger', 'o.trigger_type'), due: d('due', 'Due', 'o.due_date'), status: t('status', 'Status', 'o.status'),
      value: m('value', 'Value', 'o.value'), received: m('received', 'Received', 'o.received_amount'), accepted: m('accepted', 'Accepted at', 'o.accepted_value'),
    },
  },
  dc_securities: {
    code: 'dc_securities', label: 'Contributions: securities held',
    from: `property.contribution_security s LEFT JOIN property.planning_agreement ag ON ag.id = s.agreement_id`,
    columns: {
      security: t('security', 'Security', 's.security_number'), type: t('type', 'Type', 's.security_type'), issuer: t('issuer', 'Issuer', 's.issuer'),
      agreement: t('agreement', 'Agreement', 'ag.reference'), expires: d('expires', 'Expires', 's.expiry_date'), status: t('status', 'Status', 's.status'),
      original: m('original', 'Original', 's.original_amount'), held: m('held', 'Held', 's.held_amount'), location: t('location', 'Held at', 's.held_location'),
    },
  },
  dc_forecast_vs_actual: {
    code: 'dc_forecast_vs_actual', label: 'Contributions: forecast against actual',
    from: `property.contribution_forecast_snapshot fs
           CROSS JOIN LATERAL jsonb_to_recordset(fs.lines) AS fl("planId" uuid, "planCode" text, "financialYear" text, source text, amount numeric)`,
    columns: {
      forecast_saved: d('forecast_saved', 'Forecast saved', 'fs.saved_on'), forecast_label: t('forecast_label', 'Forecast', 'fs.label'),
      plan: t('plan', 'Plan', 'fl."planCode"'), year: t('year', 'Year', 'fl."financialYear"'), source: t('source', 'Source', 'fl.source'),
      forecast: m('forecast', 'Forecast', 'fl.amount'),
      actual: m('actual', 'Actual', `(SELECT COALESCE(sum(COALESCE(l.paid_amount, l.amount)),0) FROM property.contribution_levy l
          WHERE l.plan_id = fl."planId" AND l.status = 'paid' AND fl.source = 'total'
            AND l.paid_date BETWEEN to_date(left(fl."financialYear", 4) || '-07-01', 'YYYY-MM-DD') AND to_date(left(fl."financialYear", 4) || '-07-01', 'YYYY-MM-DD') + interval '1 year' - interval '1 day')`),
    },
  },
  dc_reconciliation: {
    code: 'dc_reconciliation', label: 'Contributions: reconciliation with TechnologyOne by month',
    from: `property.contribution_plan pl
           CROSS JOIN LATERAL generate_series(date_trunc('month', current_date) - interval '23 months', date_trunc('month', current_date), interval '1 month') AS mo(m)`,
    columns: {
      plan: t('plan', 'Plan', 'pl.code'), month: d('month', 'Month', 'mo.m::date'), account: t('account', 'Reserve account', 'pl.reserve_account_code'),
      register: m('register', 'Register movement', `(SELECT COALESCE(sum(COALESCE(l.paid_amount, l.amount)),0) FROM property.contribution_levy l WHERE l.plan_id = pl.id AND l.status = 'paid' AND date_trunc('month', l.paid_date) = mo.m)
          - (SELECT COALESCE(sum(e.amount),0) FROM property.contribution_expenditure e WHERE e.plan_id = pl.id AND date_trunc('month', e.spent_date) = mo.m)`),
      technologyone: m('technologyone', 'TechnologyOne movement', `(SELECT COALESCE(sum(x.amount),0) FROM property.contribution_t1_ledger_line x WHERE x.account_code = pl.reserve_account_code AND date_trunc('month', x.txn_date) = mo.m)`),
    },
  },
};
