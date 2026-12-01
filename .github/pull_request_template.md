## What and why
<!-- One or two sentences. Link the issue or request if there is one. -->

## Tier of change (see CHANGE-MANAGEMENT.md §1)
- [ ] Tier 1 – configuration only (no code)
- [ ] Tier 2 – metadata + migration
- [ ] Tier 3 – application code (with or without a migration)

## Checklist
- [ ] Tested: new/changed behaviour has a test in `db/*.js`, and `node db/testall.js` is green
- [ ] Migration (if any) is numbered, idempotent, additive, and an already-released migration was NOT edited
- [ ] No secrets, keys, council data, DB dumps or `.env` files (`node db/secret-scan.js` is clean)
- [ ] No council-specific fork of the code (use config scoped to that council's database)
- [ ] `SYSTEM-STATUS.md` / `WHATS-NEW.md` updated where the change is user-visible
- [ ] Uses the **iConciergeCRM** name in any new UI text, docs and comments
- [ ] Deployment notes added below if anything needs doing on a server

## Deployment notes
<!-- Migrations to run, settings to change, order of steps, rollback. Write "None" if none. -->
