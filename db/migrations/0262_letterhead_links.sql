/* =============================================================================
 * THE LINKS AT THE BOTTOM OF A COUNCIL'S EMAIL.
 *
 * Idempotent, and run twice against a migrated database to prove it.
 *
 * 0260 gave the footer a name, an address, a phone number, an email address, a
 * website and one free line. That is the letterhead of a letter. It is not the
 * footer of a council EMAIL, which in practice also carries a handful of
 * labelled links: the Facebook page, the LinkedIn page, "View on a map", the
 * payments portal, the disruptions page. Every NSW council site has some
 * version of that strip and a council setting this product up expects to be
 * able to reproduce it.
 *
 * ====================== LABEL AND URL, NOT "SOCIAL ICONS" ====================
 *
 * Deliberately a LIST OF LABELLED LINKS rather than five named social fields.
 *
 * Named fields would be a guess at which platforms a council uses, and the
 * guess ages: the councils that had a Twitter field want a Bluesky one, and
 * several want "Report an outage" in the same strip, which is not a social
 * network at all. Label and URL covers every one of those without this table
 * ever being altered again.
 *
 * And they are rendered as WORDS, not icons. An icon in an email is an image,
 * and an image in an email is either an attachment on every message this
 * council sends or a fetch from somebody's server at open time, which is a read
 * receipt. 0260 refused that for the crest and 0259 refused a tracking pixel;
 * five small logos at the bottom of every notice would be the same thing again,
 * five times over, to say what the word "Facebook" says perfectly well.
 *
 * ======================= WHY jsonb AND NOT A CHILD TABLE =====================
 *
 * A child table would be the ordinary answer, and it is the wrong one here.
 * This is an ordered list of at most a handful of pairs, owned entirely by one
 * screen, read on every outbound email, and never joined to, filtered on or
 * referenced by anything. A child table would add an ordering column, a
 * cascade, a second audit trigger and a join to every send, to model a thing
 * that is edited as one block and saved as one block. The bounds are enforced
 * by a CHECK rather than by trust.
 * ===========================================================================*/

ALTER TABLE platform.email_letterhead
  ADD COLUMN IF NOT EXISTS footer_links jsonb NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN platform.email_letterhead.footer_links IS
  'Ordered [{"label":"Facebook","url":"https://..."}]. Rendered as words, never as images: an icon in an email is either an attachment on every message or a read receipt.';

/* The shape, enforced here because the API is not the only way in, and a
 * malformed entry would reach every resident the council writes to.
 *
 * TWO MECHANISMS, because PostgreSQL will not take one. A CHECK constraint
 * cannot contain a subquery, and `jsonb_array_elements` is a subquery, so the
 * per-entry rules cannot live in a CHECK however much they belong there. What a
 * CHECK CAN say is said in one - it is cheaper and it is declared on the table
 * where a reader finds it - and the rest is a trigger.
 *
 * Eight is not arbitrary: the strip is rendered on one or two lines at the
 * bottom of an email read on a phone, and a council that needs more than eight
 * links there needs a web page, not a footer.
 *
 * The URL rule is deliberately only a scheme check. Validating a URL properly
 * is a fool's errand and the renderer escapes everything anyway - but this does
 * stop the two that matter, `javascript:` and `data:`, which an email client
 * would otherwise be handed in a link a council invited a resident to tap. */
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'email_letterhead_links_chk') THEN
    EXECUTE 'ALTER TABLE platform.email_letterhead
               ADD CONSTRAINT email_letterhead_links_chk CHECK (
                 jsonb_typeof(footer_links) = ''array''
                 AND jsonb_array_length(footer_links) <= 8)';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION platform.check_email_letterhead_links() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  e jsonb;
BEGIN
  FOR e IN SELECT * FROM jsonb_array_elements(NEW.footer_links) LOOP
    IF jsonb_typeof(e) <> 'object'
       OR coalesce(e->>'label', '') = ''
       OR coalesce(e->>'url', '') = '' THEN
      RAISE EXCEPTION 'Each link at the bottom of an email needs both a name and a web address.';
    END IF;
    IF length(e->>'label') > 40 OR length(e->>'url') > 300 THEN
      RAISE EXCEPTION 'A footer link name must be 40 characters or fewer and its address 300 or fewer.';
    END IF;
    IF e->>'url' !~* '^https?://' THEN
      /* Named in the message, because the officer who pasted it needs to know
         WHICH of eight links was refused. */
      RAISE EXCEPTION 'The footer link "%" must be an ordinary web address starting with http:// or https://.', e->>'label';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$fn$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_email_letterhead_links') THEN
    EXECUTE 'CREATE TRIGGER trg_email_letterhead_links BEFORE INSERT OR UPDATE ON platform.email_letterhead '
         || 'FOR EACH ROW EXECUTE FUNCTION platform.check_email_letterhead_links()';
  END IF;
END $$;
