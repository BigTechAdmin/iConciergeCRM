-- Build 50: every Org Structure unit with a cost centre number has that cost
-- centre in the ledger, linked to the unit (migration 0511). Run after the
-- structure is seeded so a new council gets the same as an upgraded one. On a
-- database from before migration 0511 there is nothing to do.
DO $$
BEGIN
  IF to_regproc('property.gl_cost_centres_from_org_units') IS NOT NULL THEN
    PERFORM property.gl_cost_centres_from_org_units();
  END IF;
END $$;
