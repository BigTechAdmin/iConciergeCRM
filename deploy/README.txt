LGERP production deployment

These files deploy a build from this folder to the live server.

  deploy-live.bat      run on the PC, from this deploy folder
                         deploy-live.bat -Check     shows what would be deployed, changes nothing
                         deploy-live.bat            deploys (asks you to confirm)
                         deploy-live.bat -Rollback  undoes the last release
  deploy-test.bat      the same three commands, but for the TEST copy on the server
  deploy-nirc-live.bat the same as deploy-live.bat, for the NIRC server (PuTTY session nirc-app01)
  deploy-nirc-test.bat the same as deploy-test.bat, for the test copy on the NIRC server
  Deploy-LGERP.ps1     does the work for deploy-live.bat and deploy-test.bat (PuTTY pscp.exe and plink.exe)
  release.sh           runs on the server as root, installed once at /opt/lgerp/ops/release.sh
                         sudo install -m 700 -o root -g root release.sh /opt/lgerp/ops/release.sh

Deploy-LGERP.ps1 treats the folder above this one (the unzipped lgerp folder) as the build.
release.sh must keep Unix (LF) line endings. Every build ships these files unchanged.

Test environment on the server (one-time setup, done by the server administrator)
------------------------------------------------------------------------------------

deploy-test.bat sends a build to a second, separate copy of LGERP on the same
server, so staff can try changes before they go live. Live is never touched by it.
The test copy needs its own folder, database, containers, ports and web address.
Nothing below changes the live copy except step 6, which only adds one setting.

1  Make the folder. Copy the live install, without its release history:
     sudo rsync -a --exclude releases /opt/lgerp/ /opt/lgerp-test/

2  Give it its own database. Create an empty database (for example lgerp_test),
   restore a copy of last night's live backup into it if staff should practise on
   real looking data, and set DATABASE_URL in /opt/lgerp-test's .env to it.
   Never point the test copy at the live database.

3  Give it its own containers and ports. In /opt/lgerp-test/.env (or the compose
   file) set:
     COMPOSE_PROJECT_NAME=lgerp-test
   and change the published ports so they do not clash with live (for example
   API 3100 instead of 3000). Change the API image name in the compose file to
   lgerp-api-test so the test build never replaces the live image.

4  Mark it as test and link it to live. In the test API's environment add:
     LGERP_ENVIRONMENT=test
     LGERP_PRODUCTION_STAFF_URL=https://staff.lgerp.bigtechnology.com.au/
   The test copy then shows a TEST banner, and it holds emails and SMS until
   staff agree to send them.

5  Give it a web address. Add an nginx site, for example
   staff-test.lgerp.bigtechnology.com.au (staff app, from
   /opt/lgerp-test/lgerp/apps/web/dist, API proxied to port 3100) and, if wanted,
   test.lgerp.bigtechnology.com.au for the resident app. Add the certificate.

6  On LIVE only, add to the API's environment and restart it once:
     LGERP_TEST_STAFF_URL=https://staff-test.lgerp.bigtechnology.com.au/
   This puts the "Test" choice on the sign-in screen, which opens the test copy.

7  Install the release script for the test copy as root. From build 61 it is the
   SAME release.sh as live, installed a second time, plus a small settings file:

     sudo install -m 700 -o root -g root release.sh /opt/lgerp-test/ops/release.sh
     sudo install -m 600 -o root -g root release-test.env /opt/lgerp-test/ops/release.env

   release-test.env (in this folder) holds what differs for the test copy, as
   export lines (export LGERP_ROOT=/opt/lgerp-test, export LGERP_IMAGE=lgerp-api-test
   and so on): its
   image, its web addresses, its lock, log and backup. Change the addresses for
   the server it is on (the NIRC server's test copy has its own). The script
   works on the folder it sits in, so installed under /opt/lgerp-test it can only
   ever release to the test copy, and --status says which copy it is working on.

   Before build 61 this step installed a small wrapper script instead. Build 58's
   deploy replaced that wrapper with the full release.sh, which then worked on
   LIVE: deploy-test.bat compared the build with live and said "already has this
   build", and -All released to live, not test. A test deploy from build 61 puts
   this right by itself: it keeps a wrapper's settings in release.env, installs the
   new release.sh, and goes ahead only when the server confirms it is the test copy.

   lgerp-test-backup.sh, if the server has one, should back up the TEST database
   only and touch /mnt/lgerp-backups/test/LAST_SUCCESS when it succeeds, the same
   way the live backup script does. From build 63 a test copy does not need one:
   when it is missing, the release backs up the test copy's own databases itself,
   through the test copy's own API container (or its own database service), into
   /mnt/lgerp-backups/test/db, keeping the newest fourteen per council. Live always
   uses its own backup script. To check the test backup on its own:

     sudo /opt/lgerp-test/ops/release.sh --backup

   From build 64, if a test release stops at the API, the output shows what the
   test API answered and the end of its log. The same can be asked any time:

     sudo /opt/lgerp-test/ops/release.sh --diagnose

   release-test.env carries BTC's test web addresses. On another server (NIRC)
   change them to that server's test addresses, or take the three URL lines out.
   From build 65, if the server cannot reach the address, the release says so and
   checks the test API inside its own container instead.

   From build 66 the test API can also read live's backups, read-only, for
   Administration, Refresh Test from Live: the release script mounts
   /mnt/lgerp-backups/manual and /mnt/lgerp-backups/db into the test API at
   /live-backups (only the ones that exist; set LGERP_LIVE_BACKUP_DIRS in
   release.env for other folders). Live never gets these lines.

   The test API keeps the backups made from its Backups screen in
   /mnt/lgerp-backups/test/manual, never in live's folder.

   The test copy also needs its own migration script, /opt/lgerp-test/ops/
   run-migrations.sh, pointing at the TEST database only (or LGERP_MIGRATE_SCRIPT
   in release.env). From build 63 the release checks for it before the backup and
   stops with nothing changed if it is not there.

8  Check it from the PC:   deploy-test.bat -Check
   then deploy:            deploy-test.bat

The usual order from then on: deploy-test.bat, staff check the change on the
test address, then deploy-live.bat with the same build.
