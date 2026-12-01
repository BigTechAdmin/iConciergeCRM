-- =============================================================================
-- 0293_a_counter_that_can_be_pushed_past.sql
--
-- THE CLAIM MECHANISM ONLY WORKED FOR HALF THE PRODUCT'S COUNTERS.
--
-- A migration loader keeps the council's OWN identifier — their property number,
-- their customer number, their request reference — because it is the number
-- printed on a notice and quoted on the telephone. That has a consequence the
-- migration seam has handled since 0198: a counter that is left at 1000 while a
-- council loads records numbered up to 48201 will, in two or three years, mint
-- 48201 again, and the unique index will refuse a brand-new record for no reason
-- anybody can see.
--
-- `ctx.claimSequence()` records the highest identifier the file supplied and
-- `meta.advance_sequence_past()` pushes the counter past it after the load. That
-- works, and it works for exactly the counters that live in
-- meta.sequence_generator. The product has TWO kinds:
--
--   meta.sequence_generator   RATE_ASSESSMENT_NUMBER, CUSTOMER_NUMBER,
--                             SR_REFERENCE, INVESTMENT_NUMBER, GRANT_NUMBER …
--                             — a table, with a prefix, a suffix and a width.
--   a plain Postgres SEQUENCE meta.seq_borrowing, meta.seq_permit,
--                             meta.seq_leave_request … — read through
--                             meta.next_ref('seq_x','PREFIX',digits).
--
-- Claiming against the second kind did not quietly do nothing. It RAISED, by
-- design — an unknown counter is a typo worth hearing about — so the first
-- loader to keep a council's own loan reference would have failed the whole
-- batch at the end of an otherwise good load. The borrowings loader needs it
-- (`LOAN######` against a council's "L2019-04"), and so does every future
-- loader for a register numbered the second way: permits, approvals,
-- certificates, leave.
--
-- So the function now falls back to the sequence of that name. Same contract on
-- both paths: a value that does not look like the counter leaves it alone, and
-- the counter only ever moves FORWARD — never backwards, which would be the one
-- way this could cause the collision it exists to prevent.
-- =============================================================================

CREATE OR REPLACE FUNCTION meta.advance_sequence_past(p_code citext, p_value text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
    v_rec   meta.sequence_generator%ROWTYPE;
    v_body  text;
    v_num   bigint;
    v_seq   text;
    v_last  bigint;
BEGIN
    v_body := btrim(coalesce(p_value, ''));

    SELECT * INTO v_rec FROM meta.sequence_generator WHERE code = p_code FOR UPDATE;
    IF FOUND THEN
        IF v_body = '' THEN RETURN v_rec.next_value; END IF;

        -- strip the generator's prefix/suffix if this value carries them
        IF v_rec.prefix <> '' AND left(v_body, length(v_rec.prefix)) = v_rec.prefix THEN
            v_body := substr(v_body, length(v_rec.prefix) + 1);
        END IF;
        IF v_rec.suffix <> '' AND right(v_body, length(v_rec.suffix)) = v_rec.suffix THEN
            v_body := left(v_body, length(v_body) - length(v_rec.suffix));
        END IF;

        -- Only an all-digit remainder is comparable to a counter.
        IF v_body !~ '^[0-9]+$' THEN RETURN v_rec.next_value; END IF;
        v_num := v_body::bigint;

        UPDATE meta.sequence_generator
           SET next_value = GREATEST(next_value, v_num + increment_by), updated_at = now()
         WHERE id = v_rec.id
        RETURNING next_value INTO v_num;
        RETURN v_num;
    END IF;

    -- ---- THE SECOND KIND: a plain Postgres sequence in meta ----------------
    -- Named in the same place the reader names it: meta.next_ref('seq_borrowing',
    -- 'LOAN', 6) is claimed as 'seq_borrowing'. The name is checked against the
    -- catalogue rather than interpolated blind, because this is reached with a
    -- caller-supplied string and format() on an unverified identifier is how a
    -- function like this becomes an injection point.
    SELECT c.relname INTO v_seq
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'meta' AND c.relkind = 'S' AND c.relname = p_code::text;
    IF v_seq IS NULL THEN
        RAISE EXCEPTION 'Unknown sequence "%" — it is neither a meta.sequence_generator code nor a sequence in the meta schema', p_code;
    END IF;

    -- A value that is not the counter's shape leaves it untouched, exactly as on
    -- the generator path. The digits are taken from the END of the value, which
    -- is where next_ref puts them: 'LOAN000412' and 'L2019-0412' both claim 412,
    -- and a reference with no digits at all claims nothing.
    v_body := (regexp_match(v_body, '([0-9]+)[^0-9]*$'))[1];
    EXECUTE format('SELECT last_value FROM %I.%I', 'meta', v_seq) INTO v_last;
    IF v_body IS NULL THEN RETURN v_last; END IF;
    v_num := v_body::bigint;

    -- FORWARD ONLY. setval to a lower number would re-issue identifiers that are
    -- already on records, which is the collision this whole mechanism exists to
    -- prevent — so a claim below where the counter already stands is a no-op.
    IF v_num >= v_last THEN
        PERFORM setval(format('%I.%I', 'meta', v_seq), v_num);
        RETURN v_num;
    END IF;
    RETURN v_last;
END;
$$;

COMMENT ON FUNCTION meta.advance_sequence_past(citext, text) IS
  'Push a counter past an identifier that came in from a migration file, so a record created after go-live '
  'cannot collide with one already printed on a notice. Handles both kinds of counter this product has: a '
  'meta.sequence_generator row (prefix, suffix, width) and a plain sequence in the meta schema read through '
  'meta.next_ref. A value that does not match the counter''s shape leaves it untouched, and the counter only '
  'ever moves forward. Migration 0293.';
