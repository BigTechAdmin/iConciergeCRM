# The Faster Release Check: user manual

Build 49 makes the automated test run, and so the release check, take about a third of the time it did. The same 259 suites run to the same rule: every one must pass before a package is made. Nothing about the product changes. This manual is for whoever runs the tests or the release check.

## Getting there

- **The release check**: `bash release-check.sh` with `DATABASE_URL` set, as before. It runs the full test set through the new runner.
- **The tests alone**: `cd db` then `node testall.js` with `DATABASE_URL` set.
- **On Windows**: `Test.bat` runs the same `testall.js`.

## Everyday tasks

### Running the full release check

1. Start PostgreSQL and set `DATABASE_URL`, as before.
2. Run `bash release-check.sh`.
3. The test step says how many suites it is running and how many at a time.
4. At the end it lists every suite with a tick or a cross, how long the run took, and the ten slowest suites.

### Running a few suites

1. Set `LGERP_TEST_ONLY` to the suite files, separated by commas, for example `LGERP_TEST_ONLY=srtest.js,mlr48test.js`.
2. Run `node testall.js` in `db`. Only those suites run, through the same runner, with the same copying.

### Running the old way

- `LGERP_TEST_JOBS=1` runs one suite at a time.
- `LGERP_TEST_TEMPLATES=0` builds every suite's database from the migrations and seeds, as before.
- Set both to reproduce the old run exactly, which is useful when chasing a test that behaves differently.

## Rules the system enforces

- The migrations and seeds are applied for real into two template databases at the start of the run, and again every ten minutes so the sample data's dates stay current.
- A suite's database is only copied when it is a local database named `lgerp_*`, it is empty, and the settings that shape the data (the environment and the seed profile) are the template's. Otherwise the real migrate or seed runs.
- A seed is only copied when nothing happens in that suite between its migrate and its seed.
- Anything the suite set on its database before migrating (a setting, its owner, a comment, a connection limit) is put back on the copy.
- The fresh-install release check always runs every migration and seed from scratch.
- Two suites never run at the same time if they share a port, a database name or a temporary file. A suite that builds the apps, generates files or writes into the repository runs alone.
- Each suite's output is held and printed whole, in the usual order.
- The pass rule is unchanged: the run fails if any suite fails.

## For administrators

- The number of suites at a time defaults to one more than the number of processors, between two and four. On the build machine (two processors) that is three.
- The template databases are named `lgerp_tpl_*`. They are dropped at the end of the run, and any left over from an interrupted run are dropped at the start of the next.
- This only affects test databases on the machine running the tests. It never touches a live database: the copying refuses any database that is not local and named `lgerp_*`.
- On the build machine the full test run went from about 95 minutes to about 28 minutes.

## Frequently asked questions

**Q: Is anything tested less than before?**
A: No. The same suites run with the same checks and the same pass rule. The migrations and seeds are still applied for real, at the start of every run and in the fresh-install check.

**Q: Is a copied database really the same as a built one?**
A: Yes. It is copied from a database built by the same migrations and seeds. The build 49 test compares the tables, the recorded migrations and the sample data.

**Q: Why does the sample data get rebuilt every ten minutes?**
A: Some sample records are dated relative to today. Rebuilding keeps them as current as they were when every suite built its own.

**Q: What happens if a suite does something unusual before migrating?**
A: If the database is not empty, the real migrations run. If it set something on the database, the copy keeps it.

**Q: Could two suites running together interfere with each other?**
A: Not through a shared port, database name, temporary file or repository files, because those never run together. Three suites that waited for any new email now wait for their own.

**Q: How do I run the tests exactly as they used to run?**
A: Set `LGERP_TEST_JOBS=1` and `LGERP_TEST_TEMPLATES=0`.

**Q: Where is the run time shown?**
A: At the end of the test step, with the ten slowest suites.

**Q: Does this change anything for councils or residents?**
A: No. It changes only how the product is tested before it is packaged.
