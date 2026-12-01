/* =============================================================================
 * THE COUNCIL'S LETTERHEAD - what sits above and below every email it sends.
 *
 * Idempotent, and run twice against a migrated database to prove it.
 *
 * ============================== WHAT WAS WRONG ===============================
 *
 * Migration 0259 let a council write the WORDS of every notice. It did not let
 * it put its crest at the top or its contact details at the bottom, and those
 * are the two things a council asks for first, because they are what makes an
 * email look like it came from the council rather than from a system.
 *
 * The footer was worse than missing. `brandedEmail` takes a single `footer`
 * string, which each sender filled with a sentence like "Please do not reply to
 * this automated message." A resident who wants to reply - and on a service
 * request they very often do - is told not to, and given nothing to use
 * instead. No phone number, no address, no website. The one email a council
 * sends that most needs to say how to reach a human said the opposite.
 *
 * ===================== WHY A TABLE AND NOT council.settings ==================
 *
 * `platform.council.settings` is a jsonb bag holding `gis` and `rates`, and it
 * is the right shape for a handful of values one screen owns. This is not that.
 * These fields are read on EVERY outbound email, they are audited, and half of
 * them are the council's public contact details - the kind of thing an officer
 * will one day be asked "when did that phone number change, and who changed
 * it". A jsonb key has no audit trail of its own and no column comment to say
 * what it is for.
 *
 * Singleton, like property.waste_settings and property.messaging_settings: one
 * council per database, so one row, enforced by a CHECK rather than by hope.
 *
 * ========================= THE LOGO IS NOT A URL =============================
 *
 * The crest is EMBEDDED IN THE MESSAGE, as an inline attachment the HTML points
 * at with `cid:`. It is not linked from a URL, and that is not a preference:
 *
 *   this product is not, and must never be, reachable from the internet. A
 *   <img src="http://localhost:3000/..."> in an email resolves against the
 *   RECIPIENT's machine, so it would be a broken image for every resident and,
 *   on the rare machine where something is listening on that port, a request to
 *   somebody else's software.
 *
 *   an externally hosted image is a read receipt whether or not anybody meant
 *   it to be. The fetch tells the host that this person opened this email, at
 *   this time, from this address. A council notice has no business doing that,
 *   and 0259 already refused a tracking pixel for the same reason.
 *
 * So no new column holds an image. The bytes are the ones already in
 * platform.council_logo, which a council uploads once for its sign-in panel and
 * its rate notices, and the email borrows them.
 * ===========================================================================*/

CREATE TABLE IF NOT EXISTS platform.email_letterhead (
  id                smallint PRIMARY KEY DEFAULT 1,

  /* ---- the header --------------------------------------------------------
   * 'band'  the coloured band alone, which is what every email looks like
   *         today. The default, so an upgrade changes nothing.
   * 'logo'  the crest on white above the band.
   * 'none'  neither: a plain white card. For a council whose crest is
   *         unreadable at email size and who would rather have nothing than
   *         something wrong.
   * The BAND IS ALWAYS THERE under 'band' and 'logo', because it carries the
   * subject of the notice and a great many clients block images by default. A
   * council that chooses 'logo' and has its crest blocked still gets a branded
   * email rather than a white page. */
  header_style      text NOT NULL DEFAULT 'band',

  /** How tall the crest is drawn, in pixels. Bounded because an email client
   *  will happily render a 900px logo and push the actual message off the first
   *  screen of a phone. */
  logo_height       integer NOT NULL DEFAULT 44,

  /* ---- the footer: how to reach a person ---------------------------------
   * All optional, all empty by default, and an empty one is LEFT OUT rather
   * than printed as a blank line - the same rule 0259 applies to a detail row
   * whose value did not resolve. */
  /** Left empty, the council's own registered name is used. Here for the
   *  council whose legal name is not what it calls itself to residents. */
  footer_name       text,
  footer_address    text,
  footer_phone      text,
  footer_email      text,
  footer_web        text,
  /** A line of the council's own, under the contact details: office hours, an
   *  acknowledgement of country, an ABN. Whatever they put at the bottom of
   *  their letterhead. */
  footer_extra      text,

  /** Switched off, the contact block is not rendered at all and the email ends
   *  the way it does today. A council mid-way through filling this in should
   *  not be publishing half a letterhead to its residents. */
  footer_enabled    boolean NOT NULL DEFAULT false,

  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT email_letterhead_singleton CHECK (id = 1),
  CONSTRAINT email_letterhead_header_chk CHECK (header_style IN ('band', 'logo', 'none')),
  /* 16 is unreadable and 160 is a billboard. The screen offers a slider inside
   * this range; the constraint is here because the API is not the only way in. */
  CONSTRAINT email_letterhead_logo_height_chk CHECK (logo_height BETWEEN 16 AND 160)
);

INSERT INTO platform.email_letterhead (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

/* Timestamps and audit, for the reason given at the top: "when did that phone
 * number change, and who changed it" is a question somebody will ask. */
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_email_letterhead_ts') THEN
    EXECUTE 'CREATE TRIGGER trg_email_letterhead_ts BEFORE INSERT OR UPDATE ON platform.email_letterhead '
         || 'FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps()';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_audit_email_letterhead') THEN
    EXECUTE 'CREATE TRIGGER trg_audit_email_letterhead AFTER INSERT OR UPDATE OR DELETE '
         || 'ON platform.email_letterhead FOR EACH ROW EXECUTE FUNCTION audit.log_change()';
  END IF;
END $$;
