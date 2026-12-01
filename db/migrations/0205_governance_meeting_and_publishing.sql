-- =============================================================================
-- 0205 — Council Meeting Management: the MEETING, the MINUTES and what is
--        published from them.
--
-- Migration 0204 got a report authorised. This one takes it through the agenda,
-- the chamber and the minutes, and then out to the public — which is where the
-- module's sharpest failure mode lives, so most of this file is about that.
--
-- ---- THE CONFIDENTIAL SPLIT, WHICH IS THE THING TO GET RIGHT ---------------
-- §6.4: a report flagged confidential under the relevant grounds causes the
-- system to "automatically produce a split public/confidential version of the
-- agenda and minutes so governance staff never have to manually redact a
-- document under deadline pressure". Read the other way round, the failure this
-- prevents is a council publishing a personnel matter, a legal advice or a
-- tender price to its website. That is the worst thing this module can do, and
-- it is treated here with the seriousness resident privacy is treated with
-- elsewhere in LGERP.
--
-- The enforcement is structural and has three parts:
--
--  1. ONE PREDICATE, WRITTEN ONCE. The three views at the bottom of this file —
--     v_public_agenda_item, v_public_resolution, v_public_minute_item — are the
--     only definition of "may the public see this". Every public endpoint reads
--     THROUGH them. No service anywhere writes `is_confidential = false` by
--     hand, because a predicate repeated in eleven places is a predicate that
--     will one day be right in ten of them.
--
--  2. THE VIEWS RE-DERIVE, THEY DO NOT TRUST A FLAG. Each one joins back to the
--     report and to the meeting and re-checks. An agenda item is public only if
--     the item is not confidential AND its report is not confidential AND the
--     agenda has actually been published. Two independent facts have to agree.
--
--  3. A CASCADE, SO THEY CANNOT DISAGREE. Flagging a report confidential AFTER
--     it is already on an agenda is a real thing that happens (legal advice
--     arrives on the Friday). The trigger below propagates the flag — and the
--     closure ground — to every agenda item, resolution and minute item that
--     descends from that report, in the same transaction.
--
-- WHERE IT WOULD BREAK, said plainly: nothing here can tell that a confidential
-- FACT has been typed into a public item's text. If an officer writes the tender
-- price into the public recommendation, or a governance officer types a closed-
-- session discussion into the public minute wording for an open item, the system
-- publishes it, because the system cannot read. The split protects whole items,
-- not sentences inside them. Section-level `is_confidential_only` (0204) exists
-- to give the confidential material somewhere legitimate to go.
--
-- ---- §8.1: AI TRANSCRIPT-TO-MINUTES, AND WHAT IS HONESTLY MISSING ----------
-- gov_transcript / gov_transcript_segment hold a transcript BROKEN UP BY AGENDA
-- ITEM, which is what makes per-item drafting possible. LGERP has a configured
-- language model (property.sr_ai_config, with a circuit breaker and a
-- concurrency cap) and drafting minute wording for one item from its segments is
-- exactly the shape of work that integration already does.
--
-- It has NO speech-to-text provider, and the install is offline. So the audio →
-- transcript half of §8.1 is not built and is not pretended: a transcript is
-- SUPPLIED — uploaded or pasted and aligned to items — and property.gov_settings
-- carries the provider columns where a transcription service would attach.
--
-- And the draft is never the record. gov_minute_item keeps `ai_draft` in its own
-- column, separate from `body`; `confirmed_at` is NULL until a governance officer
-- confirms that item; and the publisher refuses while any item is still an
-- unconfirmed AI draft. §8.1 says "it never publishes automatically", so the
-- database is arranged so that it cannot.
--
-- Additive and idempotent throughout.
-- =============================================================================

-- ---- 1. Agenda items --------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.agenda_item (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id          uuid NOT NULL REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  section_code        text NOT NULL DEFAULT 'report',
  item_no             text,
  sort_order          int  NOT NULL DEFAULT 0,
  title               text NOT NULL,
  summary             text,
  report_id           uuid REFERENCES property.gov_report(id) ON DELETE SET NULL,
  department_org_unit_id uuid REFERENCES property.org_unit(id) ON DELETE SET NULL,
  -- Confidentiality. Mirrors the report where there is one; set directly for a
  -- confidential notice of motion that has no report behind it.
  is_confidential     boolean NOT NULL DEFAULT false,
  closure_ground_id   uuid REFERENCES property.governance_closure_ground(id) ON DELETE SET NULL,
  confidential_reason text,
  -- Running sheet (§8).
  status              text NOT NULL DEFAULT 'not_reached',
  reached_at          timestamptz,
  finished_at         timestamptz,
  -- Quorum at THIS item (§11) — not merely at the start of the meeting, because
  -- councillors leave the chamber for interests and sometimes do not come back.
  quorum_present      int,
  quorum_met          boolean,
  -- Livestream timestamping (§8). Integrating a provider is out of scope; the
  -- seam is these two columns plus gov_meeting.recording_url.
  recording_offset_seconds int,
  recording_marked_at timestamptz,
  -- Late items and notices of motion, each logged with who and when (§7).
  is_late_item        boolean NOT NULL DEFAULT false,
  late_exception_id   uuid REFERENCES property.gov_late_exception(id) ON DELETE SET NULL,
  added_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  added_by            uuid,
  added_at            timestamptz NOT NULL DEFAULT now(),
  moved_by_councillor_id uuid REFERENCES property.councillor(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agenda_item_status_chk CHECK (status IN ('not_reached','current','resolved','noted','deferred','withdrawn')),
  CONSTRAINT agenda_item_ground_chk CHECK (NOT is_confidential OR closure_ground_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_agenda_item_meeting ON property.agenda_item(meeting_id, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS ux_agenda_item_report
    ON property.agenda_item (meeting_id, report_id) WHERE report_id IS NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'gov_late_agenda_fk') THEN
    ALTER TABLE property.gov_late_exception ADD CONSTRAINT gov_late_agenda_fk
      FOREIGN KEY (agenda_item_id) REFERENCES property.agenda_item(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ---- 2. Resolutions and votes ----------------------------------------------
CREATE TABLE IF NOT EXISTS property.gov_resolution (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agenda_item_id      uuid NOT NULL REFERENCES property.agenda_item(id) ON DELETE CASCADE,
  meeting_id          uuid NOT NULL REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  resolution_no       text,
  body                text NOT NULL,
  moved_by_councillor_id    uuid REFERENCES property.councillor(id) ON DELETE SET NULL,
  seconded_by_councillor_id uuid REFERENCES property.councillor(id) ON DELETE SET NULL,
  outcome             text NOT NULL DEFAULT 'carried',
  votes_for           int NOT NULL DEFAULT 0,
  votes_against       int NOT NULL DEFAULT 0,
  votes_abstain       int NOT NULL DEFAULT 0,
  votes_excluded      int NOT NULL DEFAULT 0,
  division_called     boolean NOT NULL DEFAULT false,
  -- Quorum at the moment the resolution was taken, copied from the item so the
  -- resolution can be defended on its own.
  quorum_present      int,
  quorum_required     int,
  quorum_met          boolean NOT NULL DEFAULT true,
  is_confidential     boolean NOT NULL DEFAULT false,
  -- Set when the decision register publishes it. See v_public_resolution.
  published_at        timestamptz,
  recorded_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  recorded_by         uuid,
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_resolution_outcome_chk CHECK (outcome IN
    ('carried','carried_unanimously','lost','withdrawn','deferred','lapsed','tied_chair_casting'))
);
CREATE INDEX IF NOT EXISTS idx_gov_resolution_meeting ON property.gov_resolution(meeting_id);
CREATE INDEX IF NOT EXISTS idx_gov_resolution_item    ON property.gov_resolution(agenda_item_id);

/**
 * One councillor's vote on one resolution. Written only when a DIVISION is
 * called — §8's "for, against, abstain, or councillor-by-councillor if a
 * division is called" — plus the 'excluded' rows the interest register produces,
 * which are written whether or not a division was called because who left the
 * chamber is part of the record either way.
 */
CREATE TABLE IF NOT EXISTS property.gov_vote (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resolution_id  uuid NOT NULL REFERENCES property.gov_resolution(id) ON DELETE CASCADE,
  councillor_id  uuid NOT NULL REFERENCES property.councillor(id) ON DELETE CASCADE,
  vote           text NOT NULL,
  note           text,
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_vote_chk CHECK (vote IN ('for','against','abstain','absent','excluded')),
  CONSTRAINT gov_vote_uq  UNIQUE (resolution_id, councillor_id)
);

-- ---- 3. Interest declarations (§8, §11) -------------------------------------
/**
 * Declared against the SPECIFIC ITEM, which is the whole point: an interest
 * register that records only "Cr X declared an interest at the July meeting" is
 * not a register anybody can audit. agenda_item_id may be NULL only for a
 * standing declaration made at the opening of the meeting.
 *
 * `action_taken` is what makes the vote count correct. In NSW a pecuniary
 * interest requires the councillor to leave the chamber, so they are not present
 * for the vote and must not be counted in it — the module writes an 'excluded'
 * gov_vote row and leaves them out of both the numerator and the quorum.
 */
CREATE TABLE IF NOT EXISTS property.gov_interest_declaration (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id     uuid NOT NULL REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  agenda_item_id uuid REFERENCES property.agenda_item(id) ON DELETE CASCADE,
  councillor_id  uuid NOT NULL REFERENCES property.councillor(id) ON DELETE CASCADE,
  interest_kind  text NOT NULL,
  nature         text NOT NULL,
  action_taken   text NOT NULL DEFAULT 'left_chamber',
  declared_at    timestamptz NOT NULL DEFAULT now(),
  recorded_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  recorded_by    uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_interest_kind_chk CHECK (interest_kind IN
    ('pecuniary','non_pecuniary_significant','non_pecuniary_less_significant')),
  CONSTRAINT gov_interest_action_chk CHECK (action_taken IN ('left_chamber','did_not_vote','remained'))
);
CREATE INDEX IF NOT EXISTS idx_gov_interest_item ON property.gov_interest_declaration(agenda_item_id);
CREATE INDEX IF NOT EXISTS idx_gov_interest_cr   ON property.gov_interest_declaration(councillor_id, declared_at);

-- ---- 4. Minutes -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gov_minutes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id      uuid NOT NULL UNIQUE REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'draft',
  version_no      int  NOT NULL DEFAULT 0,
  drafted_at      timestamptz,
  published_at    timestamptz,
  published_by    uuid,
  confirmed_at    timestamptz,
  confirmed_at_meeting_id uuid REFERENCES property.gov_meeting(id) ON DELETE SET NULL,
  confirmed_resolution_id uuid REFERENCES property.gov_resolution(id) ON DELETE SET NULL,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_minutes_status_chk CHECK (status IN ('draft','published','confirmed'))
);

CREATE TABLE IF NOT EXISTS property.gov_minute_item (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  minutes_id      uuid NOT NULL REFERENCES property.gov_minutes(id) ON DELETE CASCADE,
  agenda_item_id  uuid REFERENCES property.agenda_item(id) ON DELETE SET NULL,
  resolution_id   uuid REFERENCES property.gov_resolution(id) ON DELETE SET NULL,
  item_no         text,
  title           text NOT NULL,
  sort_order      int  NOT NULL DEFAULT 0,
  is_confidential boolean NOT NULL DEFAULT false,
  -- The official wording.
  body            text NOT NULL DEFAULT '',
  -- Where the wording came from, so a reader of the audit trail can tell the
  -- difference between "pre-populated from the agenda" and "a person wrote it".
  source          text NOT NULL DEFAULT 'agenda',
  -- §8.1. Kept in its own column, NEVER in `body`, until a person confirms it.
  ai_draft        text,
  ai_drafted_at   timestamptz,
  ai_model        text,
  confirmed_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  confirmed_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_minute_item_source_chk CHECK (source IN ('agenda','resolution','ai_draft','officer')),
  CONSTRAINT gov_minute_item_uq UNIQUE (minutes_id, agenda_item_id)
);
CREATE INDEX IF NOT EXISTS idx_gov_minute_item_minutes ON property.gov_minute_item(minutes_id, sort_order);

CREATE TABLE IF NOT EXISTS property.gov_minutes_version (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  minutes_id  uuid NOT NULL REFERENCES property.gov_minutes(id) ON DELETE CASCADE,
  version_no  int  NOT NULL,
  reason      text NOT NULL,
  snapshot    jsonb NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_minutes_version_uq UNIQUE (minutes_id, version_no)
);

-- ---- 5. Actions arising (§9) ------------------------------------------------
/**
 * Every resolution generates one of these, assigned to a STAFF PROFILE — §5's
 * "assigned to a staff profile, not a free-text name, so an officer's
 * outstanding actions show up alongside their other case and service-request
 * workload". assigned_employee_id is therefore NOT NULL and a real FK into
 * property.employee.
 *
 * Cross-references to a case, a property or a councillor request are edges in
 * property.gov_link (0204), not columns here.
 */
CREATE TABLE IF NOT EXISTS property.gov_action (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference           text UNIQUE,
  resolution_id       uuid REFERENCES property.gov_resolution(id) ON DELETE CASCADE,
  agenda_item_id      uuid REFERENCES property.agenda_item(id) ON DELETE SET NULL,
  meeting_id          uuid REFERENCES property.gov_meeting(id) ON DELETE SET NULL,
  title               text NOT NULL,
  detail              text,
  assigned_employee_id uuid NOT NULL REFERENCES property.employee(id),
  assigned_position_id uuid REFERENCES property.position(id) ON DELETE SET NULL,
  due_date            date,
  status              text NOT NULL DEFAULT 'open',
  completed_at        timestamptz,
  completed_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  completion_note     text,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_action_status_chk CHECK (status IN ('open','in_progress','completed','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_gov_action_employee ON property.gov_action(assigned_employee_id, status);
CREATE INDEX IF NOT EXISTS idx_gov_action_meeting  ON property.gov_action(meeting_id);

-- ---- 6. The transcript (§8.1) ----------------------------------------------
CREATE TABLE IF NOT EXISTS property.gov_transcript (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id    uuid NOT NULL REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  -- 'pasted' and 'uploaded' are what this install supports. 'provider' is the
  -- seam: a speech-to-text service would write rows with that source.
  source        text NOT NULL DEFAULT 'pasted',
  provider      text,
  recording_url text,
  language      text NOT NULL DEFAULT 'en-AU',
  status        text NOT NULL DEFAULT 'received',
  status_detail text,
  raw_text      text,
  byte_size     int,
  uploaded_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  uploaded_by   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_transcript_source_chk CHECK (source IN ('pasted','uploaded','provider')),
  CONSTRAINT gov_transcript_status_chk CHECK (status IN ('received','aligned','failed','awaiting_provider'))
);
CREATE INDEX IF NOT EXISTS idx_gov_transcript_meeting ON property.gov_transcript(meeting_id);

CREATE TABLE IF NOT EXISTS property.gov_transcript_segment (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transcript_id  uuid NOT NULL REFERENCES property.gov_transcript(id) ON DELETE CASCADE,
  agenda_item_id uuid REFERENCES property.agenda_item(id) ON DELETE SET NULL,
  item_no        text,
  speaker        text,
  started_offset_seconds int,
  ended_offset_seconds   int,
  body           text NOT NULL,
  sort_order     int NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gov_segment_transcript ON property.gov_transcript_segment(transcript_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_gov_segment_item       ON property.gov_transcript_segment(agenda_item_id);

-- ---- 7. Publication records -------------------------------------------------
CREATE TABLE IF NOT EXISTS property.gov_publication (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id    uuid NOT NULL REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  artefact      text NOT NULL,
  visibility    text NOT NULL DEFAULT 'public',
  status        text NOT NULL DEFAULT 'published',
  published_at  timestamptz NOT NULL DEFAULT now(),
  published_by  uuid,
  published_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  item_count    int,
  withdrawn_at  timestamptz,
  withdrawal_reason text,
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_publication_artefact_chk CHECK (artefact IN ('agenda','business_paper','minutes')),
  CONSTRAINT gov_publication_vis_chk      CHECK (visibility IN ('public','confidential')),
  CONSTRAINT gov_publication_status_chk   CHECK (status IN ('published','withdrawn'))
);
CREATE INDEX IF NOT EXISTS idx_gov_publication_meeting ON property.gov_publication(meeting_id, artefact);

-- ---- 8. OpenText Content Manager capture (§10) ------------------------------
/**
 * The recordkeeping capture queue.
 *
 * THIS HAS NEVER BEEN RUN AGAINST A REAL CONTENT MANAGER. There is no instance
 * to test against and the install is offline, so what is built is the half that
 * can be built honestly: the queue, the classification / container /
 * access-control mapping a records consultant would configure, and a state
 * machine whose FAILURE IS VISIBLE.
 *
 * That last point is the design decision worth defending. The easy version of
 * this integration writes a row, tries once, swallows the error and moves on —
 * and a council discovers at audit that eighteen months of minutes were never
 * captured. So: a capture row is written at publication time whether or not
 * anything is configured; with no configuration it sits at 'pending' with a
 * status_detail saying exactly that; a failed attempt keeps its last_error and
 * its attempt count; and nothing ever deletes a row to tidy up. The queue is a
 * work list somebody can be shown.
 */
CREATE TABLE IF NOT EXISTS property.gov_records_config (
  id                 int PRIMARY KEY DEFAULT 1,
  enabled            boolean NOT NULL DEFAULT false,
  base_url           text,
  dataset            text,
  auth_kind          text NOT NULL DEFAULT 'none',
  api_key            text,
  -- What a records consultant configures: which Content Manager record type,
  -- classification and container each artefact lands in, and the access control
  -- applied to a confidential one.
  classification_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  container_map      jsonb NOT NULL DEFAULT '{}'::jsonb,
  access_control_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_records_config_singleton CHECK (id = 1),
  CONSTRAINT gov_records_auth_chk CHECK (auth_kind IN ('none','api_key','basic','oauth'))
);
INSERT INTO property.gov_records_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS property.gov_records_capture (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artefact_kind  text NOT NULL,
  record_id      uuid NOT NULL,
  meeting_id     uuid REFERENCES property.gov_meeting(id) ON DELETE CASCADE,
  title          text NOT NULL,
  is_confidential boolean NOT NULL DEFAULT false,
  classification text,
  container      text,
  access_control text,
  status         text NOT NULL DEFAULT 'pending',
  status_detail  text,
  attempts       int NOT NULL DEFAULT 0,
  last_error     text,
  external_id    text,
  external_uri   text,
  queued_at      timestamptz NOT NULL DEFAULT now(),
  captured_at    timestamptz,
  next_attempt_at timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_capture_kind_chk   CHECK (artefact_kind IN ('report','agenda','business_paper','minutes','attachment')),
  CONSTRAINT gov_capture_status_chk CHECK (status IN ('pending','captured','failed','skipped'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_gov_capture_artefact
    ON property.gov_records_capture (artefact_kind, record_id, is_confidential);
CREATE INDEX IF NOT EXISTS idx_gov_capture_status ON property.gov_records_capture(status, next_attempt_at);

-- ---- 9. THE CASCADE ---------------------------------------------------------
/**
 * Flagging a report confidential after it is on an agenda must reach everything
 * downstream of it in the same transaction. Without this the report says
 * confidential, the agenda item says public, and part 2 of the split (the views
 * re-deriving from the report) would be the only thing standing between a legal
 * advice and the council's website. Two defences are better than one, and this
 * one also keeps the running sheet on a governance officer's screen honest.
 */
CREATE OR REPLACE FUNCTION property.gov_report_confidentiality_cascade() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE property.agenda_item
     SET is_confidential   = NEW.is_confidential,
         closure_ground_id = CASE WHEN NEW.is_confidential THEN NEW.closure_ground_id ELSE NULL END,
         confidential_reason = CASE WHEN NEW.is_confidential THEN NEW.confidential_reason ELSE NULL END,
         updated_at        = now()
   WHERE report_id = NEW.id
     AND (is_confidential IS DISTINCT FROM NEW.is_confidential
          OR closure_ground_id IS DISTINCT FROM CASE WHEN NEW.is_confidential THEN NEW.closure_ground_id ELSE NULL END);

  UPDATE property.gov_resolution r
     SET is_confidential = NEW.is_confidential,
         -- A resolution that has become confidential must leave the register it
         -- may already be in. Unpublishing is the correct direction to fail in.
         published_at = CASE WHEN NEW.is_confidential THEN NULL ELSE r.published_at END,
         updated_at = now()
    FROM property.agenda_item ai
   WHERE ai.id = r.agenda_item_id AND ai.report_id = NEW.id
     AND r.is_confidential IS DISTINCT FROM NEW.is_confidential;

  UPDATE property.gov_minute_item mi
     SET is_confidential = NEW.is_confidential, updated_at = now()
    FROM property.agenda_item ai
   WHERE ai.id = mi.agenda_item_id AND ai.report_id = NEW.id
     AND mi.is_confidential IS DISTINCT FROM NEW.is_confidential;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_gov_report_conf_cascade ON property.gov_report;
CREATE TRIGGER trg_gov_report_conf_cascade
  AFTER UPDATE OF is_confidential, closure_ground_id, confidential_reason ON property.gov_report
  FOR EACH ROW EXECUTE FUNCTION property.gov_report_confidentiality_cascade();

-- The same rule one level down: an item marked confidential directly (a
-- confidential notice of motion with no report) reaches its own resolutions.
CREATE OR REPLACE FUNCTION property.gov_item_confidentiality_cascade() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE property.gov_resolution
     SET is_confidential = NEW.is_confidential,
         published_at = CASE WHEN NEW.is_confidential THEN NULL ELSE published_at END,
         updated_at = now()
   WHERE agenda_item_id = NEW.id AND is_confidential IS DISTINCT FROM NEW.is_confidential;
  UPDATE property.gov_minute_item
     SET is_confidential = NEW.is_confidential, updated_at = now()
   WHERE agenda_item_id = NEW.id AND is_confidential IS DISTINCT FROM NEW.is_confidential;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_gov_item_conf_cascade ON property.agenda_item;
CREATE TRIGGER trg_gov_item_conf_cascade
  AFTER UPDATE OF is_confidential ON property.agenda_item
  FOR EACH ROW EXECUTE FUNCTION property.gov_item_confidentiality_cascade();

-- ---- 10. THE PUBLIC VIEWS ---------------------------------------------------
-- The single definition of "may the public see this". Read the note at the top
-- of this file before changing any of the three.

/** A published agenda item that carries nothing confidential. */
CREATE OR REPLACE VIEW property.v_public_agenda_item AS
SELECT ai.id, ai.meeting_id, ai.section_code, ai.item_no, ai.sort_order, ai.title, ai.summary,
       ai.report_id, ai.status, ai.is_late_item, ai.recording_offset_seconds,
       m.reference AS meeting_reference, m.title AS meeting_title, m.meeting_date,
       m.agenda_published_at, m.recording_url
  FROM property.agenda_item ai
  JOIN property.gov_meeting m       ON m.id = ai.meeting_id
  LEFT JOIN property.gov_report r   ON r.id = ai.report_id
 WHERE m.agenda_published_at IS NOT NULL
   AND ai.is_confidential = false
   AND COALESCE(r.is_confidential, false) = false;

/** A decision the public may read — the searchable register of §9 and §3.9. */
CREATE OR REPLACE VIEW property.v_public_resolution AS
SELECT res.id, res.meeting_id, res.agenda_item_id, res.resolution_no, res.body,
       res.outcome, res.votes_for, res.votes_against, res.votes_abstain,
       res.division_called, res.published_at, res.recorded_at,
       ai.item_no, ai.title AS item_title, ai.section_code, ai.recording_offset_seconds,
       m.reference AS meeting_reference, m.title AS meeting_title, m.meeting_date, m.recording_url,
       mt.name AS meeting_type
  FROM property.gov_resolution res
  JOIN property.agenda_item ai      ON ai.id = res.agenda_item_id
  JOIN property.gov_meeting m       ON m.id = res.meeting_id
  JOIN property.meeting_type mt     ON mt.id = m.meeting_type_id
  LEFT JOIN property.gov_report r   ON r.id = ai.report_id
 WHERE res.published_at IS NOT NULL
   AND res.is_confidential = false
   AND ai.is_confidential = false
   AND COALESCE(r.is_confidential, false) = false;

/** A minute item in the PUBLIC version of the minutes. */
CREATE OR REPLACE VIEW property.v_public_minute_item AS
SELECT mi.id, mi.minutes_id, mi.agenda_item_id, mi.resolution_id, mi.item_no, mi.title,
       mi.sort_order, mi.body, mn.meeting_id, mn.status AS minutes_status,
       mn.published_at, mn.confirmed_at
  FROM property.gov_minute_item mi
  JOIN property.gov_minutes mn      ON mn.id = mi.minutes_id
  LEFT JOIN property.agenda_item ai ON ai.id = mi.agenda_item_id
  LEFT JOIN property.gov_report r   ON r.id = ai.report_id
  LEFT JOIN property.gov_resolution res ON res.id = mi.resolution_id
 WHERE mn.published_at IS NOT NULL
   AND mi.is_confidential = false
   AND COALESCE(ai.is_confidential, false) = false
   AND COALESCE(r.is_confidential, false) = false
   AND COALESCE(res.is_confidential, false) = false;

COMMENT ON VIEW property.v_public_agenda_item IS
  'THE public agenda. Every unauthenticated endpoint reads through this view; no service writes an is_confidential predicate of its own. See migration 0205.';
COMMENT ON VIEW property.v_public_resolution IS
  'THE public decision register. Confidentiality is re-derived from the item and the report, not trusted from one flag.';
COMMENT ON VIEW property.v_public_minute_item IS
  'THE public minutes. A confidential item never appears here, whichever of the four records carries the flag.';

-- ---- 11. Timestamps + audit -------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agenda_item','gov_resolution','gov_minutes','gov_minute_item',
                           'gov_action','gov_transcript','gov_records_config','gov_records_capture'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_ts ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_%1$s_ts BEFORE INSERT OR UPDATE ON property.%1$s
                    FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['agenda_item','gov_resolution','gov_vote','gov_interest_declaration',
                           'gov_minutes','gov_minute_item','gov_action','gov_publication',
                           'gov_records_config'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s
                    FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex(''id'', '''')', t);
  END LOOP;
END $$;
