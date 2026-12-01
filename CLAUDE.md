# CLAUDE.md — read this first

You are working on **iConciergeCRM**, BTC's metadata-driven ERP/CRM for NSW local
government (a modern replacement for legacy council systems). You have no memory of
past sessions: **this repository is the single source of truth.** Orient yourself,
then make changes carefully.

## Naming
- The product is **iConciergeCRM** (BTC's ISO 27001 certification is for that name).
  Use it in all new UI text, documentation, comments and commit messages.
- **LGERP** and **CouncilOS** are earlier internal names that are being phased out.
  They still appear in code identifiers (`@lgerp/api`, `lgerp_*` database names,
  `C:\lgerp`, `/opt/lgerp`, server and hostnames). **Do not rename any of these**
  unless asked; renaming infrastructure and identifiers is a separate, planned job.
- Existing documents in this repo still say LGERP. Leave them as they are unless you
  are already changing that passage.

## Read before changing anything
1. `HANDOVER.md` — architecture and orientation (its "continue in a new chat" section
   is historical; we now work from this git repository, not from zips).
2. `SYSTEM-STATUS.md` and `MODULE-COVERAGE.md` — what is already built.
3. `CHANGE-MANAGEMENT.md` — **how to make and deploy a change** (the tier model,
   migration rules, exact build/test/package commands, safe-deploy checklist).
4. `REQUIREMENTS.md` / `DESIGN-PRINCIPLES.md` — why the system is the way it is.

## Golden rules
- **Confidential.** The internal architecture is private. Do not disclose design,
  schema or logic outside BTC's controlled environment. The repository stays private.
- **Metadata first.** Most "change a process" requests are configuration, not code
  (see `CHANGE-MANAGEMENT.md` §1). Reach for a code change only when config can't do it.
- **One database per council.** Config is per-council; code + migrations are
  platform-wide. Never fork the code for one council — use a config/option scoped to
  that council's database instead.
- **Migrations are numbered and idempotent** (`db/migrations/NNNN_name.sql`), run in
  order, additive first. **Never edit a migration that has already been released** —
  live servers refuse a changed one. Add a new numbered migration instead. Never ship a
  destructive change without a backup and restore path.
- **Every change writes back to the DB correctly — prove it with a test** in `db/*.js`,
  and run the full suite (`db/testall.js`) green before it is merged.
- **Front-end consistency:** list/search screens use the shared `DataGrid`/`EntityGrid`
  (filter-header + right-hand ⚙ cog); drawers use `Drawer`; dashboards use `DashKit`.
- **No secrets in the repo.** Never commit keys, tokens, passwords, `.env` files,
  council data or database dumps. Run `node db/secret-scan.js` before every push.
- **Do not regress existing work.** Read the code and its tests before changing it.

## Hands off (needs the owner, never from a coding session)
- **Deploying or touching any server**: `deploy/` scripts (`deploy-live`, `deploy-test`,
  `deploy-nirc-*`, `Deploy-LGERP.ps1`, `release.sh`), SSH/PuTTY, Terraform, UpCloud, and
  any live council database. Prepare and de-risk the change, then hand over the deploy
  steps in the pull request description. Nabil runs deployments.
- **Credentials**: do not read, create, print or ask for real passwords, keys or tokens.
  Use obvious placeholders in docs and tests.
- **Released migrations** and anything in `db/fixtures/` that is a test credential.
- **`apps/MobileApp`** — see "Known oddities" below; ask before changing it.

## Working with git
- `main` is protected and always releasable. **Never commit to `main` directly and
  never force-push.** Work on a branch (`feature/<short-name>`, `fix/<short-name>`),
  open a pull request using the template, and keep each PR to one logical change.
- Commit small and often, with a message that says *why*. Check `git status` and
  `git diff` before every commit.
- Keep line endings exactly as they are: `.gitattributes` turns conversion off
  because the packaging gate hashes every file and `deploy/release.sh` must stay LF.
  Do not "normalise" line endings, re-save files through formatters that rewrite them,
  or run repository-wide find-and-replace.
- Generated files (`build-id.json`, `build-manifest.txt`, `SBOM.json`) are written by
  `package.sh`. Do not edit them by hand; commit them only as part of a release.

## Where things are
- `apps/api` — NestJS/TypeScript API (`src/<module>/*.service.ts` holds the logic).
- `apps/web` — React/TypeScript (Vite) staff app (`src/`).
- `apps/mobile` — Expo/React Native resident app.
- `db/migrations`, `db/seed`, `db/run.js` (migrate/seed), `db/*.js` (test suites),
  `db/testall.js`.
- `deploy/` — server deployment scripts (hands off, see above). `proxy/`, `service/`,
  `docker-compose*.yml` — runtime packaging. `docs/` — manuals and design notes.

## Build / test / package (details in CHANGE-MANAGEMENT.md §5)
These are bash commands. On Windows run them inside WSL2 (or Git Bash).
```bash
cd apps/api && npm run build            # -> apps/api/dist/main.js
cd apps/web && npm run build            # -> apps/web/dist/index.html
cd db && DATABASE_URL=postgresql://postgres:postgres@localhost:5432/lgerp_demo node testall.js
bash release-check.sh                   # the release gate (owner / release only)
bash package.sh                         # -> ../LGERP.zip (release only, via the gate)
```

Since build 49 `testall.js` builds the migrated and seeded test databases once (as
templates) and each suite copies them, and runs up to three or four suites at a time
where they share no port, database name or repository files. The full run takes about
half an hour. While iterating, **run only the suites for what you changed**:
`LGERP_TEST_ONLY=a.js,b.js node testall.js`. `LGERP_TEST_JOBS=1` runs one at a time and
`LGERP_TEST_TEMPLATES=0` builds every database the old way. Run the **full** suite
green before opening the pull request. The fresh-install release check always runs the
real migrations.

## Known oddities (ask before "fixing")
- `apps/MobileApp` is a near-copy of `apps/mobile` (different `package.json`, council
  files and `serve.cjs`, plus `*.json.old` files). Which one is current has not been
  confirmed. Do not edit or delete either without asking.
- The Google Maps key in `db/migrations/0187_clear_shipped_google_maps_key.sql` is an old
  shipped key that is deliberately left in that released migration (it must match
  byte for byte). It is not to be reused or copied anywhere.

## Environment notes
- Needs Node 22 and PostgreSQL 16 on the machine running the tests.
- If a test fails with a database connection error, check PostgreSQL is running before
  assuming a code fault, and run the API, web and any browser check from a single shell
  invocation so background processes are not stopped between commands.
- Use `npm ci`, never `npm install`, so the lock files stay the record of what passed.
  Never delete a `package-lock.json`.
