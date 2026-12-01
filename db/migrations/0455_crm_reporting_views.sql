-- =============================================================================
-- 0455  CRM REPORTING VIEWS FOR POWER BI (BTC-SPEC-CRM-001, Appendix A)
--
-- The reporting schema (0331) is what a council analyst connects Power BI to.
-- It had service requests, but not the lookups that make a request readable
-- (its type, status and category were bare ids), and nothing of the CRM work
-- since: complaints, the contact centre, service levels and surveys.
--
-- A whole table is the wrong shape for those. A complaint carries the
-- complainant's own words and contact details, and a restricted complaint is
-- restricted precisely so that only named officers read it; a call carries the
-- caller's number. So the catalogue gains an optional COLUMN LIST, and a view
-- built from one publishes those columns and nothing else, still minus the
-- names reporting.excluded() refuses everywhere. A view with no list behaves
-- exactly as before.
--
-- Published, and why each is safe to publish:
--   sr_status, sr_request_type, sr_category, complaint_category
--       reference data: what the ids in the other views mean.
--   complaint      reference, kind, category, stage, channel, dates, outcome
--                  code. No subject, description, findings, remedy, contact
--                  details, customer, property or officer: a restricted
--                  complaint counts in a total and tells the reader nothing else.
--   cc_call        queue, direction, agent, times, duration, how the caller was
--                  matched, status. No caller number, customer or recording.
--   sr_sla_event   which request, which target, when due and when fired.
--   sr_survey      which request and type, when sent and answered, the score
--                  and whether it was low. Not the free-text answers.
-- =============================================================================
ALTER TABLE reporting.catalogue ADD COLUMN IF NOT EXISTS columns text[];
COMMENT ON COLUMN reporting.catalogue.columns IS
  'When set, the view publishes only these columns (still minus reporting.excluded). When null, every column the table has.';

INSERT INTO reporting.catalogue (view_name, source, description, columns) VALUES
  ('sr_status',          'property.sr_status',          'Service request statuses: what service_request.status_id means.',
     ARRAY['id','code','name','stage','is_open','is_final','stops_clock','is_active','sort_order']),
  ('sr_request_type',    'property.sr_request_type',    'Service request types: what service_request.type_id means, with their service levels.',
     ARRAY['id','code','name','category_id','kind','response_minutes','sla_minutes','org_unit_id','action_group_id','is_public','is_active','sort_order']),
  ('sr_category',        'property.sr_category',        'Service request categories.',
     ARRAY['id','code','name','is_active','sort_order']),
  ('complaint_category', 'property.complaint_category', 'Complaint categories.',
     ARRAY['id','code','name','applies_to','is_restricted','is_public','org_unit_id','is_active','sort_order']),
  ('complaint',          'property.complaint',          'Complaints and feedback: volumes, stages, channels, timeliness and outcomes. No complainant, no content.',
     ARRAY['id','reference_number','kind','category_id','org_unit_id','stage','channel','lodged_by','is_restricted','received_at','ack_due_at','acknowledged_at','due_at','closed_at','outcome','outcome_at','is_review','parent_id','referred_body_id','referred_at','deleted_at','created_at']),
  ('cc_call',            'property.cc_call',            'Contact centre calls: queues, agents, answer and handling times. No caller number or customer.',
     ARRAY['id','provider','direction','queue','agent_id','agent_name','user_id','started_at','answered_at','ended_at','duration_s','match_kind','wrap_up','status','created_at']),
  ('sr_sla_event',       'property.sr_sla_event',       'Service level warnings and breaches raised on requests.',
     ARRAY['id','request_id','target','kind','due_at','fired_at','priority_from','priority_to']),
  ('sr_survey',          'property.sr_survey',          'Surveys after a request: sent, answered and scored. Not the answers themselves.',
     ARRAY['id','request_id','type_id','action_group_id','status','sent_at','expires_at','responded_at','score','is_low','created_at'])
ON CONFLICT (view_name) DO UPDATE SET source = EXCLUDED.source, description = EXCLUDED.description, columns = EXCLUDED.columns;

CREATE OR REPLACE FUNCTION reporting.rebuild_views() RETURNS TABLE (view_name text, columns integer, skipped text)
LANGUAGE plpgsql AS $$
DECLARE
  r record; cols text; n int;
BEGIN
  FOR r IN SELECT c.view_name, c.source, c.columns AS only FROM reporting.catalogue c ORDER BY c.view_name LOOP
    IF to_regclass(r.source) IS NULL THEN
      view_name := r.view_name; columns := 0; skipped := 'source table does not exist'; RETURN NEXT; CONTINUE;
    END IF;
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum), count(*)
      INTO cols, n
      FROM pg_attribute a
     WHERE a.attrelid = r.source::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND NOT reporting.excluded(a.attname)
       AND (r.only IS NULL OR a.attname = ANY (r.only));
    IF n = 0 THEN
      view_name := r.view_name; columns := 0; skipped := 'none of the listed columns exist'; RETURN NEXT; CONTINUE;
    END IF;
    EXECUTE format('DROP VIEW IF EXISTS reporting.%I', r.view_name);
    EXECUTE format('CREATE VIEW reporting.%I AS SELECT %s FROM %s', r.view_name, cols, r.source);
    EXECUTE format('COMMENT ON VIEW reporting.%I IS %L', r.view_name,
      (SELECT description FROM reporting.catalogue WHERE catalogue.view_name = r.view_name));
    view_name := r.view_name; columns := n; skipped := NULL; RETURN NEXT;
  END LOOP;
END $$;

SELECT * FROM reporting.rebuild_views();

DO $$
BEGIN
  BEGIN
    GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO lgerp_reporting;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'The grants to lgerp_reporting could not be made by this connection (%).', SQLERRM;
  END;
END $$;
